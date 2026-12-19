'use client';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Columns2, Download, Ellipsis, ExternalLink, Files, FileText, Maximize2, Minimize2, PanelRightClose, PanelRightOpen, Plus, RotateCcw, Timer, X } from 'lucide-react';
import type { Course, Item, Resource } from '@/lib/types';
import { activityResources, isExamResource, readerMaterials, resourcePdfId } from '@/lib/resource-links';
import { examName } from '@/lib/exam-prep';
import { sortWeeklyActivities } from '@/lib/task-view';
import { activityReference } from '@/lib/activity-display';
import { PdfReader } from './pdf-reader';
import { type PdfMarkChange, type PdfSession, type StudyPdf } from '@/lib/pdf-study';

import { ReaderClock } from './focus-elapsed';
import { ReaderFocus, type ReaderFocusControls } from './reader-focus';

type Props = {
  focus?: ReaderFocusControls;
  pdf: StudyPdf; session: PdfSession; openingOverlay: ReactNode; pickerOpen: boolean;
  items: Item[]; course?: Course; resource?: Resource; resources: Resource[];
  pendingItems: ReadonlySet<string>; completingIds: ReadonlySet<string>;
  onClose: () => void; onPage: (key: string, page: number) => void;
  onZoom: (key: string, zoom: string) => void;
  onCloseTab: (key: string) => void; onSelectTab: (key: string) => void;
  onSplit: (key: string | null) => void; onResizeSplit: (percent: number) => void; onMinimize: () => void;
  onOpenPicker: () => void; onExpand: () => void;
  onMark: (key: string, change: PdfMarkChange) => Promise<void>;
  onLoadMarks: (key: string) => void;
  onOpenResource: (resource: Resource, beside?: boolean) => void;
  onBrowseCourse?: () => void;
  onToggleItem: (item: Item) => void; onFocus: (item?: Item) => void;
};
const materialLabels: Record<Resource['kind'],string> = {
  slides:'Slides',annotated:'Annotated notes',handwritten:'Handwritten notes',textbook:'Textbook',
  exam_paper:'Question paper',exam_solution:'Solution',other:'Resource',
};
const materialPreviewCount=4;
const pdfReaderPreference = 'studyhub.pdfjs-reader';
const desktop = process.env.NEXT_PUBLIC_STUDY_HUB_DESKTOP_BUILD === '1';
const splitMin = 30;
const splitMax = 70;

function prefersPdfJs() {
  if(desktop)return true;
  try { return window.localStorage.getItem(pdfReaderPreference) === 'enabled'; }
  catch { return false; }
}

/** Native browser PDF iframe: preserves PDF annotations/links in original PDFs.
 * The saved page is explicit; native PDF scrolling is not accessible across the iframe.
 */
