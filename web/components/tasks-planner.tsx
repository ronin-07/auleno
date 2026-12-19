'use client';

import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { AlertTriangle, ArrowLeft, ArrowRight, BookOpen, CalendarDays, CalendarPlus, ChevronDown, Clock, GripVertical, Inbox, LoaderCircle, Plus, Repeat2, Search, Timer, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';
import {activityResources} from '@/lib/resource-links';
import type { FeedbackMessage } from '@/components/feedback-toasts';
import type { MutationHint } from '@/lib/snapshot-cache';
import { Card, FormRow, WorkspaceMetric } from '@/components/common';
import { ActivityIcon } from '@/components/activity-icon';
import { TaskActionsMenu } from '@/components/task-actions-menu';
import { IllustratedEmptyState } from '@/components/illustrated-empty-state';
import { formatDate, kindLabels, localToday, type Course, type Item, type Priority, type Resource } from '@/lib/types';
import { belongsToToday, canPlanOnDate, summarizeWork, todayPriorities, upcomingSections, shiftCalendarMonth } from '@/lib/task-view';
import { activityReference, activityStatus, activityStatusLabel, shortStudyDate } from '@/lib/activity-display';

type Repeat = 'none'|'daily'|'weekly'|'monthly';
type Mode = 'today'|'upcoming'|'calendar'|'completed';
type Draft = {title:string;course_id:string;kind:string;week_number:string;planned_date:string;due_date:string;priority:Priority;repeat:Repeat;notes:string;submitted:boolean};
const blank = (today:string):Draft=>({title:'',course_id:'',kind:'personal',week_number:'',planned_date:today,due_date:'',priority:'medium',repeat:'none',notes:'',submitted:false});
const dateKey = (d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const asDate = (s:string)=>new Date(s+'T12:00:00');
const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const cadenceLabel:Record<Repeat,string>={none:'Does not repeat',daily:'Daily',weekly:'Weekly',monthly:'Monthly'};
const fullDateFormatter=new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
const monthFormatter=new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric'});

function countTaskTabs(items: readonly Item[], today: string) {
  const counts={today:0,upcoming:0,completed:0};
  for(const item of items) {
    counts[item.done?'completed':belongsToToday(item,today)?'today':'upcoming']++;
  }
  return counts;
}

function monthDays(year:number,month:number){
  const first=new Date(year,month,1,12);
  first.setDate(first.getDate()-(first.getDay()+6)%7);
  return Array.from({length:42},(_,i)=>{
    const d=new Date(first);
    d.setDate(first.getDate()+i);
    return {key:dateKey(d),outside:d.getMonth()!==month,day:d.getDate(),label:fullDateFormatter.format(d)};
  });
}

export function TasksPlanner({items,resources,courses,user,busy,pendingItems,completingIds,exitingIds,run,onToggle,onFocus,onOpenResource,createOpen,setCreateOpen,calendarJump,calendarOnly=false,initialTaskMode='today',taskJump,onTaskJumpHandled,onOpenExam}:{
  items:Item[];resources:Resource[];courses:Course[];user:User|null;busy:boolean;pendingItems:ReadonlySet<string>;completingIds:ReadonlySet<string>;exitingIds:ReadonlySet<string>;
  run:(fn:()=>Promise<unknown>,mutation?:MutationHint,feedback?:FeedbackMessage)=>Promise<boolean>;
  onToggle:(item:Item)=>void;onFocus:(item:Item)=>void;onOpenResource:(item:Item)=>void;
  createOpen:boolean;setCreateOpen:(value:boolean)=>void;
  calendarJump?:{date:string;token:number}|null;
  calendarOnly?:boolean;
  onOpenExam?:(courseId:string)=>void;
  initialTaskMode?:'today'|'upcoming'|'completed';
  taskJump?:{id:string;token:number}|null;
  onTaskJumpHandled?:()=>void;
}){
  const today=localToday();
  const [mode,setMode]=useState<Mode>(calendarOnly?'calendar':initialTaskMode);
  const [selectedDay,setSelectedDay]=useState(today);
  const [month,setMonth]=useState(()=>{const d=asDate(today);return {year:d.getFullYear(),index:d.getMonth()};});
  const [selectedCourse,setSelectedCourse]=useState('all');
  const [query,setQuery]=useState('');
  const taskSearchRef=useRef<HTMLInputElement>(null);
  const [draft,setDraft]=useState<Draft>(()=>blank(today));
  const [editing,setEditing]=useState<Item|null>(null);
  const taskDialogRef=useRef<HTMLDialogElement>(null);
  const taskDialogReturnFocus=useRef<HTMLElement|null>(null);
  const [hoverDay,setHoverDay]=useState('');
  const [draggedTaskId,setDraggedTaskId]=useState<string|null>(null);
  const [dragNotice,setDragNotice]=useState('');
  const [showInbox,setShowInbox]=useState(false);
  // Personal-deadline deep links highlight a task without opening its edit form.
  const [highlightedTask,setHighlightedTask]=useState<string|null>(null);
  const highlightedRef=useRef<HTMLDivElement|null>(null);
  const isCalendar=mode==='calendar';
  const availableCourses=useMemo(()=>courses.filter(c=>!c.archived),[courses]);
  const exams=availableCourses.filter(c=>c.exam_date&&(selectedCourse==='all'||selectedCourse===c.id));
  const dayExams=exams.filter(c=>c.exam_date===selectedDay);
  const filtered=useMemo(()=>selectedCourse==='all'?items:
    items.filter(i=>selectedCourse==='personal'?!i.course_id:i.course_id===selectedCourse),[items,selectedCourse]);
  const open=useMemo(()=>filtered.filter(i=>!i.done),[filtered]);
  const summary=useMemo(()=>{
    const end=asDate(today);
    end.setDate(end.getDate()+6);
    const weekEnd=dateKey(end);
    const deadlines=open.filter(i=>i.due_date&&i.due_date>=today);
    return {
      ...summarizeWork(open,today),
      dueThisWeek:deadlines.filter(i=>i.due_date&&i.due_date<=weekEnd).length,
    };
  },[open,today]);
  const search=query.trim().toLocaleLowerCase();
  const matches=useMemo(()=>search?filtered.filter(item=>item.title.toLocaleLowerCase().includes(search)):filtered,[filtered,search]);
  const taskFiltersActive=!!search||selectedCourse!=='all';
  const tabCounts=countTaskTabs(matches,today);
  const listed=useMemo(()=>{
    if(mode==='completed')return matches.filter(i=>i.done).sort((a,b)=>(b.planned_date||'').localeCompare(a.planned_date||''));
    return mode==='today'?todayPriorities(matches,today):[];
  },[mode,matches,today]);
  const pastPlans=mode==='today'?listed.filter(i=>activityStatus(i,today)==='past-plan'):[];
  const currentPriorities=pastPlans.length?listed.filter(i=>activityStatus(i,today)!=='past-plan'):listed;
  const {scheduled:upcomingPlanned,unscheduled:upcomingUnscheduled}=useMemo(
    ()=>mode==='upcoming'?upcomingSections(matches,today):{scheduled:[],unscheduled:[]},
    [mode,matches,today],
  );
  const hasTaskResults=mode==='upcoming'?upcomingPlanned.length+upcomingUnscheduled.length>0:listed.length>0;
  const searchEmpty=taskFiltersActive&&!hasTaskResults;
  const caughtUp=mode==='today'&&!hasTaskResults&&!searchEmpty&&filtered.some(item=>
    item.done&&item.completed_at!=null&&dateKey(new Date(item.completed_at*1000))===today&&belongsToToday({...item,done:false},today));
  const clearTaskFilters=()=>{
    setQuery('');
    setSelectedCourse('all');
    taskSearchRef.current?.focus();
  };
  const monthCells=useMemo(()=>isCalendar?monthDays(month.year,month.index):[],[isCalendar,month.year,month.index]);
  const monthLabel=useMemo(()=>isCalendar?monthFormatter.format(new Date(month.year,month.index,1)):'',[isCalendar,month.year,month.index]);
  const selectedDayLabel=useMemo(()=>isCalendar?fullDateFormatter.format(asDate(selectedDay)):'',[isCalendar,selectedDay]);
  const {scheduled,due}=useMemo(()=>{
    if(!isCalendar)return {scheduled:[],due:[]};
    return {
      scheduled:filtered.filter(i=>i.planned_date===selectedDay),
      // Work planned and due on the same date is shown once in the agenda.
      due:filtered.filter(i=>i.due_date===selectedDay&&i.planned_date!==selectedDay),
    };
  },[filtered,isCalendar,selectedDay]);
  const inbox=useMemo(()=>isCalendar?open.filter(i=>!i.planned_date):[],[open,isCalendar]);
  const selectedDayDeadlines=due.length+scheduled.filter(item=>item.due_date===selectedDay).length;
  const calendarBuckets=useMemo(()=>{
    const map=new Map<string,{planned:number;missed:number;due:number;overdue:number}>();
    if(!isCalendar)return map;
    const count=(date:string,key:'planned'|'missed'|'due'|'overdue')=>{
      const bucket=map.get(date)??{planned:0,missed:0,due:0,overdue:0};
      bucket[key]++;
      map.set(date,bucket);
    };
    for(const item of filtered){
      if(item.planned_date) count(item.planned_date,!item.done&&item.planned_date<today?'missed':'planned');
      if(item.due_date) count(item.due_date,!item.done&&item.due_date<today?'overdue':'due');
    }
    return map;
  },[filtered,isCalendar,today]);
  const monthPrefix=dateKey(new Date(month.year,month.index,1,12)).slice(0,7);
  const monthHasEvents=[...calendarBuckets.keys()].some(key=>key.startsWith(monthPrefix))
    ||exams.some(course=>course.exam_date?.startsWith(monthPrefix));
  const selectedDayIsEmpty=!scheduled.length&&!due.length&&!dayExams.length;
  const selectionHasHiddenEvents=selectedDayIsEmpty&&selectedCourse!=='all'&&(
    items.some(item=>item.planned_date===selectedDay||item.due_date===selectedDay)
    ||availableCourses.some(course=>course.exam_date===selectedDay));
  const changeMonth=(offset:number)=>{
    const nextDay=shiftCalendarMonth(selectedDay,offset);
    const d=asDate(nextDay);
    setSelectedDay(nextDay);
    setMonth({year:d.getFullYear(),index:d.getMonth()});
  };
  const selectCalendarDay=(key:string)=>{
    setSelectedDay(key);
    const d=asDate(key);
    setMonth({year:d.getFullYear(),index:d.getMonth()});
  };
  const gotoToday=()=>{setSelectedDay(today);const d=asDate(today);setMonth({year:d.getFullYear(),index:d.getMonth()});};
  const openEdit=(item:Item)=>{taskDialogReturnFocus.current=document.activeElement as HTMLElement|null;setCreateOpen(false);setEditing(item);setDraft({title:item.title,course_id:item.course_id||'',kind:item.kind,week_number:item.week_number?String(item.week_number):'',planned_date:item.planned_date||'',due_date:item.due_date||'',priority:item.priority,repeat:item.repeat||'none',notes:item.notes||'',submitted:item.submitted});};
  // Deep links from Home continue working when this component mounts after a tab change.
  useEffect(()=>{
    if(!calendarOnly||!calendarJump?.date)return;
    selectCalendarDay(calendarJump.date);
  },[calendarOnly,calendarJump?.token]);
  useEffect(()=>{
    if(!taskJump)return;
    const target=items.find(i=>i.id===taskJump.id);
    if(target){setQuery('');setMode(initialTaskMode);setSelectedCourse(target.course_id||'personal');setHighlightedTask(target.id);}
    onTaskJumpHandled?.();
  },[taskJump?.token]);
  useEffect(()=>{if(highlightedTask)highlightedRef.current?.scrollIntoView({behavior:'smooth',block:'center'});},[highlightedTask,mode,selectedCourse]);
  const startCreate=(date?:string)=>{taskDialogReturnFocus.current=document.activeElement as HTMLElement|null;setEditing(null);setDraft(blank(date||today));setCreateOpen(true);};
  const closeForm=()=>{
    taskDialogRef.current?.close();
    const previous=taskDialogReturnFocus.current;
    taskDialogReturnFocus.current=null;
    if(previous?.isConnected)previous.focus();
    setEditing(null);
    setCreateOpen(false);
  };
  const save=async(e:FormEvent)=>{
    e.preventDefault();
    if(!draft.title.trim())return;
    if(draft.repeat!=='none'&&!draft.planned_date)return;
    if(draft.planned_date&&draft.due_date&&draft.planned_date>draft.due_date)return;
    const itemKind=draft.course_id?(draft.kind==='personal'?'revision':draft.kind):'personal';
    const payload={title:draft.title.trim(),planned_date:draft.planned_date||null,due_date:draft.due_date||null,
      priority:draft.priority,notes:draft.notes,repeat:itemKind==='assignment'?'none':draft.repeat};
    const ok=await run(()=>editing
      ?api(`/api/items/${editing.id}`,user,{method:'PATCH',body:{...payload,submitted:editing.kind==='assignment'?draft.submitted:undefined}})
      :api('/api/items',user,{method:'POST',body:{...payload,kind:itemKind,course_id:draft.course_id||null,
        week_number:draft.course_id&&draft.week_number?Number(draft.week_number):null,is_task:true}}),{collection:'items'},
      {title:editing?'Task updated':'Task created',detail:draft.title.trim()});
    if(ok){closeForm();setDraft(blank(today));}
  };
  const reschedule=async(id:string,date:string)=>{
    const item=items.find(i=>i.id===id);
    if(!item||item.done||busy||pendingItems.has(id))return;
    if(!canPlanOnDate(item,date)){
      setDragNotice(`Cannot schedule “${item.title}” after its deadline (${formatDate(item.due_date!)}).`);
      return;
    }
    setDragNotice('');
    await run(()=>api(`/api/items/${id}`,user,{method:'PATCH',body:{planned_date:date}}),{collection:'items'},
      {title:'Task rescheduled',detail:`${item.title} · ${formatDate(date)}`});
  };
  const drop=(e:DragEvent<HTMLButtonElement>,date:string)=>{
    e.preventDefault();setHoverDay('');setDraggedTaskId(null);
    const id=e.dataTransfer.getData('text/plain');
    if(id)void reschedule(id,date);
  };
  const removeFromTasks=async(item:Item)=>{
    if(item.week_number===null||!item.course_id||busy)return;
    if(!window.confirm(`Remove “${item.title}” from Tasks and Calendar? It will remain in the Week ${item.week_number} learning checklist.`))return;
    const ok=await run(()=>api(`/api/items/${item.id}`,user,{method:'PATCH',body:{hidden_from_tasks:true}}),
      {collection:'items'},{title:'Removed from Tasks',detail:'The weekly activity was preserved.'});
    if(ok)closeForm();
  };
  const remove=async(item:Item)=>{
    if(!window.confirm(`Permanently delete “${item.title}”?${item.course_id&&item.week_number!=null?' This will also remove its weekly learning activity.':' This cannot be undone.'} Linked PDFs are not deleted.`))return;
    const ok=await run(()=>api(`/api/items/${item.id}`,user,{method:'DELETE'}),{collection:'items',deleteId:item.id},
      {title:'Task deleted',detail:item.title});
    if(ok)closeForm();
  };
  const formDateInvalid=Boolean(draft.planned_date&&draft.due_date&&draft.planned_date>draft.due_date);
  const draggedTask=draggedTaskId?items.find(i=>i.id===draggedTaskId):null;
  const formVisible=createOpen||editing!==null;
  useEffect(()=>{
    if(!formVisible)return;
    const dialog=taskDialogRef.current;
    dialog?.showModal();
    return ()=>dialog?.close();
  },[formVisible]);
  const formCourse=availableCourses.find(c=>c.id===draft.course_id);
  const showRow=(i:Item,drag=false,removeOnComplete=false,calendarRole?:'planned'|'due',unscheduled=false)=>{
    const course=availableCourses.find(c=>c.id===i.course_id);
    const status=activityStatus(i,today);
    const missedCalendarPlan=calendarRole==='planned'&&!i.done&&selectedDay<today;
    const linkedDocuments=activityResources(i,resources);
    const completedDate=i.done&&i.completed_at!=null?dateKey(new Date(i.completed_at*1000)):'';
    return <div className={'planner-v05-task task-completion-row'+(!calendarOnly?' planner-v052-task-row':'')+(activityStatus(i,today)==='overdue'?' planner-task-overdue':'')+(highlightedTask===i.id?' planner-target-item':'')+(completingIds.has(i.id)?' is-completing':'')+(removeOnComplete&&exitingIds.has(i.id)?' is-exiting':'')} ref={highlightedTask===i.id?highlightedRef:undefined} key={i.id} data-unscheduled={unscheduled||undefined} draggable={drag&&!busy&&!i.done&&!pendingItems.has(i.id)&&!completingIds.has(i.id)} aria-busy={pendingItems.has(i.id)}
        onDragStart={e=>{if(drag){e.dataTransfer.setData('text/plain',i.id);e.dataTransfer.effectAllowed='move';setDraggedTaskId(i.id);setDragNotice('');}}}
        onDragEnd={()=>{setDraggedTaskId(null);setHoverDay('');}}>
      {drag&&<GripVertical className="planner-v05-drag" size={15} aria-hidden="true"/>}
      <input type="checkbox" className="task-completion-check" checked={i.done||completingIds.has(i.id)} disabled={busy||pendingItems.has(i.id)||completingIds.has(i.id)} aria-label={`Complete ${i.title}`} onChange={()=>onToggle(i)}/>
      <div className="planner-v05-taskbody">
        <div className="planner-v05-task-heading"><ActivityIcon kind={i.kind}/><strong className={i.done?'complete':''}>{i.title}</strong>{!calendarRole&&status!=='none'&&!(mode==='today'&&status==='today')&&!(mode==='completed'&&status==='completed')&&<span className={`planner-v05-context-status ${status}`}>{status==='overdue'?'Deadline overdue':activityStatusLabel(status)}</span>}</div>
        <div className="planner-v05-task-context">{course?.code||'Personal'}{i.week_number!=null?` · Week ${i.week_number}`:''}{i.week_number===null&&i.course_id&&i.kind==='revision'?' · Exam prep':i.kind==='assignment'?' · Assignment':''}{i.repeat&&i.repeat!=='none'?` · ${cadenceLabel[i.repeat]}`:''}</div>
        {calendarRole?<>
          {activityReference(i)&&<span className="planner-v05-task-reference">{activityReference(i)}</span>}
          <div className="planner-calendar-row-metadata">
            <span className="planner-v05-calendar-role semantic-status" data-tone={i.done?undefined:calendarRole==='due'?(status==='overdue'?'overdue':'deadline'):missedCalendarPlan?'missed':'planned'}>
              {i.done?'Completed':calendarRole==='due'?(status==='overdue'?'Deadline overdue':'Deadline'):missedCalendarPlan?'Plan missed':'Planned'}
            </span>
            {calendarRole==='planned'&&i.due_date===selectedDay&&!i.done&&<span className="semantic-status" data-tone={status==='overdue'?'overdue':'deadline'}>{status==='overdue'?'Deadline overdue':'Deadline'}</span>}
            {i.planned_date&&i.planned_date!==selectedDay&&<small>Planned {shortStudyDate(i.planned_date)}</small>}
            {i.due_date&&i.due_date!==selectedDay&&<small data-tone={status==='overdue'?'overdue':'deadline'}>Due {shortStudyDate(i.due_date)}</small>}
          </div>
          {(i.page_start!=null||i.notes?.trim())&&<details className="planner-v05-task-extra"><summary>View activity details</summary>
            {i.page_start!=null&&<span>Pages {i.page_start}{i.page_end!=null&&i.page_end!==i.page_start?`–${i.page_end}`:''}</span>}
            {i.notes?.trim()&&<p>{i.notes}</p>}
          </details>}
        </>:<>
          {activityReference(i)&&<div className="planner-v05-task-reference">{activityReference(i)}</div>}
          {calendarOnly&&(i.due_date||i.planned_date&&mode!=='today')&&<div className="planner-v05-task-primary-date">{i.due_date?`Due ${shortStudyDate(i.due_date)}`:`Planned ${shortStudyDate(i.planned_date!)}`}</div>}
          {(i.page_start!=null||i.notes?.trim())&&<details className="planner-v05-task-extra"><summary>More details</summary>
            {i.page_start!=null&&<span>Pages {i.page_start}{i.page_end!=null&&i.page_end!==i.page_start?`–${i.page_end}`:''}</span>}
            {i.notes?.trim()&&<p>{i.notes}</p>}
          </details>}
        </>}
      </div>
      {!calendarOnly&&<div className="planner-v052-row-date" aria-label={`Dates for ${i.title}`}>
        {completedDate&&<span className="planner-v052-date-line"><CalendarDays size={14} aria-hidden="true"/>Completed {shortStudyDate(completedDate)}</span>}
        {i.planned_date&&<span className="planner-v052-date-line" data-tone={!i.done&&i.planned_date<today?'missed':'planned'}><CalendarDays size={14} aria-hidden="true"/>{i.planned_date===today?'Planned today':`Planned ${shortStudyDate(i.planned_date)}`}</span>}
        {i.due_date&&<span className="planner-v052-date-line due" data-tone={status==='overdue'?'overdue':'deadline'}><CalendarDays size={14} aria-hidden="true"/>Due {shortStudyDate(i.due_date)}</span>}
        {!i.planned_date&&!completedDate&&<span className="planner-v052-date-line muted">{i.due_date?'Needs planning':'Not scheduled'}</span>}
      </div>}
      <div className="planner-v05-row-actions">
        {unscheduled&&<button className="btn secondary small planner-v052-plan" type="button" disabled={busy||pendingItems.has(i.id)} onClick={()=>openEdit(i)}><CalendarPlus size={15}/> {calendarOnly?'Schedule':'Plan'}</button>}
        {linkedDocuments.length>0&&<button type="button" className="icon-btn planner-task-resource-action" disabled={busy} title="Open linked document" aria-label={`Open resource for ${i.title}`} onClick={()=>onOpenResource(i)}><BookOpen size={16}/>{!calendarOnly&&<span>Resource</span>}</button>}
        <button className="icon-btn planner-focus-action" disabled={busy||i.done||completingIds.has(i.id)} title="Focus on this task" aria-label={`Focus on ${i.title}`} onClick={()=>onFocus(i)}><Timer size={16}/></button>
        <TaskActionsMenu item={i} busy={busy||pendingItems.has(i.id)} onEdit={()=>openEdit(i)} onPlan={()=>openEdit(i)}
          onRemove={i.course_id&&i.week_number!==null?()=>void removeFromTasks(i):undefined}
          onDelete={()=>void remove(i)}/>
      </div>
    </div>;
  };
  const taskContext=mode==='upcoming'?{kicker:'Looking ahead',title:'Plan your next steps',detail:`${upcomingPlanned.length} scheduled · ${upcomingUnscheduled.length} to plan`,count:tabCounts.upcoming}
    :mode==='completed'?{kicker:'Your learning progress',title:'Every step counts',detail:'Review the work you’ve finished.',count:tabCounts.completed}
    :{kicker:fullDateFormatter.format(asDate(today)),title:"Today's priorities",
      detail:`${summary.plannedToday} planned today · ${summary.missed} missed ${summary.missed===1?'plan':'plans'} · ${summary.overdue} overdue ${summary.overdue===1?'deadline':'deadlines'}`,
      count:tabCounts.today};
  const totalTaskCount=taskFiltersActive&&mode!=='calendar'?countTaskTabs(items,today)[mode]:taskContext.count;
  const taskCountLabel=mode==='upcoming'?(totalTaskCount===1?'upcoming task':'upcoming tasks'):
    mode==='completed'?(totalTaskCount===1?'completed task':'completed tasks'):totalTaskCount===1?'open priority':'open priorities';
  const overviewScope=selectedCourse==='all'?'All tasks':selectedCourse==='personal'?'Personal tasks':availableCourses.find(c=>c.id===selectedCourse)?.title;
  return <>
    <div className={`page-heading work-page-heading ${calendarOnly?'calendar-page-heading':'tasks-page-heading'}`}><div><span className="eyebrow"><CalendarDays size={13}/> {calendarOnly?'YOUR STUDY CALENDAR':'YOUR TASKS & PLANS'}</span><h1>{calendarOnly?'Calendar':'Tasks'}</h1><p>{calendarOnly?'Plan study around your deadlines.':'Keep plans and deadlines in view.'}</p></div>
      {!calendarOnly&&<button className="btn primary" onClick={()=>startCreate(today)}><Plus size={16}/> New task</button>}</div>
    {!calendarOnly&&<div className="planner-v05-summary workspace-metrics-over-art" role="group" aria-label={overviewScope?overviewScope+' overview':'Task overview'}>
      <WorkspaceMetric label="Planned today" value={summary.plannedToday} icon={CalendarDays} tone="planned"/>
      <WorkspaceMetric label="Missed plans" value={summary.missed} icon={Clock} tone="missed"/>
      <WorkspaceMetric label="Upcoming deadlines" value={summary.upcoming} icon={CalendarPlus} tone="deadline"/>
      <WorkspaceMetric label="Overdue deadlines" value={summary.overdue} icon={AlertTriangle} tone={summary.overdue?'overdue':undefined}/>
    </div>}
    <Card className={'planner-v05-shell'+(calendarOnly?' calendar-workspace-card':' planner-tasks-workspace')}>
      <div className="planner-v05-toolbar">
        {!calendarOnly&&<div className="segmented">{(['today','upcoming','completed'] as const).map(m=><button key={m} className={mode===m?'selected':''} aria-pressed={mode===m} onClick={()=>setMode(m)}>{m==='today'?(summary.missed?'Today & catch-up':'Today'):m==='upcoming'?'Upcoming':'Completed'} <span className="task-tab-count" aria-hidden="true">{tabCounts[m]}</span></button>)}</div>}
        {!calendarOnly&&<label className="resources-search task-list-search"><Search size={15} aria-hidden="true"/><input ref={taskSearchRef} type="search" aria-label="Search tasks" placeholder="Search tasks" value={query} onChange={event=>setQuery(event.target.value)}/></label>}
        <label className="planner-v05-filter"><span>Show</span><select value={selectedCourse} onChange={e=>setSelectedCourse(e.target.value)}><option value="all">All tasks</option><option value="personal">Personal only</option>{availableCourses.map(c=><option key={c.id} value={c.id}>{c.code} · {c.title}</option>)}</select></label>
        {isCalendar&&<div className="planner-v052-calendar-summary calendar-legend" aria-label="Calendar summary and legend">
          <span data-tone="planned"><i aria-hidden="true"/>{summary.plannedToday} planned today</span>
          <span data-tone="missed"><i aria-hidden="true"/>{summary.missed} missed plans</span>
          <span data-tone="deadline"><i aria-hidden="true"/>{summary.dueThisWeek} deadlines next 7 days</span>
          <span data-tone="overdue" className={summary.overdue?undefined:'calendar-no-overdue'}><i aria-hidden="true"/>{summary.overdue} overdue deadlines</span>
          {exams.length>0&&<span className="calendar-exam-key"><i aria-hidden="true"/>Exam</span>}
        </div>}
      </div>
      {isCalendar?<div className="planner-v052-calendar-workspace">
        <div className="planner-v05-calendar-layout"><div>
        <div className="planner-v05-calendar-heading"><div><h3>{monthLabel}</h3><p className="calendar-month-caption">{monthHasEvents?'Your academic schedule at a glance':'No scheduled activities this month'}</p></div>
          <div className="planner-v05-cal-nav"><button className="btn secondary small" onClick={()=>changeMonth(-1)} aria-label="Previous month"><ArrowLeft size={16}/></button><button className="btn secondary small" onClick={gotoToday}>Today</button><button className="btn secondary small" onClick={()=>changeMonth(1)} aria-label="Next month"><ArrowRight size={16}/></button></div></div>
        <div className="planner-v05-weekdays">{days.map(day=><span key={day}>{day}</span>)}</div>
        <div className="planner-v05-grid">{monthCells.map(day=>{
          const counts=calendarBuckets.get(day.key);
          const examCount=exams.filter(c=>c.exam_date===day.key).length;
          const blocked=draggedTask&&!canPlanOnDate(draggedTask,day.key);
          return <button key={day.key} className={`planner-v05-day ${day.outside?'outside':''} ${day.key===today?'today':''} ${day.key===selectedDay?'selected':''} ${draggedTask&&hoverDay===day.key?(blocked?'drop-blocked':'drop-target'):''}`}
            title={blocked?`Cannot plan after ${formatDate(draggedTask!.due_date!)}`:`Select ${day.label}; drop tasks here to plan them`} aria-current={day.key===today?'date':undefined} aria-pressed={day.key===selectedDay} aria-label={`${day.label} — ${counts?.planned||0} planned, ${counts?.missed||0} missed plans, ${counts?.due||0} due, ${counts?.overdue||0} overdue deadlines, ${examCount} exams${blocked?' — after task deadline':''}`}
            onClick={()=>selectCalendarDay(day.key)}
            onDragOver={e=>{if(draggedTask){e.preventDefault();e.dataTransfer.dropEffect=blocked?'none':'move';setHoverDay(previous=>previous===day.key?previous:day.key);}}}
            onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setHoverDay(previous=>previous===day.key?'':previous);}}
            onDrop={e=>drop(e,day.key)}>
            <span className="planner-v05-day-number">{day.day}</span>
            <div className="planner-v05-day-markers" aria-hidden="true">{!!examCount&&<span className="exam-marker">{examCount}<span> exam</span></span>}{!!counts?.planned&&<span className="semantic-status" data-tone="planned">{counts.planned}<span> plan</span></span>}{!!counts?.missed&&<span className="semantic-status" data-tone="missed">{counts.missed}<span> missed</span></span>}{!!counts?.due&&<span className="semantic-status" data-tone="deadline">{counts.due}<span> due</span></span>}{!!counts?.overdue&&<span className="semantic-status" data-tone="overdue">{counts.overdue}<span> overdue</span></span>}</div>
          </button>;
        })}</div>
        <div className="calendar-grid-footer">
          <p className="planner-v05-hint">Drag tasks to schedule, or use Schedule and Edit.</p>
        </div>
        {draggedTask&&hoverDay&&!canPlanOnDate(draggedTask,hoverDay)&&<p role="status" className="planner-v05-drop-notice"><AlertTriangle size={15} aria-hidden="true"/> Cannot plan after {formatDate(draggedTask.due_date!)}. Choose an earlier day.</p>}
        {dragNotice&&<p role="alert" className="planner-v05-drop-notice"><AlertTriangle size={15} aria-hidden="true"/> {dragNotice}</p>}
      </div><div className="planner-v05-agenda"><div className="planner-v05-agenda-title auleno-feature"><div><span>SELECTED DAY</span><h3>{selectedDayLabel}</h3><small>{scheduled.length} planned · {selectedDayDeadlines} {selectedDayDeadlines===1?'deadline':'deadlines'}{dayExams.length>0&&` · ${dayExams.length} ${dayExams.length===1?'exam':'exams'}`}</small></div>
        {!selectedDayIsEmpty&&<button type="button" className="btn secondary small planner-v052-day-add" onClick={()=>startCreate(selectedDay)} aria-label={`Plan task for ${selectedDayLabel}`}><Plus size={16}/> Plan task</button>}</div>
        {dayExams.length>0&&<><h4>Exams <span>{dayExams.length}</span></h4>{dayExams.map(c=><button key={c.id} className="exam-agenda-row" onClick={()=>onOpenExam?.(c.id)}><strong>{c.code} · {c.title}</strong><small>{[c.exam_time?.slice(0,5),c.exam_format,c.exam_location].filter(Boolean).join(' · ')||'Exam · time not set'}</small><ArrowRight size={16}/></button>)}</>}
        {selectedDayIsEmpty?<IllustratedEmptyState compact scene="calendar-empty"
          title={selectionHasHiddenEvents?'No matching activities':'Your calendar is free'}
          detail={selectionHasHiddenEvents?'Show all tasks to see other activities on this date.':'Nothing planned or due on this day.'}
          actionLabel={selectionHasHiddenEvents?'Clear filter':'Add task'}
          onAction={()=>selectionHasHiddenEvents?setSelectedCourse('all'):startCreate(selectedDay)}/>:<>
          {scheduled.length>0&&<><h4>Planned work <span>{scheduled.length}</span></h4>{scheduled.map(i=>showRow(i,true,false,'planned'))}</>}
          {due.length>0&&<><h4>Other deadlines <span>{due.length}</span></h4>{due.map(i=>showRow(i,false,false,'due'))}</>}
        </>}
      </div></div>
      <section className="planner-v052-unscheduled" aria-label="Unscheduled tasks">
        <button type="button" className="planner-v05-inbox-toggle" aria-expanded={showInbox} aria-controls="planner-v052-unscheduled-list"
          aria-label={`${showInbox?'Hide':'Show'} unscheduled tasks (${inbox.length})`} onClick={()=>setShowInbox(!showInbox)}>
          <span className="workspace-section-icon"><Inbox size={17} aria-hidden="true"/></span>
          <span className="calendar-inbox-copy"><strong>Unscheduled activities <span className="calendar-inbox-count">{inbox.length}</span></strong><small>Give work without a planned date a place on your calendar.</small></span>
          <span className="calendar-inbox-label">{showInbox?'Hide activities':'Show activities'}</span><ChevronDown size={16} aria-hidden="true"/>
        </button>
        {showInbox&&<div id="planner-v052-unscheduled-list" className={`planner-v05-inbox${inbox.length?' calendar-inbox-grid':''}`}>{inbox.length?inbox.map(i=>showRow(i,true,true,undefined,true)):<IllustratedEmptyState compact scene="calendar-unscheduled" title="No unscheduled activities" detail="There are no activities waiting for a planned date."/>}</div>}
      </section></div>:<div className="planner-v05-list" data-task-mode={mode}>
        <div className="planner-v05-list-heading task-priority-summary auleno-feature">
          <div><span className="eyebrow">{taskContext.kicker}</span><h3>{taskContext.title}</h3><p>{taskContext.detail}</p></div>
          <div className="task-priority-total" role="status" aria-atomic="true">
            <strong>{taskContext.count}</strong><span>{taskFiltersActive&&'of '+totalTaskCount+' '}{taskCountLabel}</span>
          </div>
        </div>
        {searchEmpty
      ?<IllustratedEmptyState centered scene="empty-search" title="No matching tasks" detail="Try a different title or clear your filters." actionLabel="Clear filters" onAction={clearTaskFilters}/>
      :!hasTaskResults?<IllustratedEmptyState centered scene={caughtUp?'tasks-complete':'tasks-empty'}
        title={caughtUp?'You’re all caught up.':mode==='completed'?'Your progress starts here.':mode==='upcoming'?'A clear path ahead.':'A little room to breathe.'}
        detail={caughtUp?'Your priorities for today are complete.':mode==='completed'?'Completed tasks will appear here as you work through your plans.':mode==='upcoming'?'No upcoming tasks are scheduled.':'There are no tasks planned for today.'}
        actionLabel={caughtUp?'View upcoming':mode==='completed'?'View today':'New task'}
        onAction={()=>caughtUp?setMode('upcoming'):mode==='completed'?setMode('today'):startCreate()}/>
      :mode==='upcoming'?<>
        <div className="planner-v05-list-heading"><h3>Upcoming</h3><span>{upcomingPlanned.length} scheduled</span></div>
        {upcomingPlanned.length?upcomingPlanned.map(i=>showRow(i,false,true)):<p className="planner-v05-hint">No upcoming planned work.</p>}
        <div className="planner-v05-list-heading planner-v052-subsection"><h3>Unscheduled</h3><span>{upcomingUnscheduled.length} tasks</span></div>
        {upcomingUnscheduled.length?upcomingUnscheduled.map(i=>showRow(i,false,true,undefined,true)):<p className="planner-v05-hint">No unscheduled tasks.</p>}
      </>:<>
        {currentPriorities.map(i=>showRow(i,false,mode!=='completed'))}
        {pastPlans.length>0&&<section aria-label="Missed plans"><h4 className="task-missed-heading" data-tone="missed"><Clock size={16}/> Missed plans <span>{pastPlans.length}</span></h4>{pastPlans.map(i=>showRow(i,false,true))}</section>}
      </>}</div>}
    </Card>
    {formVisible&&<dialog ref={taskDialogRef} className="planner-v05-dialog dialog" aria-label={editing?'Edit task':'Create task'}
      onCancel={event=>{event.preventDefault();if(!busy)closeForm();}}
      onPointerDown={event=>{
        if(busy||event.target!==event.currentTarget)return;
        const rect=event.currentTarget.getBoundingClientRect();
        if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)closeForm();
      }}>
        <div className="planner-v05-dialoghead"><div><h2>{editing?'Edit task':'New task'}</h2></div><button className="icon-btn" disabled={busy} onClick={closeForm} aria-label="Close"><X size={18}/></button></div>
        <form onSubmit={e=>void save(e)} className="planner-v05-form"><FormRow label="Task title"><input required autoFocus value={draft.title} onChange={e=>setDraft(p=>({...p,title:e.target.value}))} placeholder="What needs to be done?"/></FormRow>
          {!editing&&<FormRow label="Belongs to"><select value={draft.course_id} onChange={e=>setDraft(p=>({...p,course_id:e.target.value,kind:e.target.value?'revision':'personal',week_number:'',repeat:'none'}))}><option value="">Personal task</option>{availableCourses.map(c=><option key={c.id} value={c.id}>{c.code} · {c.title}</option>)}</select></FormRow>}
          {!editing&&draft.course_id&&<div className="planner-v05-form-columns"><FormRow label="Study activity"><select value={draft.kind} onChange={e=>setDraft(p=>({...p,kind:e.target.value,repeat:e.target.value==='assignment'?'none':p.repeat}))}>{['revision','reading','questions','notes','assignment','exercise'].map(k=><option key={k} value={k}>{kindLabels[k as keyof typeof kindLabels]}</option>)}</select></FormRow><FormRow label="Teaching week (optional)"><select value={draft.week_number} onChange={e=>setDraft(p=>({...p,week_number:e.target.value}))}><option value="">Whole course</option>{Array.from({length:formCourse?.week_count||0},(_,i)=><option key={i+1} value={i+1}>Week {i+1}</option>)}</select></FormRow></div>}
          {editing&&<p className="planner-v05-hint">{editing.course_id?`Linked to ${availableCourses.find(c=>c.id===editing.course_id)?.code||'course'}${editing.week_number?` · Week ${editing.week_number}`:''}`:'Personal task'} — editing its date or completion here updates the same task in Study.</p>}
          <div className="planner-v05-form-columns"><FormRow label="Planned work date"><input type="date" max={draft.due_date||undefined} value={draft.planned_date} onChange={e=>setDraft(p=>({...p,planned_date:e.target.value}))}/></FormRow><FormRow label="Due date (optional)"><input type="date" min={draft.planned_date||undefined} value={draft.due_date} onChange={e=>setDraft(p=>({...p,due_date:e.target.value}))}/></FormRow></div>
          {formDateInvalid&&<p role="alert" className="planner-v05-drop-notice"><AlertTriangle size={15}/> Planned date cannot be after the deadline.</p>}
          <div className="planner-v05-form-columns"><FormRow label="Priority"><select value={draft.priority} onChange={e=>setDraft(p=>({...p,priority:e.target.value as Priority}))}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></FormRow><FormRow label="Repeat"><select value={draft.repeat} disabled={(editing?.kind||draft.kind)==='assignment'} onChange={e=>setDraft(p=>({...p,repeat:e.target.value as Repeat}))}>{Object.entries(cadenceLabel).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></FormRow></div>
          {draft.repeat!=='none'&&<p className="planner-v05-hint"><Repeat2 size={13}/> When you complete this task, a new one will be scheduled for the next {draft.repeat==='daily'?'day':draft.repeat==='weekly'?'week':'month'}. No background tasks are generated.</p>}
          <FormRow label="Notes (optional)"><textarea rows={3} value={draft.notes} onChange={e=>setDraft(p=>({...p,notes:e.target.value}))} placeholder="Details, checklist notes or reference links"/></FormRow>
          {editing?.kind==='assignment'&&<label className="planner-v05-submitted"><input type="checkbox" checked={draft.submitted} onChange={e=>setDraft(p=>({...p,submitted:e.target.checked}))}/> Officially submitted</label>}
          <div className="planner-v05-formactions">{editing?.course_id&&editing.week_number!==null&&<button type="button" className="btn secondary" disabled={busy} onClick={()=>void removeFromTasks(editing)}><X size={15}/> Remove from Tasks</button>}{editing&&<button type="button" className="btn secondary planner-v05-delete" disabled={busy} onClick={()=>void remove(editing)}><Trash2 size={15}/> Delete permanently</button>}
            <button type="button" className="btn secondary" disabled={busy} onClick={closeForm}>Cancel</button><button className="btn primary" disabled={busy||formDateInvalid||!draft.title.trim()||(draft.repeat!=='none'&&!draft.planned_date)} aria-busy={busy}>{busy&&<LoaderCircle className="spin" size={14}/>} {busy?'Saving…':editing?'Save changes':'Create task'}</button></div>
        </form>
    </dialog>}
  </>;
}
