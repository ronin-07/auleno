'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { suggestDestination } from '@/lib/drive-suggestion';
import { SectionTitle } from './common';
import { Cloud, HardDrive, Folder, FolderPlus, LoaderCircle, RefreshCw } from 'lucide-react';
import { desktopSource, type DesktopSourceState, type DesktopDestination, type DesktopPdfMode } from '@/lib/desktop';
import { ResourceAssignmentFields } from '@/components/resources-view';
import { isExamResource } from '@/lib/resource-links';
import type { Course, Resource } from '@/lib/types';

export function useDesktopSources(enabled: boolean, drive: boolean) {
  const [folders, setFolders] = useState<DesktopSourceState['folders']>([]);
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const request = useRef(0);
  const activeRequest = useRef(false);
  const delayed = useRef(false);
  const refresh = useCallback(async (action: 'watch' | 'scan' | 'forget' = 'scan', folder?: string, background = false) => {
    if (!enabled || (activeRequest.current && background)) return;
    const generation = ++request.current;
    activeRequest.current = true;
    if (!background) setScanning(true);
    try {
      const result = await desktopSource<DesktopSourceState | null>(action, { folder });
      if (request.current === generation && result) {
        setFolders(previous => JSON.stringify(previous) === JSON.stringify(result.folders) ? previous : result.folders);
        delayed.current = result.folders.some(folder => folder.warning.includes('unavailable'));
        setError('');
      }
    } catch (failure) {
      if (generation === request.current) {
        delayed.current = true;
        setError(failure instanceof Error ? failure.message : 'Folder scan failed.');
      }
    } finally {
      if (generation === request.current) {
        activeRequest.current = false;
        if (!background) setScanning(false);
      }
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!document.hidden) await refresh('scan', undefined, true);
      if (active) timer = setTimeout(poll, delayed.current ? 120000 : 30000);
    }
    const resume = () => { if (!document.hidden) void refresh('scan', undefined, true); };
    document.addEventListener('visibilitychange', resume);
    void poll();
    return () => {
      active = false;
      ++request.current;
      activeRequest.current = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [enabled, refresh]);
  const [status,setStatus]=useState('Checking Drive…');
  const [linked,setLinked]=useState<{id:string;name:string;offline:boolean}[]>([]);
  const [reconnect,setReconnect]=useState(false);
  const [browsing,setBrowsing]=useState(false);
  const [connected,setConnected]=useState(false);
  const [syncing,setSyncing]=useState(false);
  const syncingRef=useRef(false);
  const sync=useCallback(async()=>{
    if(!enabled||!drive||syncingRef.current)return;
    syncingRef.current=true;
    setSyncing(true);
    try {
      const result=await desktopSource<{connected:boolean;browsing?:boolean;reconnect?:boolean;count:number;failed:number;linked?:typeof linked}>('sync');
      setReconnect(!!result.reconnect);
      setConnected(result.connected);
      setBrowsing(!!result.browsing);
      setLinked(result.linked??[]);
      setStatus(result.reconnect?'Reconnect to resume sync. Your PDFs are preserved.':!result.connected?'Connect Google Drive to choose PDFs.':result.failed?
        result.failed+' PDFs could not sync. Check access and retry.':
        result.count+' linked · Last checked '+new Date().toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}));
    } catch {setStatus('Sync paused. Check your connection or reconnect Drive.');}
    finally {syncingRef.current=false;setSyncing(false);}
  },[enabled,drive]);
  useEffect(()=>{
    if(!enabled||!drive)return;
    void sync();
    const timer=setInterval(sync,900000);
    window.addEventListener('online',sync);
    return ()=>{clearInterval(timer);window.removeEventListener('online',sync);};
  },[enabled,drive,sync]);
  return enabled ? { folders, drive, error, refresh, scanning, sync, syncing, status, browsing, connected, linked, reconnect } : null;
}

type ImportProgress = {phase: string; cancelled: boolean};

export function ImportControls() {
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await desktopSource<ImportProgress>('progress');
        if (active) setProgress(result);
      } catch { /* The original request reports any backend failure. */ }
      if (active) timer = setTimeout(read, 1000);
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  const finishing = progress?.phase === 'saving' || progress?.phase === 'idle';
  const cancel = async () => {
    try { setProgress(await desktopSource<ImportProgress>('cancel')); }
    catch { setError('Could not cancel. Try again.'); }
  };
  return <>
    <span role="status">{error || (progress?.cancelled ? 'Cancelling…' : finishing ? 'Finishing…' :
      progress?.phase.startsWith('Adding') ? progress.phase : '')}</span>
    <button type="button" className="btn secondary" disabled={!progress || finishing || progress.cancelled}
      onClick={() => void cancel()}>Cancel</button>
  </>;
}