export function PdfWorkspace({ pdf, session, openingOverlay, pickerOpen, items, course, resource, resources, pendingItems, completingIds,
  onClose, onPage, onZoom, onCloseTab, onSelectTab, onSplit, onResizeSplit, onMinimize, onOpenPicker, onExpand,
  onMark, onLoadMarks, onOpenResource, onBrowseCourse, onToggleItem, onFocus, focus }: Props) {
  const [draft,setDraft] = useState(String(pdf.page));
  const [studyOpen,setStudyOpen] = useState(!!course);
  const [readingMode,setReadingMode] = useState(false);
  const readingModeButton = useRef<HTMLButtonElement>(null);
  const exitReadingModeButton = useRef<HTMLButtonElement>(null);
  const restoreReadingModeFocus = useRef(false);
  const [frameReady,setFrameReady] = useState(false);
  const [frameSlow,setFrameSlow] = useState(false);
  const [frameError,setFrameError] = useState(false);
  const [frameRevision,setFrameRevision] = useState(0);
  const [pdfJs,setPdfJs] = useState(prefersPdfJs);
  const [failedKey,setFailedKey] = useState<string | null>(null);
  const dialogRef=useRef<HTMLDivElement>(null);
  const optionsRef=useRef<HTMLDetailsElement>(null);
  const splitPickerRef=useRef<HTMLDetailsElement>(null);
  const otherTabsRef=useRef<HTMLDetailsElement>(null);
  const activeTabRef=useRef<HTMLButtonElement>(null);
  const restoreTabFocus=useRef(false);
  const restoreModeFocus=useRef(false);
  const workspaceId=useId();
  const [toolbarHost,setToolbarHost]=useState<HTMLDivElement|null>(null);
  const panesRef=useRef<HTMLDivElement>(null);
  const dragRef=useRef<{id:number;offset:number}|null>(null);
  const {splitPercent,minimized}=session;
  const opening = Boolean(openingOverlay);
  const [stacked,setStacked]=useState(false);
  const sizeSplit=(value:number)=>onResizeSplit(Math.max(splitMin,Math.min(splitMax,Math.round(value))));
  const pdfJsFailed=failedKey===pdf.key;
  const usePdfJs = pdfJs && !pdfJsFailed;
  const split = usePdfJs ? session.tabs.find(tab=>tab.key===session.split && tab.key!==pdf.key) : undefined;
  const panes=split?(session.splitFirst===split.key?[split,pdf]:[pdf,split]):[pdf];
  const otherTabs=split&&!minimized?session.tabs.filter(tab=>tab.key!==pdf.key&&tab.key!==split.key):[];
  const splitStyle=split?{
    '--pdf-split-ratio':splitPercent/100,
    '--pdf-split-first':`${splitPercent}fr`,
    '--pdf-split-second':`${100-splitPercent}fr`,
  } as CSSProperties:undefined;
  const chooseSplit=(key:string|null)=>{
    const picker=splitPickerRef.current;
    if(picker){picker.open=false;picker.querySelector('summary')?.focus();}
    onSplit(key);
  };
  const handlePdfJsFailure = useCallback(() => {
    setFrameReady(false);
    setFailedKey(pdf.key);
  }, [pdf.key]);
  const changeViewer = () => {
    if(optionsRef.current)optionsRef.current.open=false;
    const enabled = !usePdfJs;
    setPdfJs(enabled);
    setFailedKey(null);
    setFrameReady(false);
    setFrameSlow(false);
    setFrameError(false);
    try { window.localStorage.setItem(pdfReaderPreference, enabled ? 'enabled' : 'disabled'); }
    catch { /* The choice still applies to this open reader. */ }
  };
  useEffect(()=>setDraft(String(pdf.page)),[pdf.page]);
  useEffect(()=>{
    if(readingMode)exitReadingModeButton.current?.focus({preventScroll:true});
    else if(restoreReadingModeFocus.current){
      restoreReadingModeFocus.current=false;
      readingModeButton.current?.focus({preventScroll:true});
    }
  },[readingMode]);
  const exitReadingMode=useCallback((restoreFocus=true)=>{
    restoreReadingModeFocus.current=restoreFocus;
    setReadingMode(false);
  },[]);
  useEffect(()=>{
    if(!restoreTabFocus.current)return;
    restoreTabFocus.current=false;
    activeTabRef.current?.focus();
  },[pdf.key,session.tabs.length]);
  useEffect(()=>{
    if(!restoreModeFocus.current)return;
    restoreModeFocus.current=false;
    dialogRef.current?.querySelector<HTMLButtonElement>(minimized?'.pdfjs-expand-reader':'.pdfjs-minimize-reader')
      ?.focus({preventScroll:true});
  },[minimized]);
  useEffect(()=>{
    const narrow=window.matchMedia('(max-width: 690px)');
    if(narrow.matches)setStudyOpen(false);
    const measure=()=>setStacked(narrow.matches);
    measure();
    narrow.addEventListener('change',measure);
    return ()=>narrow.removeEventListener('change',measure);
  },[]);
  useEffect(()=>{
    // The onLoad event can be quicker than a passive effect for small documents.
    // Do not reset an already-ready frame after onLoad.
    setFrameSlow(false);setFrameError(false);
    if(frameReady||usePdfJs)return;
    const timer=window.setTimeout(()=>setFrameSlow(true),20000);
    return ()=>window.clearTimeout(timer);
  },[pdf.url,frameRevision,frameReady,usePdfJs]);
  useEffect(()=>{
    const dialog=dialogRef.current;
    const opener=document.activeElement;
    if(dialog&&!dialog.contains(opener))dialog.querySelector<HTMLButtonElement>('.pdf-close-reader')?.focus();
    return ()=>{if(opener instanceof HTMLElement&&opener.isConnected&&!dialog?.contains(opener))opener.focus();};
  },[]);
  useEffect(()=>{
    const handler=(event:KeyboardEvent)=>{
      if(pickerOpen||event.defaultPrevented||document.querySelector('dialog[open]'))return;
      if(minimized&&(!(event.target instanceof Node)||!dialogRef.current?.contains(event.target)))return;
      if(event.key==='Escape'){
        if(opening)return;
        const options=[optionsRef.current,splitPickerRef.current,otherTabsRef.current].find(menu=>menu?.open);
        if(options?.open){options.open=false;options.querySelector('summary')?.focus();}
        else if(readingMode)exitReadingMode();
        else onClose();
        return;
      }
      if(!minimized&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'
        && event.target instanceof Node&&dialogRef.current?.contains(event.target)){
        const search=toolbarHost?.querySelector<HTMLInputElement>('input[type="search"]:not(:disabled)');
        const toggle=toolbarHost?.querySelector<HTMLButtonElement>('.pdfjs-search-toggle:not(:disabled)');
        if(search||toggle){
          event.preventDefault();
          if(readingMode)exitReadingMode(false);
          if(search){
            if(readingMode)window.requestAnimationFrame(()=>{search.focus();search.select();});
            else {search.focus();search.select();}
          }else toggle?.click();
        }
        return;
      }
      if(event.key!=='Tab'||minimized)return;
      const controls=Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],iframe,summary,[tabindex="0"]'
      )??[]).filter(control=>control.tabIndex>=0&&control.getClientRects().length>0);
      const first=controls[0], last=controls.at(-1);
      if(event.shiftKey&&document.activeElement===first&&last){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last&&first){event.preventDefault();first.focus();}
    };
    const dismiss=(event:PointerEvent)=>{
      for(const menu of [optionsRef.current,splitPickerRef.current,otherTabsRef.current]){
        if(menu?.open&&event.target instanceof Node&&!menu.contains(event.target))menu.open=false;
      }
    };
    document.addEventListener('keydown',handler);
    document.addEventListener('pointerdown',dismiss);
    return ()=>{document.removeEventListener('keydown',handler);document.removeEventListener('pointerdown',dismiss);};
  },[minimized,onClose,opening,pickerOpen,toolbarHost,readingMode,exitReadingMode]);
  const savePage=()=>{
    const page=Number(draft);
    if(!draft.trim()||!Number.isFinite(page)){setDraft(String(pdf.page));return;}
    const next=Math.max(1,Math.min(20000,Math.floor(page)));
    setDraft(String(next));
    if(next!==pdf.page)onPage(pdf.key,next);
  };
  const exam=!!resource&&isExamResource(resource.kind);
  const sameWeekItems=pdf.weekNumber==null?[]:sortWeeklyActivities(items.filter(item=>item.course_id===pdf.courseId&&item.week_number===pdf.weekNumber));
  const related=readerMaterials(resource,pdf.weekNumber,sameWeekItems,resources);
  const linkedItems=resource?sameWeekItems.filter(item=>activityResources(item,[resource]).length>0):[];
  const assignments=linkedItems.flatMap(item=>{
    const pages=item.page_start!=null||item.page_end!=null
      ? `Pages ${item.page_start??'…'}${item.page_end!=null&&item.page_end!==item.page_start?`–${item.page_end}`:''}`
      : undefined;
    const reference=[activityReference(item),pages].filter(Boolean).join(' · ');
    return reference?[{id:item.id,title:item.title,reference}]:[];
  });
  const openingActivity=linkedItems.find(item=>item.id===pdf.activityId);
  const linkedTask=openingActivity&&!openingActivity.done?openingActivity:resource&&items.find(item=>!item.done&&activityResources(item,[resource]).length>0
    && (exam?item.kind==='revision':item.week_number===pdf.weekNumber));
  const focusItem=linkedTask||sameWeekItems.find(item=>!item.done);
  const context=pdf.weekNumber!=null?`Week ${pdf.weekNumber}`:exam?'Exam Prep':course?'Course Library':'Drive preview';
  const miniReference=(assignments.find(item=>item.id===pdf.activityId)??assignments[0])?.reference
    ?? (course?`${course.code} · ${context}`:context);
  const title=resource?.kind==='exam_paper'?examName(resource):pdf.title;
  const renderTab=(tab:StudyPdf,pane?:'first'|'second')=>{
    const selected=tab.key===pdf.key;
    const paneId=pane?`${workspaceId}-${pane}`:undefined;
    const side=pane==='first'?(stacked?'Top PDF':'Left PDF'):(stacked?'Bottom PDF':'Right PDF');
    const inMenu=!!split&&!pane;
    const closeOtherTabs=()=>{
      if(inMenu&&otherTabsRef.current){
        otherTabsRef.current.open=false;
        restoreTabFocus.current=true;
      }
    };
    return <div className="pdfjs-tab" key={tab.key} data-active={selected} data-pane={pane}>
      <button ref={selected?activeTabRef:undefined} type="button" className="btn secondary small pdfjs-select-tab"
        aria-pressed={selected} title={tab.title} aria-label={tab.title} aria-controls={paneId} aria-describedby={paneId?`${paneId}-label`:undefined}
        onClick={()=>{closeOtherTabs();onSelectTab(tab.key);}}>
        {selected?<BookOpen size={15} aria-hidden="true"/>:<FileText size={14} aria-hidden="true"/>}
        <span className="pdfjs-tab-text">
          <strong>{selected?title:tab.title}</strong>
          {paneId?<small id={`${paneId}-label`}>{side}</small>:selected&&<small>{course?`${course.code} · ${context}`:context}</small>}
        </span>
      </button>
      <button type="button" className="btn secondary small pdfjs-close-tab" aria-label={`Close PDF tab ${tab.title}`}
        onClick={()=>{closeOtherTabs();onCloseTab(tab.key);}}><X size={13} aria-hidden="true"/></button>
    </div>;
  };
  const openTabButton=<button type="button" className="btn secondary small pdfjs-open-tab"
    aria-label="Open PDF" title="Open PDF" onClick={onOpenPicker}><Plus size={15} aria-hidden="true"/><span>Open PDF</span></button>;
  const materialRow=(entry:Resource)=>{
    const name=entry.kind==='exam_paper'?examName(entry):entry.title;
    const pdfId=resourcePdfId(entry);
    const Icon=pdfId?BookOpen:ExternalLink;
    const partner=split && split.resourceId===entry.id ? split : undefined;
    const paneLabel=panes[0]===partner ? (stacked?'top':'left') : (stacked?'bottom':'right');
    return <div className="pdf-related-row" key={entry.id}>
      <button type="button" className="pdf-related" title={entry.title} onClick={()=>partner?onSelectTab(partner.key):onOpenResource(entry)}>
        <FileText size={16} aria-hidden="true"/>
        <span className="pdf-related-copy"><strong>{name}</strong><small>{materialLabels[entry.kind]}</small></span>
        <Icon size={14} aria-hidden="true"/>
      </button>
      {partner ? <button type="button" className="btn secondary small pdf-open-beside"
        onClick={()=>onSelectTab(partner.key)}>Focus {paneLabel} pane</button> :
        usePdfJs&&pdfId&&entry.id!==pdf.resourceId&&
        <button type="button" className="btn secondary small pdf-open-beside" aria-label={`Open ${name} beside current PDF`}
          onClick={()=>onOpenResource(entry,true)}><Columns2 size={14} aria-hidden="true"/> Open beside</button>}
    </div>;
  };
  return <div ref={dialogRef} className={'pdf-overlay pdf-workspace'+(studyOpen?'':' pdf-expanded')+(minimized?' pdf-docked':'')} data-reading-mode={readingMode||undefined}
    style={splitStyle} role={minimized?'region':'dialog'} aria-modal={minimized?undefined:true} aria-label={`Reading ${pdf.title}`}>
    <div className={'pdfjs-tabs'+(split&&!minimized?' is-split':'')}>
      <nav className="pdfjs-tab-list" aria-label="Open PDFs">
        {minimized?<div className="pdfjs-dock-title" title={title}><BookOpen size={16} aria-hidden="true"/><strong>{title}</strong></div>
          :split?renderTab(panes[0],'first'):session.tabs.map(tab=>renderTab(tab))}
        {!split&&!minimized&&openTabButton}
        <div className="pdfjs-tab-end">
          {split&&!minimized&&renderTab(panes[1],'second')}
          <div className="pdfjs-reader-actions">
            {otherTabs.length>0&&<details className="pdfjs-options pdfjs-other-tabs" ref={otherTabsRef}>
              <summary className="btn secondary small" aria-label="Other open PDFs" title="Other open PDFs"><Files size={15} aria-hidden="true"/></summary>
              <div className="pdfjs-options-popover" role="group" aria-label="Other open PDF tabs">
                {otherTabs.map(tab=>renderTab(tab))}
              </div>
            </details>}
            {(split||minimized)&&openTabButton}
            {!desktop&&!minimized&&!split&&<a className="btn secondary small pdfjs-download" href={pdf.url}
              download={pdf.title.toLowerCase().endsWith('.pdf')?pdf.title:pdf.title+'.pdf'} aria-label={`Download ${pdf.title}`}>
              <Download size={15} aria-hidden="true"/><span>Download</span>
            </a>}
            {!minimized&&usePdfJs&&session.tabs.length>1&&<details className="pdfjs-options pdfjs-split-picker" ref={splitPickerRef} onKeyDown={event=>{
              if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
              const picker=event.currentTarget;
              if(!picker.open&&(event.key==='Home'||event.key==='End'))return;
              const choices=Array.from(picker.querySelectorAll<HTMLButtonElement>('.pdfjs-options-popover button'));
              if(!choices.length)return;
              event.preventDefault();
              picker.open=true;
              const index=choices.findIndex(choice=>choice===document.activeElement);
              const next=event.key==='Home'?0:event.key==='End'?choices.length-1:
                event.key==='ArrowDown'?(index+1)%choices.length:(index<=0?choices.length-1:index-1);
              choices[next].focus();
            }}>
              <summary className="btn secondary small" aria-label="Split view" title={split ? `Split view with ${split.title}` : 'Split view is off'}>
                <Columns2 size={15} aria-hidden="true"/><span className="pdfjs-split-label">Split view <span className="pdfjs-split-state">{split?'On':'Off'}</span></span><ChevronDown className="pdfjs-split-chevron" size={13} aria-hidden="true"/>
              </summary>
              <div className="pdfjs-options-popover" role="group" aria-label="Split view documents">
                <button type="button" className="btn secondary small" aria-pressed={!split} onClick={()=>chooseSplit(null)}>
                  <span>Off</span>{!split&&<Check size={14} aria-hidden="true"/>}
                </button>
                {session.tabs.filter(tab=>tab.key!==pdf.key).map(tab=><button key={tab.key} type="button"
                  className="btn secondary small" aria-pressed={split?.key===tab.key} title={tab.title} onClick={()=>chooseSplit(tab.key)}>
                  <span>{tab.title}</span>{split?.key===tab.key&&<Check size={14} aria-hidden="true"/>}
                </button>)}
              </div>
            </details>}
            {!minimized&&!usePdfJs&&<button type="button" className="btn secondary small pdf-viewer-choice" onClick={changeViewer}>
              {pdfJsFailed ? 'Retry PDF.js' : 'Try PDF.js'}
            </button>}
            {!minimized&&<button type="button" className="btn secondary small pdf-toggle-study" title={studyOpen?'Hide Study Mode':'Show Study Mode'} aria-label={studyOpen?'Hide Study Mode sidebar':'Show Study Mode sidebar'} aria-expanded={studyOpen} onClick={()=>setStudyOpen(value=>!value)}>{studyOpen?<PanelRightClose size={17}/>:<PanelRightOpen size={17}/>}{!studyOpen&&focus?.session?<ReaderClock compact session={focus.session} anchor={focus.anchor}/>:<span>Study panel</span>}</button>}
            {!desktop&&!minimized&&usePdfJs&&<details className="pdfjs-options" ref={optionsRef}>
              <summary className="btn secondary small" aria-label="Reader options" title="Reader options"><Ellipsis size={17} aria-hidden="true"/></summary>
              <div className="pdfjs-options-popover"><button type="button" className="btn secondary small" onClick={changeViewer}><ExternalLink size={15} aria-hidden="true"/> Use browser viewer</button></div>
            </details>}
            {!minimized&&usePdfJs&&<button ref={readingModeButton} type="button" className="btn secondary small pdfjs-reading-mode-toggle"
              aria-label="Enter distraction-free reading" title="Distraction-free reading" onClick={()=>setReadingMode(true)}><Maximize2 size={16} aria-hidden="true"/></button>}
            {minimized?<button type="button" className="btn secondary small pdfjs-expand-reader" title="Expand reader" aria-label="Expand"
              onClick={()=>{restoreModeFocus.current=true;onExpand();}}><Maximize2 size={15} aria-hidden="true"/><span>Expand</span></button>
              :<button type="button" className="btn secondary small pdfjs-minimize-reader" title="Minimize reader" aria-label="Minimize"
                onClick={()=>{restoreModeFocus.current=true;onMinimize();}}><Minimize2 size={15} aria-hidden="true"/><span>Minimize</span></button>}
            <button type="button" className="btn secondary small pdf-close-reader" aria-label="Close" title="Close reader" onClick={onClose}><X size={16} aria-hidden="true"/></button>
          </div>
        </div>
      </nav>
    </div>
    {usePdfJs ? <div className="pdfjs-toolbar-host" ref={setToolbarHost}>{minimized&&<small className="pdfjs-dock-reference" title={miniReference}>{miniReference}</small>}</div> :
      <div className="pdfjs-native-toolbar">
        {minimized&&<small className="pdfjs-dock-reference" title={miniReference}>{miniReference}</small>}
        <div className="pdf-bookmark" role="group" aria-label="PDF bookmark">
          <button type="button" className="btn secondary small" title="Previous bookmarked page" aria-label="Previous bookmarked page" disabled={pdf.page<=1} onClick={()=>onPage(pdf.key,pdf.page-1)}><ArrowLeft size={15}/></button>
          <label>{pdf.resourceId?'Saved page':'Page'} <input aria-label={pdf.resourceId?'Bookmarked PDF page':'PDF page'} type="number" min={1} max={20000} value={draft} onChange={e=>setDraft(e.target.value)} onBlur={savePage} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>
          <button type="button" className="btn secondary small" title="Next bookmarked page" aria-label="Next bookmarked page" disabled={pdf.page>=20000} onClick={()=>onPage(pdf.key,pdf.page+1)}><ArrowRight size={15}/></button>
        </div>
      </div>}
    <div className="pdf-reading-layout">
      <div className="pdf-document-panel">
        {pdfJsFailed&&<p className="pdfjs-fallback" role="status">PDF.js couldn’t display this document. The browser viewer is open.</p>}
        {usePdfJs ? <div ref={panesRef} className={split ? 'pdfjs-panes is-split' : 'pdfjs-panes'}>
          {panes.map((tab,index)=><PdfPane key={tab.url} id={split?`${workspaceId}-${index===0?'first':'second'}`:undefined} pdf={tab} primary={tab.key===pdf.key} compact={minimized}
            toolbarHost={tab.key===pdf.key?toolbarHost:null}
            onCancel={() => onCloseTab(tab.key)}
            onPrimaryFailure={handlePdfJsFailure} onPage={onPage} onZoom={onZoom} onMark={onMark} onLoadMarks={onLoadMarks}/>)}
          {split&&!minimized&&<div className="pdfjs-split-divider" role="separator" tabIndex={0} aria-label="Resize PDF panes"
            aria-orientation={stacked?'horizontal':'vertical'} aria-valuemin={splitMin} aria-valuemax={splitMax} aria-valuenow={splitPercent}
            aria-valuetext={`First PDF ${splitPercent} percent`} title="Drag to resize. Double-click to reset."
            onDoubleClick={()=>sizeSplit(50)}
            onKeyDown={event=>{
              const decrement=stacked?'ArrowUp':'ArrowLeft', increment=stacked?'ArrowDown':'ArrowRight';
              if(event.key===decrement||event.key===increment){event.preventDefault();sizeSplit(splitPercent+(event.key===decrement?-5:5));}
              else if(event.key==='Home'||event.key==='End'){event.preventDefault();sizeSplit(event.key==='Home'?splitMin:splitMax);}
              else if(event.key==='Enter'){event.preventDefault();sizeSplit(50);}
            }}
            onPointerDown={event=>{
              if(event.button!==0||dragRef.current)return;
              const rect=event.currentTarget.getBoundingClientRect();
              dragRef.current={id:event.pointerId,offset:stacked?event.clientY-rect.top:event.clientX-rect.left};
              event.currentTarget.focus();
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event=>{
              const drag=dragRef.current, panes=panesRef.current;
              if(!drag||drag.id!==event.pointerId||!panes)return;
              const rect=panes.getBoundingClientRect();
              const extent=stacked?rect.height-event.currentTarget.offsetHeight:rect.width-event.currentTarget.offsetWidth;
              const point=stacked?event.clientY-rect.top:event.clientX-rect.left;
              if(extent>0)sizeSplit((point-drag.offset)/extent*100);
            }}
            onLostPointerCapture={()=>{dragRef.current=null;}}/>}
        </div>
        : <div className="pdf-document-scroll">
          <div className="pdf-frame-wrap">
            <iframe key={`${pdf.url}-${pdf.page}-${frameRevision}`} title={pdf.title} src={`${pdf.url}#page=${pdf.page}`} className="pdf-frame"
              onLoad={()=>{setFrameReady(true);setFrameError(false);}} onError={()=>{setFrameError(true);setFrameReady(false);}}/>
            {!frameReady&&<div className="pdf-frame-loading">
              <div className="pdf-opening-card">
                <div className="pdf-opening-icon"><FileText size={23} aria-hidden="true"/></div>
                <strong role={frameError?'alert':'status'}>{frameError?'Could not display this PDF':'Preparing your PDF viewer'}</strong>
                <p>{frameError?'You can try loading the document again.':frameSlow?'The browser is still preparing this document. You can retry or close.':'The PDF is downloaded. Starting the browser reader…'}</p>
                <div className="pdf-opening-actions"><button type="button" className="btn secondary small" onClick={()=>{setFrameReady(false);setFrameSlow(false);setFrameError(false);setFrameRevision(value=>value+1);}}><RotateCcw size={15}/> Retry viewer</button><button type="button" className="btn secondary small" onClick={onClose}>Close</button></div>
              </div>
            </div>}
          </div>
        </div>}
      </div>
      {studyOpen&&<aside className="pdf-study-side" aria-label="Study activity sidebar">
        <div className="pdf-side-block pdf-study-header">
          <h3>Study panel</h3>
          {usePdfJs ? <p>{pdf.resourceId ? 'Reading position saves automatically.' : 'Reading position saves in this browser.'}</p>
            : pdf.resourceId&&<p>Enter a PDF page number in Saved page to return to it later.</p>}
          {focus?<ReaderFocus key={pdf.key} controls={focus} course={course} suggested={focusItem} items={sameWeekItems}/>:<>
          <button type="button" className="btn primary full" disabled={course?.archived} onClick={()=>onFocus(focusItem)}><Timer size={16} aria-hidden="true"/> Start Focus</button>
          {focusItem&&<small>Next activity · {focusItem.title}</small>}</>}
        </div>
        {assignments.length>0&&<section className="pdf-side-block pdf-study-references" aria-label="References for this PDF">
          <h3>This PDF · Week {pdf.weekNumber}</h3>
          <ul>{assignments.map(item=><li key={item.id} aria-current={item.id===pdf.activityId?true:undefined}>
            <strong>{item.title}</strong><span>{item.reference}</span>
          </li>)}</ul>
        </section>}
        {sameWeekItems.length>0&&<div className="pdf-side-block">
          <h3>Week {pdf.weekNumber} checklist <small>{sameWeekItems.filter(i=>i.done||completingIds.has(i.id)).length}/{sameWeekItems.length}</small></h3>
          {sameWeekItems.map(i=><label className={'pdf-check task-completion-row'+(completingIds.has(i.id)?' is-completing':'')} key={i.id}><input type="checkbox" className="task-completion-check" checked={i.done||completingIds.has(i.id)} disabled={!!course?.archived||pendingItems.has(i.id)||completingIds.has(i.id)} onChange={()=>onToggleItem(i)}/><span>{i.title}</span></label>)}
        </div>}
        {(related.length>0||onBrowseCourse)&&<div className="pdf-side-block">
          {related.length>0&&<>
            <h3>{exam?'Exam documents':`Week ${pdf.weekNumber} materials`}</h3>
            <div className="pdf-material-list">{related.slice(0,materialPreviewCount).map(materialRow)}</div>
            {related.length>materialPreviewCount&&<details className="pdf-more-materials">
              <summary>{related.length-materialPreviewCount} more materials <ChevronDown size={15} aria-hidden="true"/></summary>
              <div className="pdf-material-list">{related.slice(materialPreviewCount).map(materialRow)}</div>
            </details>}
          </>}
          {onBrowseCourse&&<button type="button" className="btn secondary small pdf-browse-course" onClick={onBrowseCourse}>{exam?'Open Exam Prep':'Open Course Library'} <ArrowRight size={14} aria-hidden="true"/></button>}
        </div>}
      </aside>}
    </div>
    {!minimized&&<footer className="pdfjs-reader-footer">
      <span><FileText size={13} aria-hidden="true"/> Page {pdf.page}</span><span>{usePdfJs?'PDF.js':'Browser reader'}</span>
    </footer>}
    {readingMode&&<button ref={exitReadingModeButton} type="button" className="btn secondary pdfjs-exit-reading-mode" onClick={()=>exitReadingMode()}>
      <Minimize2 size={15} aria-hidden="true"/> Exit reading mode
    </button>}
    {openingOverlay}
  </div>;
}

