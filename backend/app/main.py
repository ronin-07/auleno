"""Study Hub API: private coursework resources, unified tasks, and durable focus sessions."""
from __future__ import annotations

import os
import hashlib
import json
import re
import time
import asyncio
import logging
from threading import Lock
from datetime import date
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field, ValidationError

from .workspace_models import Semester
from .models import ExamAttempt, GenerateActivities, GenerationResult, ItemUpdateResult, Course, FocusSession, FinishFocus, Item, ItemPatch, PauseFocus, PdfPageMark, ResumeFocus, ReadingPosition, Resource, StartFocus, Week
from .security import User, current_user, firebase_app
from .deployment import validate_deployment_environment
from .storage import (ActiveSessionExists, DocumentAlreadyExists, DocumentMissing,
                      SessionStateConflict, get_store, DB_DIAGNOSTICS)

validate_deployment_environment()

if os.getenv('STUDY_HUB_AUTH_MODE', 'local') == 'firebase' or os.getenv('STORAGE_BACKEND') == 'firestore':
    firebase_app()

app_store = get_store()
app = FastAPI(title='Study Hub API', version='0.5.0')

@app.middleware('http')
async def api_server_timing(request: Request, call_next):
    started = time.perf_counter()
    # Disabled unless explicitly enabled in a non-Vercel development environment.
    enabled = os.getenv('STUDYHUB_DB_DIAGNOSTICS') == '1' and not os.getenv('VERCEL')
    counters = {'lock': Lock()} if enabled else None
    token = DB_DIAGNOSTICS.set(counters)
    try:
        response = await call_next(request)
    finally:
        DB_DIAGNOSTICS.reset(token)
        if counters is not None:
            route = request.scope.get('route')
            logging.getLogger('studyhub.database').warning(
                'DB %s %s duration_ms=%.1f estimates=%s', request.method,
                getattr(route, 'path', 'unmatched'), (time.perf_counter()-started)*1000,
                {k: v for k, v in counters.items() if k != 'lock'})
    if request.url.path.startswith('/api/'):
        response.headers['Server-Timing'] = f'api;dur={(time.perf_counter()-started)*1000:.1f}'
        response.headers['Cache-Control'] = 'private, no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
    return response
if os.getenv('STUDY_HUB_AUTH_MODE', 'local') == 'local':
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=['127.0.0.1', 'localhost', 'testserver'])
app.add_middleware(CORSMiddleware,
                   allow_origins=[v.strip() for v in os.getenv('CORS_ORIGINS', 'http://localhost:3000,http://127.0.0.1:3000').split(',') if v.strip()],
                   allow_credentials=False, allow_methods=['GET', 'POST', 'PATCH', 'DELETE'],
                   allow_headers=['Authorization', 'Content-Type', 'If-None-Match'],
                   expose_headers=['ETag'])

from .drive import router as drive_router  # noqa: E402
app.include_router(drive_router)
from .workspace import router as workspace_router, ensure_course_active, validate_item_reference, normalized_code  # noqa: E402
app.include_router(workspace_router)


def all_docs(uid: str, kind: str) -> list[dict]:
    return app_store.list(uid, kind)



def validate_context(uid: str, course_id: str | None, week_number: int | None):
    course = ensure_course_active(uid, course_id) if course_id else None
    if week_number is not None and not course_id:
        raise HTTPException(422, 'Week requires course')
    if course_id and week_number is not None:
        if week_number > course['week_count']:
            raise HTTPException(422, 'Week exceeds course length')


@app.get('/health')
async def health():
    return {'status': 'ok', 'storage': os.getenv('STORAGE_BACKEND', 'sqlite'), 'auth': os.getenv('STUDY_HUB_AUTH_MODE', 'local')}


@app.get('/api/snapshot')
async def snapshot(user: User = Depends(current_user), compact: bool = False,
                   week_start: int | None = Query(default=None, ge=0)):
    # Old clients retain the complete-session response. New clients opt into a
    # compact view with persistent totals and only relevant session history.
    kinds = ('courses', 'weeks', 'items', 'resources', 'semesters') if compact else (
        'courses', 'weeks', 'items', 'resources', 'sessions', 'semesters')
    if compact:
        now = int(time.time())
        if week_start is None or week_start < now - 8 * 86400 or week_start > now + 86400:
            raise HTTPException(422, 'week_start must be the start of the current local week')
    if os.getenv('STORAGE_BACKEND') == 'firestore':
        tasks = [asyncio.to_thread(all_docs, user.uid, kind) for kind in kinds]
        if compact:
            tasks.append(asyncio.to_thread(app_store.focus_overview, user.uid, week_start))
        rows = await asyncio.gather(*tasks)
    else:
        rows = await asyncio.to_thread(app_store.snapshot_rows, user.uid, kinds, week_start if compact else None)
    result = dict(zip(kinds, rows))
    result['resources'] = [{key: value for key, value in entry.items() if key != 'pdf_marks'} for entry in result['resources']]
    if compact:
        result.update(rows[-1])
    return result


