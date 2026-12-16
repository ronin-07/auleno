'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, FolderPlus, LoaderCircle, RefreshCw } from 'lucide-react';
import { desktopSource, type DesktopSourceState, type DesktopDestination, type DesktopPdfMode } from '@/lib/desktop';
import { ResourceAssignmentFields } from '@/components/resources-view';
import { isExamResource } from '@/lib/resource-links';
import type { Course, Resource } from '@/lib/types';

export function useDesktopSources(enabled: boolean) {
  const [state, setState] = useState<DesktopSourceState>({ folders: [], drive: false });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const refresh = useCallback(async (action: 'watch' | 'scan' | 'forget' = 'scan', folder?: string) => {
    if (!enabled) return;
    const generation = ++request.current;
    try {
      const result = await desktopSource<DesktopSourceState | null>(action, { folder });
      if (request.current === generation && result) {
        setState(result);
        setReady(true);
        setError('');
      }
    } catch (failure) {
      if (generation === request.current) setError(failure instanceof Error ? failure.message : 'Folder scan failed.');
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (active) timer = setTimeout(poll, 30000);
    }
    void poll();
    return () => { active = false; ++request.current; clearTimeout(timer); };
  }, [enabled, refresh]);
  return enabled ? { ...state, ready, error, refresh } : null;
}

type Sources = NonNullable<ReturnType<typeof useDesktopSources>>;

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
  const folder = sources.folders.find(f => f.id === folderId) ?? sources.folders[0];
  const selected = folder?.files.filter(file => checked.includes(file.id)).map(file => file.id) ?? [];
  const blocked = pending || busy;
  const choose = (id: string) => { setFolder(id); setChecked([]); setError(''); };
  const submit = async () => {
    if (blocked || (!drive && !selected.length)) return;
    setError(''); setPending(true); onUploading(true);
    try {
      const result = await desktopSource<{added: number; skipped: number}>(drive ? 'drive' : 'add', {
        folder: folder?.id, files: drive ? [] : selected, mode: drive ? 'copy' : mode,
        destination: { courseId: courseId || undefined, weekNumber: courseId && week && !isExamResource(kind) ? week : undefined, kind },
      });
      setChecked([]);
      await sources.refresh();
      await onImported(`${result.added} added · ${result.skipped} already in this destination`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not add PDFs.');
      if (!drive) await sources.refresh();
    } finally { setPending(false); onUploading(false); }
  };
  return <form id="desktop-upload-panel" onSubmit={event => { event.preventDefault(); void submit(); }}>
    {drive ? <p className="desktop-storage-detail muted">
      {!sources.ready ? 'Checking Google Drive availability…' : sources.drive ? 'Choose up to 30 PDFs in your browser. Auleno saves offline copies. Changes in Drive won’t sync.'
        : 'Google Drive is unavailable in this build. You can still add local PDFs or watch a synced folder.'}
    </p> : <>
      <div className="desktop-file-selection">
        <button type="button" className="btn small secondary" disabled={blocked}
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
      <p className="muted">Checks subfolders every 30 seconds while Auleno is open. Only selected files are added. Stopping keeps your PDFs.</p>
      {folder?.warning && <p role="status">{folder.warning}</p>}
      {folder && (folder.files.length ? <>
        <div className="desktop-file-selection">
          <button type="button" disabled={blocked} className="btn small secondary"
            onClick={() => setChecked(selected.length ? [] : folder.files.slice(0, 30).map(file => file.id))}>
            {selected.length ? 'Clear selection' : folder.files.length > 30 ? 'Select first 30' : 'Select all'}
          </button>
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
    {sources.error && <p role="alert">{sources.error}</p>}
    {(drive ? sources.drive : selected.length > 0) && <>
      <fieldset className="desktop-destination form-grid" aria-label="PDF destination" disabled={blocked}>
        <ResourceAssignmentFields courses={courses} allowPersonal courseId={courseId} week={week} kind={kind}
          onCourse={id => { setCourse(id); setWeek(0); }} onWeek={setWeek} onKind={setKind}/>
      </fieldset>
      <div className="desktop-upload-footer">
        {pending && drive && <button type="button" className="btn secondary"
          onClick={() => void desktopSource('cancel').catch(() => setError('Could not cancel.'))}>Cancel</button>}
        <button className="btn primary" type="submit" disabled={blocked}>
          {pending ? <LoaderCircle className="spin" size={16}/> : drive && <Cloud size={16}/>}
          {pending ? (drive ? 'Waiting for Google or downloading…' : 'Adding…') : drive ? 'Choose PDFs in Google Drive' : `Add ${selected.length} ${selected.length === 1 ? 'PDF' : 'PDFs'}`}
        </button>
      </div>
    </>}
    {error && <p className="exam-attempt-error" role="alert">{error}</p>}
  </form>;
}