type Sources = NonNullable<ReturnType<typeof useDesktopSources>>;

type DriveEntry = {id:string; name:string; size:number; folder:boolean; disabled:boolean};
type Location = {path: DriveEntry[]; query:string};
type DrivePage = Location & {entries:DriveEntry[]; cursor?:string};
const root: Location = {path:[], query:''};

export function SourceImport({ sources, drive, courses, initial, busy, onUploading, onImported }: {
  sources: Sources; drive: boolean; courses: Course[]; initial: DesktopDestination | null; busy: boolean;
  onUploading: (pending: boolean) => void; onImported: (message: string) => Promise<void>;
}) {
  const [courseId, setCourse] = useState(initial?.courseId ?? '');
  const [week, setWeek] = useState(initial?.weekNumber ?? 0);
  const [kind, setKind] = useState<Resource['kind']>(initial?.kind ?? 'other');
  const [mode, setMode] = useState<DesktopPdfMode>('link');
  const [folderId, setFolder] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [page,setPage]=useState<DrivePage|null>(null);
  const [search,setSearch]=useState('');
  const [chosen,setChosen]=useState<DriveEntry[]>([]);
  const marked=chosen.map(file=>file.id);
  const suggestion=suggestDestination(chosen.map(f=>f.name),courses);
  const sync=sources.sync;
  const availability=async(id:string,offline:boolean)=>{
    setPending(true);setError('');onUploading(true);
    try {
      await desktopSource('availability',{files:[id],mode:offline?'link':'copy'});
      await sync();
    } catch(failure){setError(failure instanceof Error?failure.message:'Could not update storage.');}
    finally {setPending(false);onUploading(false);}
  };
  const browse=async(location:Location, cursor?:string)=>{
    setError(''); setPending(true); onUploading(true);
    try {
      const result=await desktopSource<Pick<DrivePage,'entries'|'cursor'>>('browse',{
        folder:location.path.at(-1)?.id, query:location.query, cursor, files:marked,
      });
      const entries=cursor && page ? [...page.entries, ...result.entries] : result.entries;
      setPage({...location,cursor:result.cursor,entries:[...new Map(entries.map(f=>[f.id,f])).values()]});
      setSearch(location.query);
    } catch(failure){
      setError(failure instanceof Error?failure.message:'Could not browse Drive.');
      void sync();
    } finally {setPending(false);onUploading(false);}
  };
  const toggle=(file:DriveEntry)=>{
    if(marked.includes(file.id)){
      setChosen(chosen.filter(f=>f.id!==file.id));
    } else if(marked.length<30){
      setChosen([...chosen,file]);
    }
  };
  const account=async(action:'connect'|'disconnect'|'reconnect')=>{
    setError('');setPending(true);onUploading(true);
    try {
      await desktopSource(action);
      if(action==='disconnect'){
        setChosen([]); setPage(null); setSearch('');
      } else {
        await browse(root);
      }
      void sync();
    } catch(failure){setError(failure instanceof Error?failure.message:'Drive unavailable.');}
    finally {setPending(false);onUploading(false);}
  };
  const folder = sources.folders.find(f => f.id === folderId) ?? sources.folders[0];
  const selected = folder?.files.filter(file => checked.includes(file.id)).map(file => file.id) ?? [];
  const blocked = pending || busy || (!drive && sources.scanning);
  const choose = (id: string) => { setFolder(id); setChecked([]); setError(''); };
  const submit = async () => {
    if (blocked || (drive ? !chosen.length : !selected.length)) return;
    setError(''); setPending(true); onUploading(true);
    try {
      const result = await desktopSource<{added: number; skipped: number}>(drive ? 'link' : 'add', {
        folder: drive ? undefined : folder?.id, files: drive ? marked : selected, mode,
        destination: { courseId: courseId || undefined, weekNumber: courseId && week && !isExamResource(kind) ? week : undefined, kind },
      });
      setChecked([]);
      if(drive){setChosen([]);setPage(null);void sync();}
      void sources.refresh();
      await onImported(`${result.added} added · ${result.skipped} already in this destination`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not add PDFs.');
      if (!drive) await sources.refresh();
    } finally { setPending(false); onUploading(false); }
  };
  return <form id={drive ? 'desktop-drive-panel' : 'desktop-watch-panel'} onSubmit={event => { event.preventDefault(); void submit(); }}>
    {drive ? sources.drive ? <>
      <div className="import-surface">
      <SectionTitle title={sources.connected?'Google Drive connected':'Link PDFs from Google Drive'} icon={Cloud}/>
      <div className="desktop-file-selection drive-summary">
        <span role="status">{sources.syncing?'Checking Drive…':sources.status}</span>
        {sources.connected&&<button type="button" className="btn small secondary" disabled={blocked||sources.syncing} onClick={()=>void sync()}><RefreshCw size={15}/> Sync now</button>}
        {sources.connected&&<button type="button" className="btn small secondary" disabled={blocked||sources.syncing}
          onClick={()=>void account('disconnect')}>Disconnect</button>}
      </div>
      {!sources.browsing && <p>Read-only access lets Auleno see and download all Drive files. Browse folders and choose PDFs here. No Drive indexing.</p>}
      {(!page || !sources.browsing) && <button type="button" className="btn primary" disabled={blocked||sources.syncing}
        onClick={()=>sources.browsing?void browse(root):void account(sources.connected||sources.reconnect?'reconnect':'connect')}>
        <Cloud size={16}/> {sources.browsing?'Browse Drive folders':sources.reconnect?'Reconnect Google Drive':
          sources.connected?'Allow read-only browsing':'Connect Google Drive'}
      </button>}
      {page && sources.browsing && <>
        <div className="desktop-file-selection">
          <button type="button" className="btn secondary small" disabled={blocked}
            onClick={()=>void browse(root)}>My Drive</button>
          {(page.path.length>0 || page.query) && <button type="button" className="btn secondary small" disabled={blocked}
            onClick={()=>void browse({path:page.path.slice(0,-1),query:''})}>Back</button>}
          <span style={{overflowWrap:'anywhere'}}>{page.query?'Results for “'+page.query+'”':page.path.map(f=>f.name).join(' / ')}</span>
          <button type="button" className="btn secondary small" disabled={blocked} onClick={()=>setPage(null)}>Hide folders</button>
        </div>
        <div className="desktop-file-selection">
          <input type="search" aria-label="Search Drive by name" placeholder="Drive name starts with…" maxLength={160}
            style={{minWidth:0,maxWidth:'100%'}} value={search} disabled={blocked} onChange={e=>setSearch(e.target.value)}
            onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void browse({path:[],query:search.trim()});}}}/>
          <button type="button" className="btn small secondary" disabled={blocked} onClick={()=>void browse({path:[],query:search.trim()})}>Search Drive</button>
          <span role="status">{chosen.length} of 30 selected</span>
          <ul aria-label="Drive folders and PDFs">{page.entries.map(file=><li key={file.id}>
            {file.folder ? <button type="button" className="btn small secondary" disabled={blocked}
              style={{whiteSpace:'normal',overflowWrap:'anywhere',maxWidth:'100%'}}
              onClick={()=>void browse({path:[...page.path,file],query:''})}>
              <Folder size={15}/>{file.name}</button> :
              <label style={{overflowWrap:'anywhere'}}><input type="checkbox" checked={marked.includes(file.id)}
                disabled={blocked||file.disabled||(!marked.includes(file.id)&&chosen.length>=30)}
                onChange={()=>toggle(file)}/> {file.name}{file.disabled?' · Empty or exceeds 100 MiB':''}</label>}
          </li>)}</ul>
          {!page.entries.length&&!page.cursor&&<p role="status">No folders or PDFs found.</p>}
          {page.cursor&&<button type="button" className="btn small secondary" disabled={blocked}
            onClick={()=>void browse(page,page.cursor)}>Show more</button>}
        </div>
      </>}
      </div>
      {!!sources.linked.length&&<details><summary>Manage offline copies</summary>
        {sources.linked.map(file=><div key={file.id} className="desktop-file-selection">
          <span style={{overflowWrap:'anywhere'}}>{file.name}</span>
          <button type="button" className="btn small secondary" disabled={blocked||sources.syncing}
            onClick={()=>void availability(file.id,file.offline)}>{file.offline?'Remove offline copy':'Make available offline'}</button>
        </div>)}
      </details>}
      {!!chosen.length&&<p>Selected PDFs</p>}
      {chosen.map(f=><p key={f.id}><label style={{overflowWrap:'anywhere'}}>
        <input type="checkbox" disabled={blocked} checked
          onChange={()=>toggle(f)}/>
        {' '}{f.name} · {(f.size/1048576).toFixed(1)} MB</label></p>)}
      {suggestion&&<button className="btn secondary small" disabled={blocked} type="button"
        onClick={()=>{setCourse(suggestion.course.id);setWeek(suggestion.week);}}>
        Use suggestion · {suggestion.course.code}{suggestion.week?' · Week '+suggestion.week:''}</button>}
      {chosen.length>0&&<div className="import-surface">
      <SectionTitle title="Offline storage" icon={HardDrive}/>
      <label><input type="checkbox" checked={mode==='copy'} disabled={blocked}
        onChange={e=>setMode(e.target.checked?'copy':'link')}/> Make available offline</label>
      <small>{mode==='copy'?'Keep '+(chosen.reduce((n,f)=>n+f.size,0)/1048576).toFixed(1)+' MB updated on this device.':'Internet required to open cloud links.'}</small></div>}
    </> : <p>Google Drive is unavailable in this build. You can still add local PDFs or watch a synced folder.</p> : <>
      <div className="import-surface">
      <SectionTitle title="Watch a folder" icon={FolderPlus}/>
      <div className="desktop-file-selection">
        <button type="button" className="btn primary" disabled={blocked}
          onClick={() => void sources.refresh('watch')}><FolderPlus size={16}/> Watch folder</button>
        {folder && <>
          <select aria-label="Watched folder" value={folder.id} disabled={blocked} onChange={event => choose(event.target.value)}>
            {sources.folders.map(f => <option key={f.id} value={f.id}>{f.name} ({f.files.length})</option>)}
          </select>
          <button type="button" className="btn small secondary" disabled={blocked} onClick={() => void sources.refresh()}><RefreshCw size={15}/> Refresh</button>
          <button type="button" className="btn small secondary" disabled={blocked}
            onClick={() => { choose(''); void sources.refresh('forget', folder.id); }}>Stop watching</button>
        </>}
      </div>
      <p className="muted">Checks subfolders while Auleno is visible. Only selected files are added. Stopping keeps your PDFs.</p></div>
      {sources.scanning && <p role="status">Checking folders…</p>}
      {folder?.warning && <p role="status">{folder.warning}</p>}
      {folder && (folder.files.length ? <>
        <div className="desktop-file-selection">
          <button type="button" disabled={blocked} className="btn small secondary"
            onClick={() => setChecked(selected.length ? [] : folder.files.slice(0, 30).map(file => file.id))}>
            {selected.length ? 'Clear selection' : folder.files.length > 30 ? 'Select first 30' : 'Select all'}
          </button>
          <span role="status">{selected.length} of 30 selected</span>
          <ul aria-label="New PDFs">{folder.files.map(file => <li key={file.id}>
            <input type="checkbox" id={file.id} checked={checked.includes(file.id)}
              disabled={blocked || (selected.length >= 30 && !checked.includes(file.id))}
              onChange={event => setChecked(event.target.checked ? [...selected, file.id] : selected.filter(id => id !== file.id))}/>
            <label style={{overflowWrap:'anywhere'}} htmlFor={file.id}>{file.name}</label>
          </li>)}</ul>
        </div>
        <p><label>Storage <select value={mode} disabled={blocked} onChange={e => setMode(e.target.value as DesktopPdfMode)}>
          <option value="link">Link to original</option><option value="copy">Import a copy</option>
        </select></label></p>
      </> : !folder.warning && <p role="status">No new PDFs in this folder.</p>)}
    </>}
    {!drive && sources.error && <p role="alert">{sources.error} <button type="button" className="btn small secondary"
      disabled={blocked} onClick={() => void sources.refresh()}>Retry</button></p>}
    {pending && <ImportControls/>}
    {(drive ? sources.drive && chosen.length>0 : selected.length > 0) && <>
      <fieldset className="desktop-destination form-grid" aria-label="PDF destination" disabled={blocked}>
        <ResourceAssignmentFields courses={courses} allowPersonal courseId={courseId} week={week} kind={kind}
          onCourse={id => { setCourse(id); setWeek(0); }} onWeek={setWeek} onKind={setKind}/>
      </fieldset>
      <div className="desktop-upload-footer">
        <button className="btn primary" type="submit" disabled={blocked||(drive&&!chosen.length)}>
          {pending ? <LoaderCircle className="spin" size={16}/> : drive && <Cloud size={16}/>}
          {pending ? (drive ? 'Waiting for Google or downloading…' : 'Adding…') : drive ? 'Link '+chosen.length+(chosen.length===1?' PDF':' PDFs') : `Add ${selected.length} ${selected.length === 1 ? 'PDF' : 'PDFs'}`}
        </button>
      </div>
    </>}
    {error && <p className="exam-attempt-error" role="alert">{error}</p>}
  </form>;
}
