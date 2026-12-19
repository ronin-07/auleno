"""First-run setup and local PDF storage for the bundled desktop process."""
from __future__ import annotations

from contextlib import contextmanager
import hmac
import os
from pathlib import Path
import re
import shutil
import stat
from threading import Event, Lock, RLock
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from app.models import Course, Resource

OWNER = 'local-owner'
FILE_RECORDS = 'desktop-files'
SETTINGS = 'desktop-settings'
SETUP_ID = 'workspace'
LIBRARY_ID = 'desktop-library'
MAX_PDF_BYTES = 100 * 1024 * 1024
CHUNK_BYTES = 512 * 1024


class SetupChoice(BaseModel):
    mode: Literal['blank', 'sample']


class AddPdfs(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=30)
    mode: Literal['link', 'copy']
    course_id: str | None = None
    week_number: int | None = Field(default=None, ge=1, le=30)
    kind: Literal['slides', 'annotated', 'handwritten', 'textbook', 'exam_paper', 'exam_solution', 'other'] = 'other'
    exam_paper_id: str | None = Field(default=None, pattern=r'^[a-zA-Z0-9_-]{1,80}$')


class RelinkPdf(BaseModel):
    path: str


def open_pdf(path: Path):
    if path.suffix.lower() != '.pdf':
        raise HTTPException(415, 'Choose a PDF file.')
    try:
        if not path.is_file():
            raise FileNotFoundError(path)
        file = path.open('rb')
    except (OSError, ValueError):
        raise HTTPException(404, 'The PDF is unavailable. Check the drive or locate the file again.') from None
    try:
        info = os.fstat(file.fileno())
        if info.st_size > MAX_PDF_BYTES:
            raise HTTPException(413, 'The local reader supports PDFs up to 100 MiB.')
        if not stat.S_ISREG(info.st_mode) or b'%PDF-' not in file.read(1024):
            raise HTTPException(415, 'The selected file is not a readable PDF.')
        file.seek(0)
        return file, info.st_size
    except Exception:
        file.close()
        raise