@app.get('/api/items', response_model=list[Item])
def list_items(user: User = Depends(current_user)):
    return all_docs(user.uid, 'items')


@app.post('/api/courses', response_model=Course, status_code=201)
def add_course(value: Course, user: User = Depends(current_user)):
    if not value.semester_id:
        raise HTTPException(422, 'A registered semester_id is required')
    value.code = value.code.strip()
    if not value.code:
        raise HTTPException(422, 'Course code cannot be blank')

    def operation(tx):
        semester = tx.get('semesters', value.semester_id)
        if not semester:
            raise HTTPException(422, 'Semester does not exist')
        value.semester = semester['name']
        if any(c.get('semester_id') == value.semester_id
               and normalized_code(c.get('code', '')) == normalized_code(value.code)
               for c in tx.list_equal('courses', 'semester_id', value.semester_id)):
            raise HTTPException(409, 'Course code already exists in this semester')
        tx.create('courses', value.model_dump(mode='json'))
        return value

    try:
        return app_store.workspace_atomic(user.uid, operation)
    except DocumentAlreadyExists:
        raise HTTPException(409, 'Course ID already exists') from None


@app.post('/api/weeks', response_model=Week, status_code=201)
def add_week(value: Week, user: User = Depends(current_user)):
    def operation(tx):
        course = tx.get('courses', value.course_id)
        if not course:
            raise HTTPException(404, 'courses not found')
        if course.get('archived', False):
            raise HTTPException(409, 'Course is archived; restore it before making changes')
        if value.number > course['week_count']:
            raise HTTPException(422, 'Week exceeds course length')
        if any(w.get('course_id') == value.course_id and w['number'] == value.number
               for w in tx.list_equal('weeks', 'course_id', value.course_id)):
            raise HTTPException(409, 'This course week already exists')
        tx.create('weeks', value.model_dump(mode='json'))
        return value

    try:
        return app_store.workspace_atomic(user.uid, operation)
    except DocumentAlreadyExists:
        raise HTTPException(409, 'Week ID already exists') from None


def activity_name(title: str) -> str:
    return ' '.join(title.split()).lower()


def weekly_activity_matches(tx, course_id, week_number, title, exclude_id=None):
    if course_id is None or week_number is None:
        return False
    name = activity_name(title)
    return any(row['id'] != exclude_id and row.get('course_id') == course_id
               and row.get('week_number') == week_number and activity_name(row['title']) == name
               for row in tx.list_equal('items', 'course_id', course_id))


@app.post('/api/courses/{course_id}/generate-activities', response_model=GenerationResult)
def generate_activities(course_id: str, value: GenerateActivities, user: User = Depends(current_user)):
    names = [activity_name(activity.title) for activity in value.activities]
    if any(not name for name in names) or len(set(names)) != len(names):
        raise HTTPException(422, 'Activity names must be nonblank and unique')
    weeks = sorted(set(value.weeks))
    if len(weeks) != len(value.weeks) or weeks[0] < 1:
        raise HTTPException(422, 'Select distinct valid teaching weeks')

    def operation(tx):
        course = tx.get('courses', course_id)
        if not course:
            raise HTTPException(404, 'Course not found')
        if course.get('archived', False):
            raise HTTPException(409, 'Course is archived; restore it before making changes')
        if weeks[-1] > course['week_count']:
            raise HTTPException(422, 'Week exceeds course length')
        existing = {}
        for row in tx.list_equal('items', 'course_id', course_id):
            if row.get('course_id') == course_id and row.get('week_number') in weeks:
                existing.setdefault((row['week_number'], activity_name(row['title'])), []).append(row)
        created = skipped = 0
        rows = []
        for week in weeks:
            for activity, name in zip(value.activities, names):
                matches = existing.get((week, name))
                if matches:
                    skipped += 1
                    rows.extend(matches)
                    continue
                item = Item(title=activity.title.strip(), kind=activity.kind, course_id=course_id, week_number=week)
                doc = item.model_dump(mode='json')
                tx.create_generated('items', doc)
                rows.append(doc)
                created += 1
        return {'created': created, 'skipped': skipped, 'items': rows}

    return app_store.workspace_atomic(user.uid, operation)


