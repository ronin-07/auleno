'use client';

import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, Check, ChevronDown, Circle, ExternalLink, FileText, LayoutGrid, List, Search, Trash2 } from 'lucide-react';
import { Badge, Card, FormRow, SectionTitle } from '@/components/common';
import { IllustratedEmptyState } from '@/components/illustrated-empty-state';
import { WorkspaceActionsMenu } from '@/components/task-actions-menu';
import { isExamResource, resourcePdfId } from '@/lib/resource-links';
import type { Course, Resource } from '@/lib/types';

export function ResourcesView({ action, children, dropping }: { action?: ReactNode; children: ReactNode; dropping?: boolean }) {
  return <div className={`stack resources-view${dropping ? ' is-receiving-files' : ''}`}>
    <div className="page-heading resources-view-heading"><div><span className="eyebrow">Your digital library</span><h1>Resources</h1><p>Find and organize the PDFs you use for study.</p></div>{action}</div>
    {children}
  </div>;
}

export function ResourceLibrary({ courses, resources, personalId, selection, onFilter, onOpen, onRemove, onAdd, busy, adding }: {
  courses: Course[];
  resources: Resource[];
  personalId?: string;
  selection: string;
  onFilter: (value: string) => void;
  onOpen: (resource: Resource) => void;
  onRemove?: (resource: Resource) => void;
  onAdd?: () => void;
  busy?: boolean;
  adding?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'list'|'grid'>('list');
  const searchInput = useRef<HTMLInputElement>(null);
  const files = resources.filter(resource => resourcePdfId(resource) || /\.pdf(?:[?#]|$)/i.test(resource.url ?? ''))
    .sort((first, second) => first.title.localeCompare(second.title, undefined, { numeric: true }));
  const courseIds = new Set(files.map(file => file.course_id));
  const filterCourses = courses.filter(course => course.id !== personalId && courseIds.has(course.id));
  const filter = selection === personalId || filterCourses.some(course => course.id === selection) ? selection : '';
  const selectedCourse = filterCourses.find(course => course.id === filter);
  const query = search.trim().toLocaleLowerCase();
  const filteredFiles = filter ? files.filter(file => file.course_id === filter) : files;
  const shownFiles = filteredFiles.filter(file => file.title.toLocaleLowerCase().includes(query));
  const total = files.length;
  const clearFilters = () => {
    setSearch('');
    onFilter('');
    searchInput.current?.focus();
  };

  return <Card className={'resource-library-card'+(total===0?' is-empty-library':'')+(personalId?' auleno-feature':'')}>
    <div className="resource-library-list-heading">
      <SectionTitle title="Added PDFs" icon={FileText}
        aside={<Badge>{shownFiles.length === total ? total : `${shownFiles.length} of ${total}`} {total === 1 ? 'file' : 'files'}</Badge>}/>
    </div>
    {(total > 0 || personalId) && <div className="resource-library-tools">
      {total > 0 && <label className="resources-search resource-library-search"><Search size={16} aria-hidden="true"/>
        <input ref={searchInput} type="search" aria-label="Search added PDFs" placeholder="Search your library" value={search} onChange={event=>setSearch(event.target.value)}/>
      </label>}
      <div className="resource-library-filters" role="group" aria-label="Filter added PDFs">
        <button type="button" className={`btn small ${filter === '' ? 'primary' : 'secondary'}`}
          aria-pressed={filter === ''} onClick={() => onFilter('')}>All PDFs</button>
        {personalId && <button type="button" className={`btn small ${filter === personalId ? 'primary' : 'secondary'}`}
          aria-pressed={filter === personalId} onClick={() => onFilter(personalId)}>My PDFs</button>}
        {filterCourses.length > 0 && <WorkspaceActionsMenu title="Filter by course" busy={false}
          className="resource-course-filter"
          trigger={{
            label: selectedCourse ? `Filter by course, ${selectedCourse.code}` : 'Filter by course',
            className: `btn small resource-course-filter-button ${selectedCourse ? 'primary' : 'secondary'}`,
            content: <><span>{selectedCourse?.code ?? 'Course'}</span><ChevronDown size={14} aria-hidden="true"/></>,
          }}
          actions={filterCourses.map(course => ({
            label: `${course.code} · ${course.title}`,
            icon: course.id === filter ? Check : Circle,
            checked: course.id === filter,
            run: () => onFilter(course.id),
          }))}/>}
        {files.length>0&&<div className="segmented resource-view-toggle" role="group" aria-label="PDF library layout">
          <button type="button" className={view==='list'?'selected':''} aria-pressed={view==='list'} aria-label="List view" onClick={()=>setView('list')}><List size={16}/></button>
          <button type="button" className={view==='grid'?'selected':''} aria-pressed={view==='grid'} aria-label="Grid view" onClick={()=>setView('grid')}><LayoutGrid size={16}/></button>
        </div>}
      </div>
    </div>}
    {shownFiles.length === 0 && (total > 0 && (query || filter)
      ? <IllustratedEmptyState centered scene="empty-search" title={query ? 'No matching PDFs' : 'No PDFs in this location'}
          detail={query ? 'Try another filename or clear your filters.' : 'Show all PDFs to see your other files.'}
          actionLabel={query ? 'Clear filters' : 'Show all PDFs'} onAction={clearFilters}/>
      : <IllustratedEmptyState centered scene="empty-library" title="No PDFs added yet"
          detail={personalId ? 'Link a file in place or import a copy into your workspace.' : 'PDFs you link from Google Drive appear here.'}
          actionLabel={personalId ? 'Add PDFs' : 'Find PDFs to link'} onAction={adding ? undefined : onAdd} disabled={busy}/>)}
    {shownFiles.length>0&&<div className="resource-library-results" data-view={view}>{shownFiles.map(resource => {
      const course = courses.find(entry => entry.id === resource.course_id);
      const location = resource.course_id === personalId ? 'My PDFs' : [
        course?.code ?? 'Course',
        isExamResource(resource.kind) ? 'Exam prep' : resource.week_number ? `Week ${resource.week_number}` : 'Course library',
      ].join(' · ');
      const source = resource.local_mode === 'link' ? 'Linked' : resource.local_mode === 'copy' ? 'Imported' :
        resource.drive_file_id?.startsWith('prototype-') ? 'Sample PDF' : resource.source === 'drive' ? 'Google Drive' : 'Link';
      const OpenIcon = resourcePdfId(resource) ? BookOpen : ExternalLink;
      const actionLabel = resourcePdfId(resource) ? 'Preview' : 'Open link';
      return <div key={resource.id} className="resource-library-file">
        <span className="resource-icon"><FileText size={18} aria-hidden="true"/></span>
        <span className="resource-library-file-copy"><strong title={resource.title}>{resource.title}</strong><small>{location}</small></span>
        <div className="resource-library-file-actions">
          <small className="resource-library-file-source">{source}</small>
          <button type="button" className="btn secondary small resource-library-preview" aria-label={`${actionLabel} ${resource.title}`} onClick={() => onOpen(resource)}>
            <OpenIcon size={15} aria-hidden="true"/> {actionLabel}
          </button>
          {onRemove && resource.source === 'local' && !course?.archived && <button type="button" className="icon-btn danger-hover"
            disabled={busy} aria-label={`Remove ${resource.title}`} onClick={() => onRemove(resource)}>
            <Trash2 size={16} aria-hidden="true"/>
          </button>}
        </div>
      </div>;
    })}</div>}
  </Card>;
}

export const resourceKindLabels = {
  handwritten: 'Handwritten notes',
  annotated: 'Annotated notes',
  slides: 'Slides',
  textbook: 'Textbook',
  exam_paper: 'Exam paper',
  exam_solution: 'Exam solution',
  other: 'PDF document',
} satisfies Record<Resource['kind'], string>;

export function ResourceAssignmentFields({ courses, allowPersonal, courseId, week, kind, onCourse, onWeek, onKind }: {
  courses: Course[];
  allowPersonal?: boolean;
  courseId: string;
  week: number;
  kind: Resource['kind'];
  onCourse: (value: string) => void;
  onWeek: (value: number) => void;
  onKind: (value: Resource['kind']) => void;
}) {
  const course = courses.find(entry => entry.id === courseId && !entry.archived);
  return <>
    <FormRow label="Save to"><select value={course?.id ?? ''} onChange={event => onCourse(event.target.value)}>
      <option value="">{allowPersonal ? 'My PDFs' : 'Select course'}</option>
      {courses.filter(entry => !entry.archived).map(entry => <option key={entry.id} value={entry.id}>{entry.code} · {entry.title}</option>)}
    </select></FormRow>
    {course && <FormRow label="Location">{isExamResource(kind) ? <input value="Exam prep" readOnly/> :
      <select value={week} onChange={event => onWeek(Number(event.target.value))}>
        <option value={0}>Course library · All weeks</option>
        {Array.from({ length: course.week_count }, (_, index) => <option key={index + 1} value={index + 1}>Week {index + 1}</option>)}
      </select>}
    </FormRow>}
    <FormRow label="Document type"><select value={kind} onChange={event => onKind(event.target.value as Resource['kind'])}>
      {Object.entries(resourceKindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></FormRow>
  </>;
}