def selected_pdf(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute():
        raise HTTPException(422, 'Choose an original PDF using the file picker.')
    try:
        return path.resolve(strict=True)
    except (OSError, ValueError):
        raise HTTPException(404, 'The selected PDF is unavailable.') from None


class DesktopWorkspace:
    def __init__(self, store, directory: Path, picker_token: str, seed_sample, create_resource,
                 *, legacy_profile: bool, beta: bool = False, sample: bool = False,
                 personal_directory: Path | None = None):
        self.store = store
        self.directory = directory
        self.copies = directory / 'pdfs'
        self.lock = RLock()
        self.import_lock = Lock()
        self.cancel = Event()
        self.import_phase = 'idle'
        self.picker_token = picker_token.encode('ascii')
        self.seed_sample = seed_sample
        self.create_resource = create_resource
        self.beta = beta
        self.sample = sample
        self.personal_directory = personal_directory
        if legacy_profile and not self.status()['initialized']:
            self.store.put(OWNER, SETTINGS, {'id': SETUP_ID, 'mode': 'sample'})
        from desktop_sources import DesktopSources
        from desktop_sync import Drive
        self.drive = Drive(self)
        self.router = APIRouter(prefix='/api/desktop')
        self.router.add_api_route('/sources', DesktopSources(self).handle, methods=['POST'])
        self.router.add_api_route('/setup', self.status, methods=['GET'])
        self.router.add_api_route('/setup', self.choose_setup, methods=['POST'])
        self.router.add_api_route('/pdfs', self.add, methods=['POST'])
        self.router.add_api_route('/pdfs/{identifier}', self.pdf, methods=['GET'])
        self.router.add_api_route('/pdfs/{identifier}/relink', self.relink, methods=['POST'])

    def status(self):
        profile = self.store.get(OWNER, SETTINGS, SETUP_ID)
        import desktop_drive
        return {'api_version': 2, 'drive_available': bool(desktop_drive.client_id()), 'initialized': profile is not None, 'data_directory': str(self.directory),
                'personal_directory': str(self.personal_directory or self.directory),
                'beta': self.beta, 'workspace': 'sample' if self.sample else 'personal'}

    def choose_setup(self, choice: SetupChoice):
        if self.personal_directory is not None and choice.mode == 'sample':
            raise HTTPException(422, 'Open the sample workspace from Auleno settings.')
        return self.setup(choice.mode)

    def setup(self, mode: str):
        def initialize(tx):
            if tx.get(SETTINGS, SETUP_ID) is None:
                if mode == 'sample':
                    self.seed_sample(tx)
                tx.put(SETTINGS, {'id': SETUP_ID, 'mode': mode})

        with self.lock:
            self.store.workspace_atomic(OWNER, initialize)
        return self.status()

    def require_picker(self, token: str):
        if not hmac.compare_digest(token.encode('latin-1'), self.picker_token):
            raise HTTPException(403, 'Choose files in the Auleno file picker.')

    def add(self, batch: AddPdfs, x_study_hub_picker: str = Header(default='')):
        self.require_picker(x_study_hub_picker)
        with self.importing():
            return self.add_selected(batch)

    @contextmanager
    def importing(self):
        with self.import_lock:
            if self.import_phase != 'idle':
                raise HTTPException(409, 'Another import is in progress.')
            self.cancel.clear()
            self.import_phase = 'preparing'
        try:
            yield
        finally:
            with self.import_lock:
                self.import_phase = 'idle'

    def import_status(self, cancel=False):
        with self.import_lock:
            if cancel and self.import_phase not in ('idle', 'saving'):
                self.cancel.set()
            return {'phase': self.import_phase, 'cancelled': self.cancel.is_set()}

    def check_import(self):
        if self.cancel.is_set():
            raise HTTPException(409, 'PDF import cancelled.')

    def add_selected(self, batch: AddPdfs, sources=None, *, watch_root=None):
        course_id = batch.course_id or LIBRARY_ID
        if course_id == LIBRARY_ID and batch.week_number is not None:
            raise HTTPException(422, 'Choose a course before assigning a week.')
        paths = list(dict.fromkeys(selected_pdf(value) for value in batch.paths))
        if watch_root and any(not path.is_relative_to(watch_root) for path in paths):
            raise HTTPException(409, 'The selected PDF moved outside the watched folder.')
        if batch.mode == 'link' and any(path.is_relative_to(self.copies.resolve()) for path in paths):
            raise HTTPException(422, 'Choose the original PDF outside managed storage or import a copy.')
        if batch.exam_paper_id and (batch.kind != 'exam_solution' or len(paths) != 1):
            raise HTTPException(422, 'Choose one solution PDF for this exam paper.')
        with self.lock:
            if not self.status()['initialized']:
                raise HTTPException(409, 'Set up your Auleno workspace first.')
            resource_ids = {entry['id'] for entry in self.store.list(OWNER, 'resources')
                            if entry['course_id'] == course_id and entry.get('week_number') == batch.week_number
                            and entry.get('local_mode') == batch.mode}
            originals = {entry['source_path'] for entry in self.store.list(OWNER, FILE_RECORDS)
                         if entry['id'] in resource_ids}
            additions = []
            written = []
            try:
                for index, path in enumerate(paths, 1):
                    self.check_import()
                    with self.import_lock:
                        self.import_phase = f'Adding PDF {index} of {len(paths)}'
                    original, title = sources[path] if sources else (os.path.normcase(str(path)), path.name)
                    if original in originals:
                        continue
                    resource = Resource(course_id=course_id, week_number=batch.week_number, title=title[:240],
                                        source='local', local_mode=batch.mode, kind=batch.kind, exam_paper_id=batch.exam_paper_id)
                    file, size = open_pdf(path)
                    with file:
                        if batch.mode == 'copy':
                            self.copies.mkdir(exist_ok=True)
                            if shutil.disk_usage(self.copies).free < size:
                                raise HTTPException(507, 'Not enough free space to copy the selected PDFs.')
                            destination = self.copies / f'{resource.id}.pdf'
                            with destination.open('xb') as output:
                                written.append(destination)
                                remaining = size
                                while remaining:
                                    self.check_import()
                                    chunk = file.read(min(CHUNK_BYTES, remaining))
                                    if not chunk:
                                        raise HTTPException(409, 'A PDF changed during import. Please retry.')
                                    output.write(chunk)
                                    remaining -= len(chunk)
                                if file.read(1):
                                    raise HTTPException(409, 'A PDF changed during import. Please retry.')
                    additions.append((resource, {'id': resource.id, 'path': '' if sources else str(path), 'source_path': original}))
                    originals.add(original)

                def save(tx):
                    if course_id == LIBRARY_ID and not tx.get('courses', course_id):
                        course = Course(id=LIBRARY_ID, code='LOCAL-PDFS', title='My PDFs', semester='On this device')
                        tx.create('courses', course.model_dump(mode='json'))
                    for resource, entry in additions:
                        self.create_resource(tx, resource)
                        tx.create(FILE_RECORDS, entry)

                with self.import_lock:
                    self.check_import()
                    self.import_phase = 'saving'
                if additions:
                    self.store.workspace_atomic(OWNER, save)
            except OSError:
                for destination in written:
                    self.remove_copy(destination)
                raise HTTPException(422, 'Could not copy the PDFs. Check the available storage and retry.') from None
            except Exception:
                for destination in written:
                    self.remove_copy(destination)
                raise
        return {'added': len(additions), 'skipped': len(batch.paths) - len(additions)}

    def relink(self, identifier: str, choice: RelinkPdf, x_study_hub_picker: str = Header(default='')):
        self.require_picker(x_study_hub_picker)
        path = selected_pdf(choice.path)
        if path.is_relative_to(self.copies.resolve()):
            raise HTTPException(422, 'Choose a PDF outside managed storage.')
        file, _ = open_pdf(path)
        file.close()

        def save(tx):
            resource = tx.get('resources', identifier)
            entry = tx.get(FILE_RECORDS, identifier)
            if not resource or resource.get('local_mode') != 'link' or not entry:
                raise HTTPException(404, 'The linked PDF was removed.')
            for other in tx.list_equal(FILE_RECORDS, 'source_path', os.path.normcase(str(path))):
                related = tx.get('resources', other['id'])
                if (other['id'] != identifier and related and related.get('local_mode') == 'link'
                        and related['course_id'] == resource['course_id']
                        and related.get('week_number') == resource.get('week_number')):
                    raise HTTPException(409, 'This PDF is already linked in this location.')
            tx.put(FILE_RECORDS, {**entry, 'path': str(path), 'source_path': os.path.normcase(str(path))})

        with self.lock:
            self.store.workspace_atomic(OWNER, save)
        return {'added': 1, 'skipped': 0}

    def pdf(self, identifier: str):
        resource = self.store.get(OWNER, 'resources', identifier)
        entry = self.store.get(OWNER, FILE_RECORDS, identifier)
        if resource and entry and entry.get('drive_id') and entry['drive_id'] == resource.get('drive_file_id'):
            file, size = self.drive.read(entry)
        elif resource and resource.get('source') == 'local' and entry:
            path = self.copies / f'{identifier}.pdf' if resource['local_mode'] == 'copy' else Path(entry['path'])
            file, size = open_pdf(path)
        else:
            raise HTTPException(404, 'This PDF was removed.')

        def content():
            try:
                remaining = size
                while remaining:
                    chunk = file.read(min(CHUNK_BYTES, remaining))
                    if not chunk:
                        break
                    yield chunk
                    remaining -= len(chunk)
            finally:
                file.close()

        return StreamingResponse(content(), media_type='application/pdf',
                                 headers={'Content-Length': str(size), 'Cache-Control': 'private, no-store',
                                          'X-Content-Type-Options': 'nosniff'},
                                 background=BackgroundTask(file.close))

    @staticmethod
    def remove_copy(path: Path):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            # The reader can still be closing the file on Windows. Preserve the file for recovery.
            pass

    def local_resources(self):
        return {r['id']: 'drive' if r.get('source') == 'drive' else r['local_mode'] for r in self.store.list(OWNER, 'resources')
                if r.get('source') == 'drive' or (r.get('source') == 'local' and r.get('local_mode') in ('copy', 'link'))}

    def reclaim_copies(self, before):
        # Only a successful explicit removal authorizes cleanup. Unknown files
        # may be the only recoverable copies after an interrupted restore.
        with self.lock:
            remaining = self.local_resources()
            records = {r['id']: r for r in self.store.list(OWNER, FILE_RECORDS)}
            linked = {Path(r['path']).resolve() for key, r in records.items()
                      if remaining.get(key) == 'link' and r.get('path')}
            for key in before.keys() - remaining.keys():
                if key not in records:
                    continue
                if (before[key] == 'copy' or records[key].get('offline')) and re.fullmatch('[0-9a-f]{32}', key):
                    path = self.copies / f'{key}.pdf'
                    if path.resolve() not in linked:
                        self.remove_copy(path)
                self.store.delete(OWNER, FILE_RECORDS, key)