@app.post('/api/items', response_model=Item, status_code=201)
def add_item(value: Item, user: User = Depends(current_user)):
    if value.planned_date and value.due_date and value.planned_date > value.due_date:
        raise HTTPException(422, 'Planned work date cannot be after the deadline')

    def operation(tx):
        if value.week_number is not None and not value.course_id:
            raise HTTPException(422, 'Week requires course')
        if value.course_id:
            course = tx.get('courses', value.course_id)
            if not course:
                raise HTTPException(404, 'courses not found')
            if course.get('archived', False):
                raise HTTPException(409, 'Course is archived; restore it before making changes')
            if value.week_number is not None and value.week_number > course['week_count']:
                raise HTTPException(422, 'Week exceeds course length')
        if value.resource_id:
            resource = tx.get('resources', value.resource_id)
            if not resource:
                raise HTTPException(404, 'resources not found')
            if not value.course_id or resource['course_id'] != value.course_id:
                raise HTTPException(422, 'Referenced resource belongs to another course')
            if resource.get('week_number') is not None and resource['week_number'] != value.week_number:
                raise HTTPException(422, 'Referenced weekly resource belongs to another week')
        if weekly_activity_matches(tx, value.course_id, value.week_number, value.title):
            raise HTTPException(409, 'An activity with this name already exists in this teaching week')
        saved = value.model_copy(update={'completed_at': int(time.time()) if value.done else None})
        tx.create('items', saved.model_dump(mode='json'))
        return saved

    try:
        return app_store.workspace_atomic(user.uid, operation)
    except DocumentAlreadyExists:
        raise HTTPException(409, 'Item ID already exists') from None


@app.patch('/api/items/{identifier}', response_model=Item)
def patch_item(identifier: str, updates: ItemPatch, user: User = Depends(current_user)):
    return _patch_item(identifier, updates, user)


@app.patch('/api/items/{identifier}/with-successor', response_model=ItemUpdateResult)
def patch_item_with_successor(identifier: str, updates: ItemPatch, user: User = Depends(current_user)):
    return _patch_item(identifier, updates, user, with_successor=True)


def _patch_item(identifier: str, updates: ItemPatch, user: User, with_successor=False):
    fields = updates.model_dump(exclude_unset=True, mode='json')

    def update(original: dict, tx=None) -> tuple[dict, dict | None]:
        if original.get('course_id'):
            if tx is None:
                ensure_course_active(user.uid, original['course_id'])
            else:
                course = tx.get('courses', original['course_id'])
                if not course or course.get('archived', False):
                    raise HTTPException(409, 'Course is unavailable or archived')
        merged = {**original, **fields}
        if not merged.get('done'):
            merged['completed_at'] = None
        elif not original.get('done'):
            merged['completed_at'] = int(time.time())
        # Preserve the original timestamp on retries and metadata edits, including unknown legacy dates.
        # Enforce on date changes but keep legacy records completable/editable.
        if ('planned_date' in fields or 'due_date' in fields) and merged.get('planned_date') and merged.get('due_date') and merged['planned_date'] > merged['due_date']:
            raise HTTPException(422, 'Planned work date cannot be after the deadline')
        if tx is None:
            validate_item_reference(user.uid, merged.get('course_id'), merged.get('week_number'), merged.get('resource_id'))
        elif merged.get('resource_id'):
            resource = tx.get('resources', merged['resource_id'])
            if not resource:
                raise HTTPException(404, 'resources not found')
            if resource['course_id'] != merged.get('course_id'):
                raise HTTPException(422, 'Referenced resource belongs to another course')
            if resource.get('week_number') is not None and resource['week_number'] != merged.get('week_number'):
                raise HTTPException(422, 'Referenced weekly resource belongs to another week')
        try:
            value = Item.model_validate(merged)
        except ValidationError as exc:
            raise HTTPException(422, str(exc)) from None
        successor = None
        if not original.get('done', False) and value.done and value.repeat != 'none':
            from .recurrence import next_occurrence
            successor = next_occurrence(value).model_dump(mode='json')
        return value.model_dump(mode='json'), successor

    def successor_id(updated):
        if fields.get('done') is True and updated.get('done') and updated.get('repeat', 'none') != 'none':
            from .recurrence import next_occurrence
            return next_occurrence(Item.model_validate(updated)).id
        return None

    try:
        if 'title' in fields or 'resource_id' in fields:
            # New links and removal use the same workspace guard and transaction.
            def rename(tx):
                original = tx.get('items', identifier)
                if original is None:
                    raise DocumentMissing
                updated, successor = update(original, tx)
                if activity_name(updated['title']) != activity_name(original['title']) and weekly_activity_matches(
                        tx, updated.get('course_id'), updated.get('week_number'), updated['title'], identifier):
                    raise HTTPException(409, 'An activity with this name already exists in this teaching week')
                if successor is not None and tx.get('items', successor['id']) is None:
                    tx.create('items', successor)
                tx.put('items', updated)
                if with_successor:
                    next_id = successor['id'] if successor else successor_id(updated)
                    return updated, tx.get('items', next_id) if next_id else None
                return updated
            result = app_store.workspace_atomic(user.uid, rename)
        else:
            result = app_store.update_item_atomic(user.uid, identifier, update, successor_lookup=successor_id if with_successor else None)
    except DocumentMissing:
        raise HTTPException(404, 'Item not found') from None
    if with_successor:
        item, successor = result
        return ItemUpdateResult(item=Item.model_validate(item), successor=Item.model_validate(successor) if successor else None)
    return Item.model_validate(result)

