'use client';

import { useState } from 'react';
import { Pause, Play, Timer } from 'lucide-react';
import type { Course, FocusSession, Item } from '@/lib/types';
import type { FocusClockAnchor } from '@/lib/focus-timing';
import { SectionTitle } from './common';
import { ReaderClock } from './focus-elapsed';

type Mode = '25' | '50' | '90' | 'free';
export type ReaderFocusControls = {
  session?: FocusSession;
  anchor: FocusClockAnchor | null;
  busy: boolean;
  mode: Mode;
  label: string;
  course?: string;
  message: string;
  start: (item: string, mode: Mode) => void;
  toggle: () => void;
  finish: () => void;
};

export function ReaderFocus({ controls, course, suggested, items }: {
  controls: ReaderFocusControls; course?: Course; suggested?: Item; items: Item[];
}) {
  const [draft,setDraft]=useState<{item:string;mode:Mode}|null>(null);
  const {session,busy,message}=controls;
  const paused=session?.status==='paused';
  const choices=items.filter(item=>!item.done);
  if(suggested&&!choices.some(item=>item.id===suggested.id))choices.unshift(suggested);
  const disabled=busy||course?.archived;
  const notice=message&&<small role="status">{message}</small>;
  if(session)return <div className="reader-focus auleno-feature">
    <div className="reader-focus-row">
      <div role="status"><SectionTitle title={paused?'Paused':'Focusing'} icon={Timer}/></div>
      <small>{session.mode==='free'?'Stopwatch':session.mode+' min target'}</small>
    </div>
    <ReaderClock session={session} anchor={controls.anchor}/>
    <div><b>{controls.label}</b><small>{controls.course||'Personal'}{session.week_number?' · Week '+session.week_number:''}</small></div>
    <div className="reader-focus-row">
      <button type="button" className="btn primary" disabled={busy} onClick={controls.toggle}>
        {paused?<Play size={14}/>:<Pause size={14}/>}{paused?'Resume':'Pause'}
      </button>
      <button type="button" className="btn secondary" disabled={busy} onClick={controls.finish}>Finish</button>
    </div>
    {notice}
  </div>;
  if(!draft)return <>
    {notice}
    <button type="button" className="btn primary full" disabled={disabled}
      onClick={()=>setDraft({item:suggested?.id||'',mode:controls.mode})}>
      <Timer size={16}/> Start Focus
    </button>
    {suggested&&<small>Next activity · {suggested.title}</small>}
  </>;
  const item=choices.find(i=>i.id===draft.item);
  return <form className="reader-focus auleno-feature" onKeyDown={event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setDraft(null);}
  }} onSubmit={event=>{
    event.preventDefault();
    if(disabled||draft.item&&!item)return;
    setDraft(null);
    controls.start(draft.item,draft.mode);
  }}>
    <SectionTitle title="Start Focus?" icon={Timer}/>
    <label>{course?.code||'Personal'}{item?.week_number?' · Week '+item.week_number:''}
      <select aria-label="Activity" autoFocus value={draft.item} onChange={e=>setDraft({...draft,item:e.target.value})}>
        <option value="">{course?'Course only':'General focus'}</option>
        {draft.item&&!item&&<option disabled value={draft.item}>Choose another activity</option>}
        {choices.map(i=><option key={i.id} value={i.id}>{i.title}</option>)}
      </select>
    </label>
    <label>Duration
      <select value={draft.mode} onChange={e=>setDraft({...draft,mode:e.target.value as Mode})}>
        {(['25','50','90','free'] as const).map(m=><option key={m} value={m}>{m==='free'?'Stopwatch':m+' minutes'}</option>)}
      </select>
    </label>
    <div className="reader-focus-row">
      <button type="button" className="btn secondary" onClick={()=>setDraft(null)}>Cancel</button>
      <button type="submit" className="btn primary" disabled={disabled||!!draft.item&&!item}>Start</button>
    </div>
  </form>;
}
