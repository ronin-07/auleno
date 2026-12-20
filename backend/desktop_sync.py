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
        self.reset_browser()

    def reset_browser(self):
        self.pending.clear()
        self.folders = {}
        self.handles = {}
        self.next_page = None
        self.browse_allowed = False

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
        tokens = google.exchange(client, form)
        headers = {'Authorization': 'Bearer ' + tokens['access_token']}
        user = client.get(ABOUT, headers=headers, params={'fields': 'user(permissionId)'}).raise_for_status().json()
        account = user['user']['permissionId']
        if not account:
            raise HTTPException(403, 'Cannot verify Drive account.')
        if self.account and self.account != account:
            raise HTTPException(409, 'Disconnect the current Drive account before switching.')
        scopes = tokens.get('scope', '').split()
        if 'code' in form:
            if reconnect:
                owners = {self.account} if self.account else {row['drive_account'] for row in self.entries()}
                if owners and account not in owners:
                    raise HTTPException(409, 'Choose the Google account originally used for these PDFs.')
            if not tokens.get('refresh_token'):
                raise HTTPException(401, 'Reconnect and grant offline access.')
            credential(self.key, tokens['refresh_token'])
        self.browse_allowed = google.BROWSE_SCOPE in scopes
        self.account, self.headers = account, headers
        self.expiry = monotonic() + max(0, int(tokens.get('expires_in', 3600)) - 90)

    def browse(self, client, request, deadline):
        """One user-initiated page. Keep provider IDs and page tokens in the sidecar."""
        google.check(self.ws.cancel, deadline)
        if not self.browse_allowed:
            raise HTTPException(403, 'Reconnect to allow read-only Drive browsing.')
        parent = self.folders.get(request.folder) if request.folder else 'root'
        if not parent:
            raise HTTPException(409, 'Open My Drive again to refresh this folder.')
        folder_type = 'application/vnd.google-apps.folder'
        query = request.query.strip()
        where = f"'{parent}' in parents"
        if query:
            escaped = query.replace('\\', '\\\\').replace("'", "\\'")
            where = f"name contains '{escaped}'"
        params = dict(q=f"trashed = false and ({where}) and "
                        f"(mimeType = '{folder_type}' or mimeType = 'application/pdf')",
                      fields='nextPageToken,files(id,name,mimeType,size,sha256Checksum,trashed)',
                      spaces='drive', pageSize=50, orderBy='folder,name_natural')
        if request.cursor:
            if not self.next_page or self.next_page[:3] != (parent, query, request.cursor):
                raise HTTPException(409, 'Refresh Drive to continue.')
            params['pageToken'] = self.next_page[3]
        response = client.get(google.API.rstrip('/'), headers=self.headers, params=params)
        if response.status_code == 401:
            self.expiry = 0
            raise HTTPException(401, 'Drive session expired. Retry or reconnect.')
        if response.status_code == 429:
            raise HTTPException(429, 'Drive is busy. Try again later.')
        data = response.raise_for_status().json()
        google.check(self.ws.cancel, deadline)
        # Reopening My Drive starts a fresh page set, preserving checked PDFs only.
        if not request.folder and not request.cursor and not query:
            keep = set(request.files)
            self.folders.clear()
            self.pending = {key: pair for key, pair in self.pending.items() if key in keep}
            self.handles = {pair[0]: key for key, pair in self.pending.items()}
        rows = []
        for entry in data.get('files', []):
            fid = entry['id']
            if entry.get('trashed') or not re.fullmatch(r'[a-zA-Z0-9_-]{5,200}', fid):
                continue
            folder = entry['mimeType'] == folder_type
            if not folder and entry['mimeType'] != 'application/pdf':
                continue
            size = int(entry.get('size', 0))
            if fid not in self.handles:
                if len(self.handles) >= 5000:
                    raise HTTPException(409, 'Return to My Drive to browse more files.')
                self.handles[fid] = secrets.token_hex(16)
            key = self.handles[fid]
            if folder:
                self.folders[key] = fid
            elif 0 < size <= google.LIMIT:
                listed = {**entry, 'listed': True}
                if key in request.files and key in self.pending and self.pending[key][1] != listed:
                    raise HTTPException(409, 'A selected PDF changed. Deselect it and refresh Drive.')
                self.pending[key] = (fid, listed)
            else:
                self.pending.pop(key, None)
            rows.append(dict(id=key, name=entry['name'], folder=folder, size=size,
                             disabled=not folder and key not in self.pending))
        cursor = secrets.token_hex(16) if data.get('nextPageToken') else None
        self.next_page = (parent, query, cursor, data['nextPageToken']) if cursor else None
        return dict(entries=rows, cursor=cursor)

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
                google.check(ws.cancel, deadline)
                fid, meta = self.pending[key]
                if meta.get('listed'):
                    fresh = self.metadata(client, fid)
                    if any(fresh.get(k) != meta.get(k) for k in ('name', 'size', 'sha256Checksum')):
                        raise HTTPException(409, 'A selected PDF changed. Refresh Drive and review it again.')
                    meta = fresh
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
        self.handles.clear()
        self.folders.clear()
        self.next_page = None
        return dict(added=len(rows), skipped=len(keys)-len(rows))

    def handle(self, request):
        ws = self.ws
        try:
            with self.lock, httpx.Client(timeout=12, trust_env=False) as client:
                action = request.action
                if action == 'disconnect':
                    credential(self.key, '')
                    self.reset_browser()
                    self.account, self.headers, self.expiry = '', {}, 0
                    return dict(connected=False)
                if action in ('connect', 'reconnect'):
                    _, form = google.authorize(ws.cancel, monotonic()+270, pick=False)
                    ws.check_import()
                    self.session(client, form, reconnect=action == 'reconnect')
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
                    self.reset_browser()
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
                if action == 'browse':
                    return self.browse(client, request, deadline)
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
                return dict(connected=True, browsing=self.browse_allowed, count=len(records), failed=failed, linked=linked)
        except FAILURES:
            raise HTTPException(503, 'Drive unavailable. Check your connection and secure storage.') from None