@app.delete('/api/items/{identifier}', status_code=204)
def delete_item(identifier: str, user: User = Depends(current_user)):
    def operation(tx):
        item = tx.get('items', identifier)
        if not item:
            raise HTTPException(404, 'Item not found')
        if item.get('course_id'):
            course = tx.get('courses', item['course_id'])
            if not course:
                raise HTTPException(404, 'courses not found')
            if course.get('archived', False):
                raise HTTPException(409, 'Course is archived; restore it before making changes')
        if any(r.get('item_id') == identifier for r in tx.list_equal('resources', 'item_id', identifier)):
            raise HTTPException(409, 'Detach linked PDF resources before deleting this study item')
        tx.delete('items', identifier)

    app_store.workspace_atomic(user.uid, operation)


def create_resource_in_workspace(tx, value: Resource, *, skip_identical=False):
    from .workspace import validate_exam_pair
    course = tx.get('courses', value.course_id)
    if not course:
        raise HTTPException(404, 'courses not found')
    if course.get('archived', False):
        raise HTTPException(409, 'Course is archived; restore it before making changes')
    if value.week_number is not None and value.week_number > course['week_count']:
        raise HTTPException(422, 'Week exceeds course length')
    if value.item_id:
        item = tx.get('items', value.item_id)
        if not item:
            raise HTTPException(404, 'Linked study item not found')
        if item.get('course_id') != value.course_id or item.get('week_number') != value.week_number:
            raise HTTPException(422, 'Linked study item belongs to a different course/week')
    if value.source == 'drive':
        for existing in tx.list_equal('resources', 'course_id', value.course_id):
            if (existing.get('source') == 'drive' and existing.get('drive_file_id') == value.drive_file_id
                    and (existing.get('week_number') == value.week_number or existing.get('week_number') is None or value.week_number is None)):
                if skip_identical and all(existing.get(field) == getattr(value, field) for field in ('week_number', 'kind', 'item_id', 'exam_paper_id')):
                    return Resource.model_validate(existing), False
                raise HTTPException(409, 'This PDF is already linked in this course; edit the existing link instead')
    document = value.model_dump(mode='json')
    validate_exam_pair(tx, document)
    tx.create('resources', document)
    return value, True


@app.post('/api/resources', response_model=Resource, status_code=201)
def add_resource(value: Resource, user: User = Depends(current_user)):
    if value.source == 'local':
        raise HTTPException(422, 'Use the desktop file picker to add a local PDF')
    try:
        return app_store.workspace_atomic(user.uid, lambda tx: create_resource_in_workspace(tx, value)[0])
    except DocumentAlreadyExists:
        raise HTTPException(409, 'Resource ID already exists') from None


class BulkResources(BaseModel):
    resources: list[Resource] = Field(min_length=1, max_length=30)


@app.post('/api/resources/bulk')
def bulk_resources(value: BulkResources, user: User = Depends(current_user)):
    if len({r.id for r in value.resources}) != len(value.resources):
        raise HTTPException(422, 'Duplicate resource IDs in this batch')
    if any(r.source != 'drive' or r.exam_attempts for r in value.resources):
        raise HTTPException(422, 'Only new Drive document links are accepted in bulk')
    def operation(tx):
        resolved = {}
        created = 0
        for resource in sorted(value.resources, key=lambda r: r.kind == 'exam_solution'):
            if resource.exam_paper_id in resolved:
                resource = resource.model_copy(update={'exam_paper_id': resolved[resource.exam_paper_id].id})
            result, added = create_resource_in_workspace(tx, resource, skip_identical=True)
            resolved[resource.id] = result
            created += int(added)
        return {'created': created, 'skipped': len(value.resources)-created, 'items': list({r.id:r for r in resolved.values()}.values())}
    try:
        return app_store.workspace_atomic(user.uid, operation)
    except DocumentAlreadyExists:
        raise HTTPException(409, 'Resource ID already exists') from None


