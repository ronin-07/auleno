"""Synthetic desktop imports. No Google account, provider calls or real workspace."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from threading import Event
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import httpx
import pytest

from app.storage import SQLiteStore
import desktop_drive as drive
from desktop_workspace import DesktopWorkspace, OWNER, FILE_RECORDS

PDF = b'%PDF-1.4\nsample'
HEADERS = {'x-study-hub-picker': 'test-picker'}


@pytest.fixture(autouse=True)
def desktop_client(monkeypatch):
    monkeypatch.setenv('AULENO_GOOGLE_DESKTOP_CLIENT_SECRET', 'synthetic-desktop-value')


def workspace(tmp_path, sample=False, beta=False):
    root = tmp_path / 'workspace'
    store = SQLiteStore(str(root / 'workspace.sqlite3'))
    ws = DesktopWorkspace(store, root, 'test-picker', lambda tx: None,
                          lambda tx, record: tx.create('resources', record.model_dump(mode='json')),
                          legacy_profile=False, sample=sample, beta=beta)
    ws.setup('blank')
    app = FastAPI()
    app.include_router(ws.router)
    return ws, TestClient(app, headers=HEADERS)


def source(client, action, **data):
    return client.post('/api/desktop/sources', json={'action': action, **data})


def test_sample_sources_are_separate(tmp_path):
    personal, owner = workspace(tmp_path / 'personal')
    sample, tester = workspace(tmp_path / 'sample', sample=True, beta=True)
    sample.personal_directory = personal.directory
    assert sample.drive.key != personal.drive.key
    assert source(tester, 'watch', path=str(personal.directory)).status_code == 422
    folder = tmp_path / 'lectures'
    folder.mkdir()
    original = folder / 'lesson.pdf'
    original.write_bytes(PDF)
    watch, = source(tester, 'watch', path=str(folder)).json()['folders']
    assert source(tester, 'add', folder=watch['id'], files=[watch['files'][0]['id']], mode='copy').json()['added'] == 1
    assert not source(owner, 'scan').json()['folders']
    assert not personal.store.list(OWNER, 'resources')
    assert original.read_bytes() == PDF
    assert len(sample.store.list(OWNER, 'resources')) == 1


def test_source_access_boundaries(tmp_path, monkeypatch):
    monkeypatch.delenv('AULENO_GOOGLE_DESKTOP_CLIENT_ID', raising=False)
    _, client = workspace(tmp_path)
    assert source(client, 'scan').json() == {'drive': False, 'folders': []}
    assert source(client, 'drive').status_code == 503
    client.headers.clear()
    assert source(client, 'scan').status_code == 403
    _, sample = workspace(tmp_path / 'sample', True)
    assert source(sample, 'watch', path=str(tmp_path)).status_code == 403
    assert source(sample, 'drive').status_code == 403


@pytest.mark.parametrize('mode', ['copy', 'link'])
def test_recursive_review_reopen_changed_file_and_forget(tmp_path, mode):
    ws, client = workspace(tmp_path)
    root = tmp_path / 'Goodnotes'
    course = root / 'IDLCV'
    course.mkdir(parents=True)
    (root / 'skip.txt').write_text('ignored')
    folder = source(client, 'watch', path=str(root)).json()['folders'][0]
    assert folder['files'] == []
    pdf = course / 'Week 1.PDF'
    pdf.write_bytes(PDF)
    assert len(source(client, 'watch', path=str(root)).json()['folders']) == 1
    ws, client = workspace(tmp_path)
    pending = source(client, 'scan').json()['folders'][0]
    assert pending['files'][0]['name'] == str(pdf.relative_to(root))
    assert ws.store.list(OWNER, 'resources') == []
    args = dict(folder=folder['id'], files=[pending['files'][0]['id']], mode=mode)
    pdf.write_bytes(PDF + b' updated')
    assert source(client, 'add', **args).status_code == 409
    args['files'] = [source(client, 'scan').json()['folders'][0]['files'][0]['id']]
    assert source(client, 'add', **args).json()['added'] == 1
    assert source(client, 'scan').json()['folders'][0]['files'] == []
    row, = ws.store.list(OWNER, 'resources')
    assert row['local_mode'] == mode
    pdf.write_bytes(PDF)
    result = client.get('/api/desktop/pdfs/' + row['id'])
    assert result.content == (PDF if mode == 'link' else PDF + b' updated')
    root.rename(tmp_path / 'moved')
    assert source(client, 'scan').json()['folders'][0]['warning']
    assert source(client, 'forget', folder=folder['id']).json()['folders'] == []
    assert ws.store.list(OWNER, 'resources') == [row]


def test_local_and_watch_share_validation(tmp_path):
    ws, client = workspace(tmp_path)
    root = tmp_path / 'input'
    root.mkdir()
    pdf = root / 'lecture.pdf'
    pdf.write_bytes(PDF)
    assert client.post('/api/desktop/pdfs', json={'mode': 'link', 'paths': [str(pdf)]}).json()['added'] == 1
    (root / 'broken.pdf').write_bytes(b'Not PDF')
    f, = source(client, 'watch', path=str(root)).json()['folders']
    assert len(f['files']) == 1
    assert source(client, 'add', folder=f['id'], files=[f['files'][0]['id']]).status_code == 415
    assert source(client, 'add', folder=f['id'], files=[str(pdf)]).status_code == 409
    assert len(ws.store.list(OWNER, 'resources')) == 1


@pytest.mark.parametrize('pick', [True, False])
def test_picker_loopback_checks_state_and_pkce(monkeypatch, pick):
    monkeypatch.setenv('AULENO_GOOGLE_DESKTOP_CLIENT_ID', 'example.apps.googleusercontent.com')
    with ThreadPoolExecutor(1) as pool:
        def callback(params):
            url = params['redirect_uri'][0]
            assert url.startswith('http://127.0.0.1:')
            with httpx.Client(trust_env=False) as client:
                bad = client.get(url, params={'state': 'wrong', 'code': 'fake'})
                good = client.get(url, params={'state': params['state'][0], 'code': 'local',
                                               **({'picked_file_ids': 'fileA,fileB,fileB'} if pick else {})})
                return bad.status_code, good.status_code

        def browser(url):
            assert 'synthetic-desktop-value' not in url and 'client_secret' not in url
            params = parse_qs(urlsplit(url).query)
            assert params['scope'] == [drive.SCOPE if pick else drive.BROWSE_SCOPE]
            assert params.get('trigger_onepick') == (['true'] if pick else None)
            assert params['code_challenge_method'] == ['S256']
            state['challenge'] = params['code_challenge'][0]
            state['responses'] = pool.submit(callback, params)
            return True

        state = {}
        monkeypatch.setattr(drive.webbrowser, 'open', browser)
        ids, form = drive.authorize(Event(), monotonic() + 8, pick=pick)
        assert ids == (['fileA', 'fileB'] if pick else [])
        assert state['responses'].result() == (403, 200)
        digest = sha256(form['code_verifier'].encode()).digest()
        assert drive.base64.urlsafe_b64encode(digest).decode().rstrip('=') == state['challenge']


def test_drive_copy_dedup_and_atomic_failure(tmp_path, monkeypatch):
    ws, client = workspace(tmp_path)
    ids = ['fileA']
    monkeypatch.setattr(drive, 'authorize', lambda *_: (ids, {'code': 'temporary'}))

    def provider(request):
        if request.url.host == 'oauth2.googleapis.com':
            assert parse_qs(request.content.decode())['client_secret'] == ['synthetic-desktop-value']
            return httpx.Response(200, json={'access_token': 'ephemeral'})
        assert request.url.host == 'www.googleapis.com'
        assert request.headers['authorization'] == 'Bearer ephemeral'
        if request.url.path.endswith('fileB'):
            return httpx.Response(403)
        if 'alt' in request.url.params:
            return httpx.Response(200, content=PDF)
        return httpx.Response(200, json={'name': 'My notes.pdf', 'size': str(len(PDF)),
                                         'mimeType': 'application/pdf'})

    real_client = httpx.Client
    monkeypatch.setattr(drive.httpx, 'Client', lambda **kw: real_client(transport=httpx.MockTransport(provider), **kw))
    ids.append('fileB')
    assert source(client, 'drive').status_code == 502
    assert not ws.store.list(OWNER, 'resources')
    ids.pop()
    assert source(client, 'drive').json()['added'] == 1
    assert source(client, 'drive').json()['skipped'] == 1
    row, = ws.store.list(OWNER, 'resources')
    assert row['title'] == 'My notes.pdf' and row['local_mode'] == 'copy'
    assert client.get('/api/desktop/pdfs/' + row['id']).content == PDF
    record, = ws.store.list(OWNER, FILE_RECORDS)
    assert record['path'] == '' and record['source_path'] == 'drive:' + sha256(PDF).hexdigest()


def test_cancel_before_token_exchange(monkeypatch):
    cancel = Event()
    cancel.set()
    monkeypatch.setattr(drive, 'authorize', lambda *_: (['fileA'], {}))
    with pytest.raises(HTTPException) as error:
        drive.import_drive(cancel, lambda _: pytest.fail('must not save'))
    assert error.value.status_code == 409


@pytest.mark.parametrize('empty', [False, True])
def test_incomplete_workspace_preserves_recoverable_file(tmp_path, empty):
    from desktop_storage import check_workspace, DATABASE
    root = tmp_path / 'pdfs'
    root.mkdir()
    pdf = root / ('a' * 32 + '.pdf')
    pdf.write_bytes(PDF)
    if empty:
        (tmp_path / DATABASE).touch()
    for _ in range(2):
        with pytest.raises(ValueError, match='Restore'):
            check_workspace(tmp_path, tmp_path / DATABASE, None)
        assert pdf.read_bytes() == PDF


def test_reclaim_respects_legacy_links_and_unknown_pdfs(tmp_path):
    ws, client = workspace(tmp_path)
    original = tmp_path / 'original.pdf'
    original.write_bytes(PDF)
    def add(mode, path):
        return client.post('/api/desktop/pdfs', json={'mode': mode, 'paths': [str(path)]})
    assert add('copy', original).status_code == 200
    copied, = ws.copies.glob('*.pdf')
    unknown = ws.copies / ('a' * 32 + '.pdf')
    unknown.write_bytes(PDF)
    assert add('link', copied).status_code == 422
    assert add('link', original).status_code == 200
    linked = next(key for key, mode in ws.local_resources().items() if mode == 'link')
    assert client.post(f'/api/desktop/pdfs/{linked}/relink', json={'path': str(copied)}).status_code == 422
    ws.store.put(OWNER, FILE_RECORDS, {'id': linked, 'path': str(copied), 'source_path': str(copied)})
    before = ws.local_resources()
    ws.store.delete(OWNER, 'resources', copied.stem)
    ws.reclaim_copies(before)
    assert client.get('/api/desktop/pdfs/' + linked).content == PDF
    assert unknown.read_bytes() == original.read_bytes() == PDF


def test_failed_relocation_keeps_source_and_can_retry(tmp_path, monkeypatch):
    import desktop_storage as storage
    ws, client = workspace(tmp_path)
    original = tmp_path / 'original.pdf'
    original.write_bytes(PDF)
    assert client.post('/api/desktop/pdfs', json={'mode': 'copy', 'paths': [str(original)]}).status_code == 200
    copy, = ws.copies.glob('*.pdf')
    parent = tmp_path / 'destination'
    parent.mkdir()
    with monkeypatch.context() as patch:
        patch.setattr(storage.shutil, 'copy2', lambda src, dst: dst.write_bytes(b'partial'))
        with pytest.raises(ValueError, match='verification'):
            storage.move_personal_workspace(ws.directory, parent)
    assert copy.read_bytes() == PDF and (ws.directory / storage.DATABASE).exists()
    storage.move_personal_workspace(ws.directory, parent)
    target = storage.load_workspaces(ws.directory).personal
    assert (target / 'pdfs' / copy.name).read_bytes() == PDF
    assert original.read_bytes() == PDF


def test_watches_reject_overlap_and_distinguish_same_names(tmp_path):
    ws, client = workspace(tmp_path)
    for letter in ('a', 'b'):
        root = tmp_path / letter / 'Inbox'
        root.mkdir(parents=True)
        (root / 'nested').mkdir()
        (root / 'nested' / 'test.pdf').write_bytes(PDF)
        assert source(client, 'watch', path=str(root)).status_code == 200
        for other in (root.parent, root / 'nested'):
            assert source(client, 'watch', path=str(other)).status_code == 409
    folders = source(client, 'scan').json()['folders']
    assert len({f['name'] for f in folders}) == 2
    ws.store.create(OWNER, 'desktop-watches', {'id': 'legacy', 'path': str(root / 'nested')})
    assert sum(len(f['files']) for f in source(client, 'scan').json()['folders']) == 2


def test_cancel_in_copy_rolls_back_and_retry_succeeds(tmp_path, monkeypatch):
    import desktop_workspace
    ws, client = workspace(tmp_path)
    pdf = tmp_path / 'original.pdf'
    pdf.write_bytes(PDF)
    batch = {'paths': [str(pdf)], 'mode': 'copy'}
    usage = desktop_workspace.shutil.disk_usage
    def interrupt(path):
        assert source(client, 'progress').json()['phase'] == 'Adding PDF 1 of 1'
        assert source(client, 'cancel').json()['cancelled']
        return usage(path)
    with monkeypatch.context() as patch:
        patch.setattr(desktop_workspace.shutil, 'disk_usage', interrupt)
        assert client.post('/api/desktop/pdfs', json=batch).status_code == 409
    assert not list(ws.copies.glob('*.pdf')) and not ws.local_resources()
    assert pdf.read_bytes() == PDF
    assert client.post('/api/desktop/pdfs', json=batch).json()['added'] == 1
    assert source(client, 'progress').json()['phase'] == 'idle'


def test_cancel_during_commit_reports_finishing(tmp_path):
    ws, client = workspace(tmp_path)
    with ws.importing():
        ws.import_phase = 'saving'
        assert source(client, 'cancel').json() == {'phase': 'saving', 'cancelled': False}
        assert source(client, 'drive').status_code == 409

@pytest.mark.parametrize('sample', [True, False])
@pytest.mark.parametrize('error,status', [('invalid_request', 503), ('invalid_client', 503),
                                          ('invalid_grant', 409), ('unknown', 502)])
def test_drive_exchange_error_is_safe(tmp_path, monkeypatch, sample, error, status):
    ws, client = workspace(tmp_path, sample=sample, beta=True)
    monkeypatch.setattr(drive, 'authorize', lambda *_: (['fileA'], {'code': 'fake'}))
    def provider(req):
        assert req.url.host == 'oauth2.googleapis.com'
        return httpx.Response(401 if error == 'invalid_client' else 400,
                              json={'error': error, 'error_description': 'private detail'})
    real = httpx.Client
    monkeypatch.setattr(drive.httpx, 'Client', lambda **kw: real(transport=httpx.MockTransport(provider), **kw))
    response = source(client, 'pick')
    assert response.status_code == status
    assert 'private detail' not in response.text and 'Reconnect' not in response.text
    assert not ws.drive.pending and not ws.drive.headers
    monkeypatch.delenv('AULENO_GOOGLE_DESKTOP_CLIENT_SECRET')
    assert source(client, 'pick').status_code == 503


@pytest.mark.parametrize('offline', [True, False])
@pytest.mark.parametrize('sample', [True, False])
def test_drive_links_refresh_and_recovery(tmp_path, monkeypatch, offline, sample):
    import desktop_sync as sync
    ws, client = workspace(tmp_path, sample=sample, beta=True)
    vault = {}
    def credentials(key, value=None):
        if value is not None:
            vault[key] = value
        return vault.get(key)
    monkeypatch.setattr(sync, 'credential', credentials)
    monkeypatch.setattr(drive, 'authorize', lambda *_: (['fileA'], {'code': 'fake'}))
    account = 'one'
    expired = False
    data = PDF
    broken = False
    def provider(req):
        if req.url.path.endswith('/token'):
            assert parse_qs(req.content.decode())['client_secret'] == ['synthetic-desktop-value']
            if expired and b'grant_type=refresh_token' in req.content:
                return httpx.Response(400, json={'error':'invalid_grant'})
            return httpx.Response(200, json={'access_token': 'test', 'refresh_token': 'temporary'})
        assert b'synthetic-desktop-value' not in req.content and 'synthetic-desktop-value' not in str(req.url)
        if req.url.path.endswith('/about'):
            return httpx.Response(200, json={'user': {'permissionId': account}})
        if req.url.params.get('alt'):
            return httpx.Response(200, content=data[:-1] if broken else data)
        return httpx.Response(200, json={'name':'Math.pdf','size':len(data),
            'mimeType':'application/pdf','sha256Checksum':sha256(data).hexdigest()})
    real = httpx.Client
    monkeypatch.setattr(sync.httpx, 'Client', lambda **kw: real(transport=httpx.MockTransport(provider), **kw))
    assert not source(client,'sync').json()['connected']
    pick = source(client,'pick').json()
    assert 'temporary' not in str(pick)
    assert source(client,'link',files=['invalid']).status_code == 409
    result = source(client,'link',files=[pick['files'][0]['id']],mode='copy' if offline else 'link')
    assert result.json().get('added') == 1, result.text
    identifier = ws.store.list(OWNER,'resources')[0]['id']
    url = '/api/desktop/pdfs/'+identifier
    assert client.get(url).content == PDF
    assert bool(list(ws.copies.glob('*.pdf'))) == offline
    data += b' updated'
    broken = True
    if offline:
        assert source(client,'sync').json()['failed'] == 1
        assert client.get(url).content == PDF
    broken = False
    ws.drive.expiry = 0
    assert source(client,'sync').json()['failed'] == 0
    assert client.get(url).content == data
    expired = True
    ws.drive.expiry = 0
    ws.drive.account = ''
    assert source(client,'sync').json()['reconnect']
    def reauthorize(*args, pick):
        assert not pick
        return [], {'code':'renewed'}
    monkeypatch.setattr(drive, 'authorize', reauthorize)
    account = 'wrong'
    assert source(client,'reconnect').status_code == 409
    account = 'one'
    assert source(client,'reconnect').json()['connected']
    assert source(client,'sync').json()['count'] == 1
    assert client.get(url).content == data
    for mode in ('copy','link','copy' if offline else 'link'):
        assert source(client,'availability',files=[identifier],mode=mode).status_code == 200
        assert bool(list(ws.copies.glob('*.pdf'))) == (mode=='copy')
    assert source(client,'disconnect').json()['connected'] is False
    assert client.get(url).status_code == (200 if offline else 503)

@pytest.mark.parametrize('sample', [True, False])
def test_desktop_drive_browser(tmp_path, monkeypatch, sample):
    import desktop_sync as sync
    ws, client = workspace(tmp_path, sample=sample, beta=True)
    vault = {}
    signins = []
    queries = []
    scope = drive.SCOPE
    name = 'Synthetic.pdf'
    account = 'original'

    def credential(key, value=None):
        if value is not None:
            vault[key] = value
        return vault.get(key)

    def signin(*args, pick):
        assert not pick
        signins.append(True)
        return [], {'code': 'fake'}

    def provider(req):
        if req.url.path.endswith('/token'):
            return httpx.Response(200, json=dict(access_token='private-token', refresh_token='secret-refresh', scope=scope))
        assert req.headers['authorization'] == 'Bearer private-token'
        assert req.method == 'GET'
        if req.url.path.endswith('/about'):
            return httpx.Response(200, json={'user': {'permissionId': account}})
        pdf = dict(id='privatePDF', name=name, mimeType='application/pdf', size=str(len(PDF)))
        if req.url.path.endswith('/files'):
            queries.append(req.url.params['q'])
            if req.url.params.get('pageToken'):
                assert req.url.params['pageToken'] == 'private-next'
                return httpx.Response(200, json={'files': [pdf]})
            return httpx.Response(200, json={'files': [
                dict(id='privateFolder', name='Week', mimeType='application/vnd.google-apps.folder'),
                dict(pdf, id='tooBig', size=str(drive.LIMIT+1)),
                dict(pdf, id='trashFile', trashed=True), dict(pdf, mimeType='text/plain')],
                'nextPageToken': 'private-next'})
        assert req.url.path.endswith('/privatePDF')
        return httpx.Response(200, json=pdf)

    real = httpx.Client
    monkeypatch.setattr(sync.httpx, 'Client', lambda **kw: real(transport=httpx.MockTransport(provider), **kw))
    monkeypatch.setattr(sync, 'credential', credential)
    monkeypatch.setattr(drive, 'authorize', signin)
    vault[ws.drive.key] = 'legacy'
    assert source(client, 'browse').status_code == 403
    scope = drive.BROWSE_SCOPE
    assert source(client, 'reconnect').is_success
    assert source(client, 'sync').json()['browsing']
    assert source(client, 'browse', folder='privateFolder').status_code == 409
    first = source(client, 'browse').json()
    assert 'private' not in str(first) and 'secret-refresh' not in str(first)
    folder, large = first['entries']
    assert folder['folder'] and large['disabled']
    assert "'root' in parents" in queries[-1]
    assert source(client, 'browse', folder=folder['id'], cursor=first['cursor']).status_code == 409
    second = source(client, 'browse', cursor=first['cursor']).json()
    key = second['entries'][0]['id']
    assert 'private' not in str(second)
    ws.drive.expiry = 0
    assert source(client, 'browse', folder=folder['id']).is_success
    assert "'privateFolder' in parents" in queries[-1]
    assert source(client, 'browse', query="O'Neil").is_success
    assert "name contains 'O\\'Neil'" in queries[-1]
    assert len(signins) == 1
    assert source(client, 'link', files=['privatePDF']).status_code == 409
    assert source(client, 'browse', files=[key]).is_success
    assert key in ws.drive.pending
    name = 'Changed.pdf'
    assert source(client, 'link', files=[key]).status_code == 409
    assert not ws.store.list(OWNER, 'resources')
    name = 'Synthetic.pdf'
    assert source(client, 'link', files=[key]).json()['added'] == 1
    assert source(client, 'link', files=[key]).status_code == 409
    assert source(client, 'disconnect').is_success
    assert not ws.drive.pending and not ws.drive.folders
    assert source(client, 'connect').is_success
    account = 'different'
    ws.drive.expiry = 0
    assert source(client, 'browse').status_code == 409