function PdfPane({ id, pdf, primary, compact, toolbarHost, onCancel, onPrimaryFailure, onPage, onZoom, onMark, onLoadMarks }: {
  id?: string; pdf: StudyPdf; primary: boolean; compact: boolean; toolbarHost: HTMLDivElement|null; onPrimaryFailure: () => void;
  onCancel: () => void;
  onPage: Props['onPage']; onZoom: Props['onZoom']; onMark: Props['onMark']; onLoadMarks: Props['onLoadMarks'];
}) {
  const [failed,setFailed] = useState(false);
  const fallback = useCallback(()=>setFailed(true),[]);
  useEffect(()=>{if(failed&&primary&&!id&&!desktop)onPrimaryFailure();},[failed,id,primary,onPrimaryFailure]);
  return <div id={id} className="pdfjs-pane" data-active={primary} data-pdf-title={pdf.title} inert={compact&&!primary}>
    {failed ? <>
      <div className="pdfjs-pane-recovery">
        <p role="status">{desktop?'Could not display this PDF.':'Could not display this PDF in Auleno. The browser viewer is open below.'}</p>
        <div className="pdf-opening-actions">
          <button type="button" className="btn secondary small" onClick={()=>setFailed(false)}>Retry PDF.js</button>
          <button type="button" className="btn secondary small" onClick={onCancel}>Close tab</button>
        </div>
      </div>
      {!desktop&&<iframe className="pdfjs-split-fallback" title={pdf.title} src={`${pdf.url}#page=${pdf.page}`}/>}
    </> : <PdfReader toolbarHost={toolbarHost} url={pdf.url} title={pdf.title} initialPage={pdf.page} initialZoom={pdf.zoom} compact={compact}
      onZoom={zoom=>onZoom(pdf.key,zoom)} marks={pdf.marks} autoFocus={primary} onCancel={onCancel}
      marksStatus={pdf.marksStatus} onLoadMarks={()=>onLoadMarks(pdf.key)}
      onPage={page=>onPage(pdf.key,page)} onMark={change=>onMark(pdf.key,change)} onFailure={fallback}/>}
  </div>;
}