class ResourceDetach(BaseModel):
    item_id: str


@app.post('/api/resources/{identifier}/detach')
def detach_resource(identifier: str, value: ResourceDetach, user: User = Depends(current_user)):
    def operation(tx):
        resource = tx.get('resources', identifier)
        item = tx.get('items', value.item_id)
        if not resource or not item:
            raise HTTPException(404, 'Resource or activity not found')
        course = tx.get('courses', resource['course_id'])
        if not course or course.get('archived', False):
            raise HTTPException(409, 'Course is unavailable or archived')
        if item.get('course_id') != resource['course_id']:
            raise HTTPException(422, 'Activity belongs to another course')
        updated = []
        if resource.get('item_id') == value.item_id:
            resource['item_id'] = None
            tx.put('resources', resource)
        if item.get('resource_id') == identifier:
            item['resource_id'] = None
            tx.put('items', item)
            updated.append(Item.model_validate(item))
        return {'resource': Resource.model_validate(resource), 'items': updated}
    return app_store.workspace_atomic(user.uid, operation)


def exam_paper_display_name(paper: dict[str, Any]) -> str:
    if paper.get('exam_display_name'):
        return paper['exam_display_name']

    # Match the filename-derived labels in web/lib/exam-prep.ts.
    title = paper['title']
    season = r'(?P<season>fall|autumn|spring|summer|winter)'
    year = r'(?P<year>19\d{2}|20\d{2}|2100)'
    flags = re.IGNORECASE | re.ASCII
    match = re.search(season + r'[ _.-]*' + year + r'(?!\d)', title, flags)
    if not match:
        match = re.search(year + r'[ _.-]*' + season, title, flags)
    if match:
        season_name = match['season'].capitalize()
        return f"{'Autumn' if season_name == 'Fall' else season_name} {match['year']}"
    return re.sub(r'\.pdf$', '', title, flags=flags)


@app.post('/api/resources/{identifier}/practice-task', response_model=Item)
def paper_practice_task(identifier: str, user: User = Depends(current_user)):
    def operation(tx):
        paper = tx.get('resources', identifier)
        if not paper or paper.get('kind') != 'exam_paper' or paper.get('week_number') is not None:
            raise HTTPException(404, 'Shared exam paper not found')
        course = tx.get('courses', paper['course_id'])
        if not course or course.get('archived', False):
            raise HTTPException(409, 'Course is unavailable or archived')
        if tx.get('focus_guard', 'active'):
            raise HTTPException(409, 'A focus session is already active; resume or finish it first')
        existing = next((i for i in tx.list_equal('items', 'resource_id', identifier) if i.get('resource_id') == identifier
                         and i.get('course_id') == paper['course_id'] and i.get('week_number') is None
                         and i.get('kind') == 'revision'), None)
        if existing:
            return Item.model_validate(existing)
        value = Item(title=('Practise ' + exam_paper_display_name(paper))[:240], kind='revision', course_id=paper['course_id'],
                     resource_id=identifier, is_task=True)
        tx.create('items', value.model_dump(mode='json'))
        return value
    return app_store.workspace_atomic(user.uid, operation)


@app.post('/api/resources/{identifier}/exam-attempts', response_model=Resource)
def record_exam_attempt(identifier: str, value: ExamAttempt, user: User = Depends(current_user)):
    def operation(tx):
        entry = tx.get('resources', identifier)
        if not entry or entry.get('kind') != 'exam_paper':
            raise HTTPException(404, 'Exam paper not found')
        course = tx.get('courses', entry['course_id'])
        if not course or course.get('archived', False):
            raise HTTPException(409, 'Course is unavailable or archived')
        attempts = entry.get('exam_attempts', [])
        payload = value.model_dump(mode='json')
        previous = next((a for a in attempts if a['id'] == value.id), None)
        if previous:
            if previous != payload:
                raise HTTPException(409, 'Attempt ID already used')
            return Resource.model_validate(entry)
        if len(attempts) >= 100:
            raise HTTPException(409, 'Maximum 100 attempts per paper')
        entry['exam_attempts'] = [*attempts, payload]
        result = Resource.model_validate(entry)
        tx.put('resources', result.storage_document(entry))
        return result
    return app_store.workspace_atomic(user.uid, operation)


