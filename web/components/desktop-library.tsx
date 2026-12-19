'use client';

import { useEffect, useEffectEvent, useState, type ComponentProps } from 'react';
import { FileDown, FileText, HardDrive, Link2, LoaderCircle, Plus, X } from 'lucide-react';
import { ImportControls, SourceImport, type useDesktopSources } from '@/components/desktop-sources';
import { Card, SectionTitle } from '@/components/common';
import { ResourceRemovalDialog } from '@/components/resource-removal-dialog';
import { ResourceAssignmentFields, ResourceLibrary, ResourcesView } from '@/components/resources-view';
import { isExamResource } from '@/lib/resource-links';
import {
  addDesktopPdfs, desktopLibraryId, listenDesktopPdfDrops, selectDesktopPdfs, takeDesktopPdfDrop,
  type DesktopDestination, type DesktopPdfDrop, type DesktopPdfMode, type DesktopPdfSelection,
} from '@/lib/desktop';
import type { Course, Resource } from '@/lib/types';

const fileModes = [
  { id: 'link', title: 'Link to original', detail: 'Keep the PDFs in their current folder.', icon: Link2 },
  { id: 'copy', title: 'Import a copy', detail: 'Store a copy in Auleno.', icon: HardDrive },
] as const;

export function DesktopLibrary({ sources, courses, resources, destination, busy, canDrop, run, onUpdated, onOpen, onUploading }: {
  sources: ReturnType<typeof useDesktopSources>;
  courses: Course[]; resources: Resource[]; destination: DesktopDestination | null;
  busy: boolean; run: ComponentProps<typeof ResourceRemovalDialog>['run'];
  canDrop: boolean;
  onUpdated: () => Promise<boolean>; onOpen: (resource: Resource) => void; onUploading: (pending: boolean) => void;
}) {
  const [source, setSource] = useState<'local' | 'watch' | 'drive'>('local');
  const available = sources?.folders.reduce((count, folder) => count + folder.files.length, 0) ?? 0;
  const [open, setOpen] = useState(destination !== null);
  const [courseId, setCourse] = useState(destination?.courseId ?? '');
  const [week, setWeek] = useState(destination?.weekNumber ?? 0);
  const [kind, setKind] = useState<Resource['kind']>(destination?.kind ?? 'other');
  const [mode, setMode] = useState<DesktopPdfMode>('link');
  const [selection, setSelection] = useState<DesktopPdfSelection | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<number[]>([]);
  const [pending, setPending] = useState<'selecting' | 'adding' | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [removing, setRemoving] = useState<Resource | null>(null);
  const [dragging, setDragging] = useState(false);
  const libraryCourses = courses.filter(entry => entry.id !== desktopLibraryId);
  const activeCourses = libraryCourses.filter(entry => !entry.archived);
  const course = activeCourses.find(entry => entry.id === courseId);
  const examPaperId = kind === 'exam_solution' && course && course.id === destination?.courseId
    ? destination?.examPaperId : undefined;
  const blocked = busy || pending !== null;
  const isDropTarget = canDrop && !removing;
  const dropAvailable = isDropTarget && !blocked;
  const noun = selectedFiles.length === 1 ? 'PDF' : 'PDFs';

  const select = async (pick: () => Promise<DesktopPdfSelection | null>) => {
    setPending('selecting');
    setError('');
    setStatus('');
    try {
      const result = await pick();
      if (result) {
        setSelection(result);
        setSelectedFiles(result.names.map((_, index) => index));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not select PDFs.');
    } finally {
      setPending(null);
    }
  };

  const onDropEvent = useEffectEvent((event: DesktopPdfDrop) => {
    setDragging(event.type === 'enter' && dropAvailable);
    if (event.type === 'drop' && dropAvailable) {
      setSource('local');
      setOpen(true);
      void select(() => takeDesktopPdfDrop(event.target, event.id, Boolean(examPaperId)));
    }
  });

  useEffect(() => {
    if (!isDropTarget) return;
    const controller = new AbortController();
    void listenDesktopPdfDrops(event => onDropEvent(event), controller.signal)
      .catch(() => { if (!controller.signal.aborted) setError('Drag and drop is unavailable. Use Select files to add PDFs.'); });
    return () => controller.abort();
  }, [isDropTarget]);

  const add = async () => {
    if (!selection || !selectedFiles.length || blocked) return;
    setPending('adding');
    onUploading(true);
    setError('');
    setStatus('');
    try {
      const result = await addDesktopPdfs(selection.id, selectedFiles, mode, {
        courseId: course?.id, weekNumber: course && week && !isExamResource(kind) ? week : undefined, kind, examPaperId,
      });
      setSelectedFiles([]);
      setSelection(null);
      setOpen(false);
      void sources?.refresh();
      const refreshed = await onUpdated();
      const added = mode === 'link' ? 'linked' : 'imported';
      setStatus(`${result.added} PDF${result.added === 1 ? '' : 's'} ${added}${result.skipped ? ` · ${result.skipped} already added` : ''}`);
      if (!refreshed) setError('Refresh Resources to see the added PDFs.');
      if (filter && filter !== (course?.id ?? desktopLibraryId)) setFilter('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not add the selected PDFs.');
    } finally {
      setPending(null);
      onUploading(false);
    }
  };

  return <ResourcesView dropping={dragging && dropAvailable} action={
    <button type="button" className="btn primary desktop-add-pdfs" aria-expanded={open} aria-controls={open ? 'desktop-import' : undefined}
        disabled={blocked} onClick={() => setOpen(current => !current)}>
        <Plus size={20} aria-hidden="true"/> Add PDFs
    </button>
  }>
    {!open && <p className="resource-drop-hint"><FileDown size={16} aria-hidden="true"/> Drop PDFs here to add them</p>}
    {!open && available > 0 && !destination?.examPaperId && <button className="btn small secondary" type="button" disabled={blocked}
      onClick={() => { setOpen(true); setSource('watch'); }}>Review {available} new {available === 1 ? 'PDF' : 'PDFs'}</button>}
    {open && <Card className="resource-upload-panel desktop-import-card auleno-feature">
      <div id="desktop-import">
      <div className="import-heading"><SectionTitle title="Add PDFs" icon={FileText}/>
        <button type="button" className="btn secondary small" disabled={blocked} onClick={()=>setOpen(false)}>Close</button>
      </div>
      {sources && !destination?.examPaperId && <div className="desktop-file-selection import-tabs" role="group" aria-label="PDF source">
        {(['local','watch','drive'] as const).map(id => <button key={id} type="button" disabled={blocked}
          className={'btn small '+(source === id ? 'primary' : 'secondary')} aria-pressed={source === id}
          onClick={() => { setSource(id); if(id==='drive')void sources.sync(); setError(''); setStatus(''); }}>
          {{local:'This computer',watch:'Watched folders',drive:'Google Drive'}[id]}
        </button>)}
      </div>}
      {sources && !destination?.examPaperId && (['watch','drive'] as const).map(id =>
        <div key={id} hidden={source !== id}><SourceImport sources={sources} drive={id === 'drive'}
        courses={activeCourses} initial={destination} busy={blocked} onUploading={onUploading}
        onImported={async message => {
          setStatus(message); setOpen(false); setFilter('');
          if (!await onUpdated()) setError('Refresh Resources to see your PDFs.');
        }}/></div>)}
      {source === 'local' && <form id="desktop-upload-panel" onSubmit={event => { event.preventDefault(); void add(); }}>
        <div className="import-surface">
          <SectionTitle title="Drop PDFs here" icon={FileDown}/>
          <p className="muted">Choose files from this computer or drag them into Resources.</p>
          <div className="desktop-file-selection">
          <button type="button" className="btn primary" disabled={blocked}
            onClick={() => void select(() => selectDesktopPdfs(Boolean(examPaperId)))}>
            {pending === 'selecting' && <LoaderCircle size={15} className="spin" aria-hidden="true"/>}
            {examPaperId ? 'Select file' : 'Select files'}
          </button>
          {selection && selectedFiles.length > 0 ? <ul aria-label="Selected PDFs">
            {selectedFiles.map(index => <li key={index}>
              <FileText size={15} aria-hidden="true"/><span>{selection.names[index]}</span>
              <button type="button" className="icon-btn" aria-label={`Remove ${selection.names[index]} from selection`}
                disabled={blocked} onClick={() => setSelectedFiles(files => files.filter(file => file !== index))}>
                <X size={15} aria-hidden="true"/>
              </button>
            </li>)}
          </ul> : null}
        </div>
        </div>
        {selectedFiles.length>0&&<>
        <div className="import-surface">
        <SectionTitle title="PDF storage" icon={HardDrive}/>
        <fieldset className="desktop-storage-options" aria-label="How to store the PDFs" disabled={blocked}>
          {fileModes.map(({ id, title, icon: Icon }) =>
            <label key={id} className={`btn small desktop-storage-option ${mode === id ? 'primary' : 'secondary'}`}>
              <input type="radio" name="desktop-pdf-mode" checked={mode === id} onChange={() => setMode(id)}/>
              <Icon size={15} aria-hidden="true"/> {title}
            </label>)}
        </fieldset>
        <p className="desktop-storage-detail muted">{fileModes.find(option => option.id === mode)?.detail}</p>
        </div>
        <fieldset className="desktop-destination form-grid" aria-label="PDF destination" disabled={blocked || !selectedFiles.length}>
          <ResourceAssignmentFields courses={activeCourses} allowPersonal courseId={courseId} week={week} kind={kind}
            onCourse={id => { setCourse(id); setWeek(0); }} onWeek={setWeek} onKind={setKind}/>
        </fieldset>
        <div className="desktop-upload-footer">
          {pending === 'adding' && <ImportControls/>}
          <button type="submit" className="btn primary" disabled={blocked || !selectedFiles.length || (Boolean(examPaperId) && selectedFiles.length !== 1)}>
            {pending === 'adding' && <LoaderCircle size={15} className="spin" aria-hidden="true"/>}
            {selectedFiles.length ? `Add ${selectedFiles.length} ${noun}` : 'Add PDFs'}
          </button>
        </div>
        {examPaperId && selectedFiles.length > 1 && <p className="muted">Choose one solution PDF for this exam paper.</p>}
      </>}
      </form>}
      </div>
    </Card>}
    {status && <p className="desktop-library-feedback muted" role="status">{status}</p>}
    {error && <p className="desktop-library-feedback exam-attempt-error" role="alert">{error}</p>}
    <ResourceLibrary courses={libraryCourses} resources={resources} personalId={desktopLibraryId} selection={filter}
      onFilter={setFilter} onOpen={onOpen} onRemove={setRemoving} onAdd={()=>setOpen(true)} busy={blocked} adding={open}/>
    {removing && <ResourceRemovalDialog resource={removing} user={null} busy={busy} run={run} onClose={() => setRemoving(null)}/>}
  </ResourcesView>;
}
