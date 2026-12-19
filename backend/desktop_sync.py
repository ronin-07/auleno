"""Private desktop Drive state. Never return credentials or accept arbitrary file IDs."""
import hashlib
import io
import os
import re
import secrets
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import RLock, Event
from time import monotonic
import webbrowser

from fastapi import HTTPException
import httpx

from app.models import Resource, Course
import desktop_drive as google
from desktop_vault import credential
from desktop_workspace import OWNER, FILE_RECORDS, LIBRARY_ID, open_pdf

TOKEN = 'https://oauth2.googleapis.com/token'
ABOUT = 'https://www.googleapis.com/drive/v3/about'
FAILURES = (httpx.HTTPError, OSError, ValueError, KeyError, TypeError, webbrowser.Error)


class Drive:
    def __init__(self, workspace):
        self.ws = workspace
        self.lock = RLock()
        self.pending = {}
        self.headers = {}
        self.account = ''
        self.expiry = 0
        self.cursor = 0

    @property
    def key(self):
        scope = str(self.ws.directory.resolve()) + ':' + google.client_id()
        return 'Auleno/Drive/' + hashlib.sha256(scope.encode()).hexdigest()

    def session(self, client, form=None, *, reconnect=False):
        if form is None:
            if self.expiry > monotonic():
                return
            refresh = credential(self.key)
            if not refresh:
                raise HTTPException(401, 'Connect Google Drive to continue.')
            form = dict(client_id=google.client_id(), grant_type='refresh_token', refresh_token=refresh)
        response = client.post(TOKEN, data=form)
        if response.status_code in (400, 401):
            raise HTTPException(401, 'Reconnect Google Drive to continue.')
        tokens = response.raise_for_status().json()
        headers = {'Authorization': 'Bearer ' + tokens['access_token']}
        user = client.get(ABOUT, headers=headers, params={'fields': 'user(permissionId)'}).raise_for_status().json()
        account = user['user']['permissionId']
        if not account:
            raise HTTPException(403, 'Cannot verify Drive account.')
        if 'code' in form:
            if reconnect:
                owners = {self.account} if self.account else {row['drive_account'] for row in self.entries()}
                if owners and account not in owners:
                    raise HTTPException(409, 'Choose the Google account originally used for these PDFs.')
            if self.account and self.account != account:
                raise HTTPException(409, 'Disconnect the current Drive account before switching.')
            if not tokens.get('refresh_token'):
                raise HTTPException(401, 'Reconnect and grant offline access.')
            credential(self.key, tokens['refresh_token'])
        self.account, self.headers = account, headers
        self.expiry = monotonic() + max(0, int(tokens.get('expires_in', 3600)) - 90)

    def metadata(self, client, fid):
        if not re.fullmatch('[a-zA-Z0-9_-]{5,200}', fid):
            raise HTTPException(422, 'Invalid Drive link.')
        meta = client.get(google.API + fid, headers=self.headers, params={
            'fields': 'name,size,mimeType,trashed,sha256Checksum'}).raise_for_status().json()
        if (meta.get('trashed') or meta.get('mimeType') != 'application/pdf'
                or not 0 < int(meta['size']) <= google.LIMIT):
            raise HTTPException(415, 'Choose available PDFs up to 100 MiB.')
        return meta

    def fetch(self, client, fid, meta, deadline, cancel, dest=None):
        with TemporaryDirectory(dir=self.ws.copies if dest else None) as temp:
            path, _, size = google.download(client, fid, Path(temp), self.headers,
                                                      google.LIMIT, cancel, deadline)
            file, _ = open_pdf(path)
            with file:
                checksum = hashlib.file_digest(file, 'sha256').hexdigest()
                if meta.get('sha256Checksum') and checksum != meta['sha256Checksum']:
                    raise HTTPException(409, 'Drive PDF changed. Retry sync.')
                google.check(cancel, deadline)
                if not dest:
                    file.seek(0)
                    return io.BytesIO(file.read()), size
            os.replace(path, dest)
            return checksum

    def entries(self):
        return [r for r in self.ws.store.list(OWNER, FILE_RECORDS) if r.get('drive_account')]

    def update(self, client, record, deadline, cancel, opening=False):
        fid = record['drive_id']
        if record['drive_account'] != self.account:
            raise HTTPException(403, 'Reconnect the original Google account.')
        meta = self.metadata(client, fid)
        if not record['offline']:
            if opening:
                return self.fetch(client, fid, meta, deadline, cancel)
            return
        dest = self.path(record['id'])
        if not dest.exists() or not meta.get('sha256Checksum') or record.get('checksum') != meta['sha256Checksum']:
            checksum = self.fetch(client, fid, meta, deadline, cancel, dest)
            self.ws.store.put(OWNER, FILE_RECORDS, {**record, 'checksum': checksum})
        if opening:
            return open_pdf(dest)

    def path(self, identifier):
        if not re.fullmatch('[a-f0-9]{32}', identifier):
            raise HTTPException(422, 'Invalid PDF identifier.')
        self.ws.copies.mkdir(exist_ok=True, parents=True)
        return self.ws.copies / (identifier + '.pdf')

    def read(self, record):
        try:
            with self.lock, httpx.Client(timeout=10, trust_env=False) as client:
                self.session(client)
                return self.update(client, record, monotonic()+60, Event(), True)
        except (*FAILURES, HTTPException):
            if record['offline']:
                return open_pdf(self.path(record['id']))
            raise HTTPException(503, 'Drive unavailable. Check your connection or reconnect Drive.') from None

    def link(self, client, request, deadline):
        keys = list(dict.fromkeys(request.files))
        if not keys or any(k not in self.pending for k in keys):
            raise HTTPException(409, 'Choose your PDFs again.')
        ws = self.ws
        course = request.course_id or LIBRARY_ID
        existing = {r.get('drive_file_id') for r in ws.store.list(OWNER, 'resources')
                    if r['course_id'] == course and r.get('week_number') == request.week_number}
        rows = []
        written = []
        try:
            total = 0
            for key in keys:
                fid, meta = self.pending[key]
                if fid in existing:
                    continue
                resource = Resource(course_id=course, week_number=request.week_number, kind=request.kind,
                                    source='drive', drive_file_id=fid, title=meta['name'][:240])
                row = dict(id=resource.id, drive_account=self.account, drive_id=fid, path='',
                           source_path='google:'+fid, offline=request.mode == 'copy')
                if row['offline']:
                    total += int(meta['size'])
                    if total > google.BATCH_LIMIT:
                        raise HTTPException(413, 'Choose up to 250 MiB for offline storage.')
                    dest = self.path(resource.id)
                    row['checksum'] = self.fetch(client, fid, meta, deadline, ws.cancel, dest)
                    written.append(dest)
                rows.append((resource, row))

            def save(tx):
                if course == LIBRARY_ID and not tx.get('courses', course):
                    library = Course(id=course, code='LOCAL-PDFS', title='My PDFs', semester='On this device')
                    tx.create('courses', library.model_dump(mode='json'))
                for resource, row in rows:
                    ws.create_resource(tx, resource)
                    tx.create(FILE_RECORDS, row)

            ws.check_import()
            ws.store.workspace_atomic(OWNER, save)
        except Exception:
            for dest in written:
                ws.remove_copy(dest)
            raise
        self.pending.clear()
        return dict(added=len(rows), skipped=len(keys)-len(rows))

    def handle(self, request):
        ws = self.ws
        try:
            with self.lock, httpx.Client(timeout=12, trust_env=False) as client:
                action = request.action
                if action == 'disconnect':
                    credential(self.key, '')
                    self.pending.clear()
                    self.account, self.headers, self.expiry = '', {}, 0
                    return dict(connected=False)
                if action == 'reconnect':
                    _, form = google.authorize(ws.cancel, monotonic()+270, pick=False)
                    ws.check_import()
                    self.session(client, form, reconnect=True)
                    return dict(connected=True)
                if action == 'pick':
                    deadline = monotonic()+270
                    ids, form = google.authorize(ws.cancel, deadline)
                    self.session(client, form)
                    files = []
                    pending = {}
                    for fid in ids:
                        google.check(ws.cancel, deadline)
                        meta = self.metadata(client, fid)
                        key = secrets.token_hex(16)
                        pending[key] = (fid, meta)
                        files.append(dict(id=key, name=meta['name'], size=int(meta['size'])))
                    self.pending = pending
                    return dict(files=files, connected=True)
                records = self.entries()
                if action == 'sync' and not self.account and not credential(self.key):
                    return dict(connected=False, reconnect=bool(records))
                try:
                    self.session(client)
                except HTTPException as error:
                    if action == 'sync' and error.status_code == 401:
                        return dict(connected=False, reconnect=True)
                    raise
                deadline = monotonic()+90
                if action == 'link':
                    return self.link(client, request, deadline)
                if action == 'availability':
                    for row in records:
                        if row['id'] not in request.files or row['offline'] == (request.mode == 'copy'):
                            continue
                        google.check(ws.cancel, deadline)
                        if request.mode == 'copy':
                            self.update(client, {**row, 'offline': True, 'checksum': None}, deadline, ws.cancel)
                        else:
                            if self.account != row['drive_account']:
                                raise HTTPException(403, 'Reconnect the original account.')
                            self.metadata(client, row['drive_id'])
                            self.path(row['id']).unlink(missing_ok=True)
                            ws.store.put(OWNER, FILE_RECORDS, {**row, 'offline': False, 'checksum': None})
                    return dict(connected=True)
                failed = 0
                if records:
                    start = self.cursor % len(records)
                    records = records[start:] + records[:start]
                for index, row in enumerate(records):
                    if monotonic() >= deadline:
                        failed += len(records)-index
                        break
                    self.cursor += 1
                    try:
                        self.update(client, row, deadline, Event())
                    except httpx.HTTPStatusError as exc:
                        if exc.response.status_code == 401:
                            self.expiry = 0
                            return dict(connected=False, reconnect=True)
                        if exc.response.status_code == 429:
                            self.expiry = 0
                            failed += len(records)-index
                            break
                        failed += 1
                    except (HTTPException, *FAILURES):
                        failed += 1
                titles = {r['id']: r['title'] for r in ws.store.list(OWNER, 'resources')}
                linked = [dict(id=r['id'], name=titles[r['id']], offline=r['offline']) for r in records
                          if r['id'] in titles and r['drive_account'] == self.account]
                return dict(connected=True, count=len(records), failed=failed, linked=linked)
        except FAILURES:
            raise HTTPException(503, 'Drive unavailable. Check your connection and secure storage.') from None