@app.delete('/api/resources/{identifier}/exam-attempts/{attempt_id}', response_model=Resource)
def delete_exam_attempt(identifier: str, attempt_id: str, user: User = Depends(current_user)):
    def operation(tx):
        entry = tx.get('resources', identifier)
        if not entry or entry.get('kind') != 'exam_paper':
            raise HTTPException(404, 'Exam paper not found')
        course = tx.get('courses', entry['course_id'])
        if not course or course.get('archived', False):
            raise HTTPException(409, 'Course is unavailable or archived')
        entry['exam_attempts'] = [a for a in entry.get('exam_attempts', []) if a['id'] != attempt_id]
        result = Resource.model_validate(entry)
        tx.put('resources', result.storage_document(entry))
        return result
    return app_store.workspace_atomic(user.uid, operation)


@app.patch('/api/resources/{identifier}/reading-position', response_model=Resource)
def update_reading_position(identifier: str, value: ReadingPosition, user: User = Depends(current_user)):
    def operation(tx):
        entry = tx.get('resources', identifier)
        if not entry:
            raise HTTPException(404, 'Resource not found')
        # Bookmarks remain editable for archived courses. Merge with the latest
        # persisted resource so a concurrent title/edit is not overwritten.
        entry['last_page'] = value.page
        tx.put('resources', entry)
        return Resource.model_validate(entry)

    return app_store.workspace_atomic(user.uid, operation)


@app.get('/api/resources/{identifier}/pdf-marks', response_model=list[PdfPageMark])
def get_pdf_marks(identifier: str, user: User = Depends(current_user)):
    entry = app_store.get(user.uid, 'resources', identifier)
    if not entry or not (entry.get('source') == 'local' or entry.get('source') == 'drive' and entry.get('drive_file_id')):
        raise HTTPException(404, 'Linked PDF not found')
    return entry.get('pdf_marks', [])


@app.patch('/api/resources/{identifier}/pdf-mark', response_model=PdfPageMark)
def update_pdf_mark(identifier: str, value: PdfPageMark, user: User = Depends(current_user)):
    def operation(tx):
        entry = tx.get('resources', identifier)
        if not entry or not (entry.get('source') == 'local' or entry.get('source') == 'drive' and entry.get('drive_file_id')):
            raise HTTPException(404, 'Linked PDF not found')
        previous = next((mark for mark in entry.get('pdf_marks', []) if mark['page'] == value.page), {})
        updated = PdfPageMark.model_validate({**previous, **value.model_dump(exclude_unset=True)})
        marks = [mark for mark in entry.get('pdf_marks', []) if mark['page'] != value.page]
        if updated.bookmarked or updated.note.strip():
            if len(marks) >= 80:
                raise HTTPException(409, 'This PDF has 80 marked pages. Remove a bookmark or note to add another.')
            marks.append(updated.model_dump())
        entry['pdf_marks'] = sorted(marks, key=lambda mark: mark['page'])
        tx.put('resources', entry)
        return updated

    return app_store.workspace_atomic(user.uid, operation)


@app.delete('/api/resources/{identifier}', status_code=204)
def delete_resource(identifier: str, user: User = Depends(current_user)):
    def operation(tx):
        entry = tx.get('resources', identifier)
        if not entry:
            raise HTTPException(404, 'Resource not found')
        course = tx.get('courses', entry['course_id'])
        if not course:
            raise HTTPException(404, 'courses not found')
        if course.get('archived', False):
            raise HTTPException(409, 'Course is archived; restore it before making changes')
        if entry.get('exam_attempts'):
            raise HTTPException(409, 'Remove recorded exam attempts before unlinking this paper')
        if entry.get('item_id') or entry.get('exam_paper_id') or tx.list_equal('resources', 'exam_paper_id', identifier) or any(i.get('resource_id') == identifier for i in tx.list_equal('items', 'resource_id', identifier)):
            raise HTTPException(409, 'Unlink this resource from study items before removing it')
        tx.delete('resources', identifier)

    app_store.workspace_atomic(user.uid, operation)


class ResourceRemovalConfirmation(BaseModel):
    preview_token: str = Field(pattern=r'^[0-9a-f]{64}$')


class ResourceRemovalResult(BaseModel):
    resource_id: str
    items: list[Item]


def resource_removal_plan(tx, identifier: str):
    entry = tx.get('resources', identifier)
    if not entry:
        raise HTTPException(404, 'Resource not found')
    course = tx.get('courses', entry['course_id'])
    if not course or course.get('archived', False):
        raise HTTPException(409, 'Course is unavailable or archived; restore it before making changes')
    linked = sorted(tx.list_equal('items', 'resource_id', identifier), key=lambda item: item['id'])
    attached = tx.get('items', entry['item_id']) if entry.get('item_id') else None
    affected = {item['id']: item for item in linked}
    if attached:
        affected[attached['id']] = attached
    paired_solutions = tx.list_equal('resources', 'exam_paper_id', identifier)
    paired_paper = tx.get('resources', entry['exam_paper_id']) if entry.get('exam_paper_id') else None
    blockers = []
    if paired_solutions:
        blockers.append('Unpair the solutions from this question paper before removing it.')
    if entry.get('exam_paper_id') and (not paired_paper or paired_paper.get('course_id') != entry['course_id'] or paired_paper.get('kind') != 'exam_paper'):
        blockers.append('This solution has an invalid paper reference. Unpair it before removal.')
    if entry.get('exam_attempts'):
        blockers.append('This paper contains recorded exam attempts. Remove those explicitly before removing the paper.')
    if any(item.get('course_id') != entry['course_id'] for item in affected.values()):
        blockers.append('This resource has an unexpected cross-course reference. Resolve it before removal.')
    if len(linked) + 1 > 450:
        blockers.append('Too many linked activities for one safe removal.')
    payload = json.dumps({'resource': entry, 'items': sorted(affected.values(), key=lambda i: i['id']),
                          'paired_solutions': sorted(paired_solutions, key=lambda r:r['id']), 'paired_paper': paired_paper},
                         sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    if len(payload) > 4 * 1024 * 1024:
        blockers.append('Linked records are too large for one safe removal.')
    preview = {'resource_id': identifier, 'title': entry['title'], 'source': entry['source'],
               'course_code': course['code'], 'affected_count': len(affected),
               'paired_paper_title': paired_paper.get('title') if paired_paper else None,
               'activities': [{'id': i['id'], 'title': i['title'], 'week_number': i.get('week_number')}
                              for i in list(affected.values())[:450]],
               'blockers': blockers, 'preview_token': hashlib.sha256(payload).hexdigest()}
    return preview, linked


@app.get('/api/resources/{identifier}/removal-preview')
def preview_resource_removal(identifier: str, user: User = Depends(current_user)):
    return app_store.workspace_atomic(user.uid, lambda tx: resource_removal_plan(tx, identifier)[0])


@app.post('/api/resources/{identifier}/remove', response_model=ResourceRemovalResult)
def remove_resource_with_links(identifier: str, value: ResourceRemovalConfirmation, user: User = Depends(current_user)):
    def operation(tx):
        preview, linked = resource_removal_plan(tx, identifier)
        if preview['blockers']:
            raise HTTPException(409, preview['blockers'][0])
        if value.preview_token != preview['preview_token']:
            raise HTTPException(409, 'Resource or linked activities changed; review the removal again')
        updated = []
        for item in linked:
            # Preserve the latest stored record; only clear its resource association.
            item['resource_id'] = None
            validated = Item.model_validate(item)
            tx.put('items', item)
            updated.append(validated)
        tx.delete('resources', identifier)
        return ResourceRemovalResult(resource_id=identifier, items=updated)
    return app_store.workspace_atomic(user.uid, operation)


def now_s():
    return int(time.time())


def focus_seconds(session: dict, now: int):
    paused = session.get('accumulated_pause_seconds', 0)
    if session['status'] == 'paused' and session.get('pause_started_at'):
        paused += max(0, now - session['pause_started_at'])
    return max(0, now - session['started_at'] - paused)


@app.post('/api/sessions/start', response_model=FocusSession, status_code=201)
def start_session(value: StartFocus, user: User = Depends(current_user)):
    validate_context(user.uid, value.course_id, value.week_number)
    validated_course_id = value.course_id
    if value.item_id:
        item = app_store.get(user.uid, 'items', value.item_id)
        if not item:
            raise HTTPException(404, 'Linked task not found')
        if value.course_id and item.get('course_id') != value.course_id:
            raise HTTPException(422, 'Task does not belong to selected course')
        if value.week_number and item.get('week_number') != value.week_number:
            raise HTTPException(422, 'Task does not belong to selected week')
        if not value.course_id and item.get('course_id'):
            value.course_id = item['course_id']
        if value.week_number is None and item.get('week_number'):
            value.week_number = item['week_number']
    if value.course_id and value.course_id != validated_course_id:
        validate_context(user.uid, value.course_id, value.week_number)
    timestamp = now_s()
    # Accept up to five seconds of network latency, but never trust an arbitrary
    # client-supplied start time. Old callers that omit requested_at are unchanged.
    started_at = max(timestamp - 5, min(timestamp, value.requested_at)) if value.requested_at is not None else timestamp
    session = FocusSession(**value.model_dump(exclude={'requested_at'}), started_at=started_at)
    try:
        app_store.start_focus_atomic(user.uid, session.model_dump(mode='json'))
    except ActiveSessionExists:
        raise HTTPException(409, 'A focus session is already active; resume or finish it first') from None
    except SessionStateConflict:
        raise HTTPException(409, 'Course is no longer available for Focus; refresh and retry') from None
    return session


def update_focus_or_error(uid: str, identifier: str, mutate):
    try:
        return app_store.update_focus_atomic(uid, identifier, mutate)
    except DocumentMissing:
        raise HTTPException(404, 'Session not found') from None
    except SessionStateConflict:
        raise HTTPException(409, 'Session state is inconsistent; refresh and retry') from None


@app.post('/api/sessions/{identifier}/pause', response_model=FocusSession)
def pause_session(identifier: str, value: PauseFocus | None = None, user: User = Depends(current_user)):
    timestamp = now_s()

    def pause(entry: dict) -> dict:
        if entry['status'] != 'running':
            raise HTTPException(409, 'Only a running session can be paused')
        # The user's stopwatch stops on click, not when the server response arrives.
        # A caller can only shorten focus time; inflating it is not allowed.
        if value is not None and value.displayed_seconds is not None:
            actual = focus_seconds(entry, timestamp)
            corrected = min(value.displayed_seconds, actual)
            entry['accumulated_pause_seconds'] += actual - corrected
        entry['status'] = 'paused'
        entry['pause_started_at'] = timestamp
        return entry

    return update_focus_or_error(user.uid, identifier, pause)


@app.post('/api/sessions/{identifier}/resume', response_model=FocusSession)
def resume_session(identifier: str, value: ResumeFocus | None = None, user: User = Depends(current_user)):
    timestamp = now_s()

    def resume(entry: dict) -> dict:
        if entry['status'] != 'paused':
            raise HTTPException(409, 'Only a paused session can be resumed')
        # Count the pause only until the user clicked Resume, not until this
        # request reached Vercel. Clamp to a five-second trust window.
        requested = value.requested_at if value is not None else None
        resumed_at = max(timestamp - 5, min(timestamp, requested)) if requested is not None else timestamp
        resumed_at = max(entry['pause_started_at'], resumed_at)
        entry['accumulated_pause_seconds'] += max(0, resumed_at - entry['pause_started_at'])
        entry['pause_started_at'] = None
        entry['status'] = 'running'
        return entry

    return update_focus_or_error(user.uid, identifier, resume)


@app.post('/api/sessions/{identifier}/finish', response_model=FocusSession)
def finish_session(identifier: str, value: FinishFocus, user: User = Depends(current_user)):
    timestamp = now_s()

    def finish(entry: dict) -> dict:
        if entry['status'] == 'finished':
            raise HTTPException(409, 'Session already finished')
        calculated = focus_seconds(entry, timestamp)
        if value.confirmed_seconds is not None and value.confirmed_seconds > calculated:
            raise HTTPException(422, 'Confirmed focus time cannot exceed unpaused time')
        confirmed = calculated if value.confirmed_seconds is None else value.confirmed_seconds
        if confirmed == 0:
            raise HTTPException(422, 'A zero-duration session cannot be saved; discard it instead')
        entry['focus_seconds'] = confirmed
        entry['ended_at'] = timestamp
        entry['status'] = 'finished'
        entry['pause_started_at'] = None
        return entry

    return update_focus_or_error(user.uid, identifier, finish)


@app.delete('/api/sessions/{identifier}', status_code=204)
def delete_session(identifier: str, user: User = Depends(current_user)):
    session = app_store.get(user.uid, 'sessions', identifier)
    if not session:
        raise HTTPException(404, 'Session not found')
    if session.get('course_id'):
        ensure_course_active(user.uid, session['course_id'])
    try:
        app_store.delete_focus_atomic(user.uid, identifier)
    except DocumentMissing:
        raise HTTPException(404, 'Session not found') from None
    except SessionStateConflict:
        raise HTTPException(409, 'Session state is inconsistent; refresh and retry') from None
