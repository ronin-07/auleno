"""Run the desktop compatibility prototype with isolated test data."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import os
import socket
import subprocess
import sys
from contextlib import nullcontext
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic, sleep

import uvicorn
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

HOST = '127.0.0.1'
PORT = 8766
MAX_PDF_BYTES = 100 * 1024 * 1024
CLIENT_MARKER = 'prototype-5.5a'
# The Tauri HTTP plugin supplies the webview origin on native requests.
DESKTOP_ORIGINS = frozenset({'http://tauri.localhost', 'tauri://localhost'})


def validate_pdfs(paths: list[Path]) -> list[Path]:
    if not 1 <= len(paths) <= 4:
        raise ValueError('Pass one to four PDF files. Use two files to try split view.')
    files = [path.resolve(strict=True) for path in paths]
    if len(set(files)) != len(files):
        raise ValueError('Pass each PDF only once.')
    for path in files:
        try:
            with path.open('rb') as file:
                valid = path.suffix.lower() == '.pdf' and b'%PDF-' in file.read(1024)
        except OSError as error:
            raise ValueError(f'Cannot read {path.name}') from error
        if not valid:
            raise ValueError(f'{path.name} must be a PDF.')
    if sum(path.stat().st_size for path in files) > MAX_PDF_BYTES:
        raise ValueError('The test PDFs must total at most 100 MiB.')
    return files


def seed_workspace(tx, fixtures: dict[str, Path]) -> None:
    from app.models import Course, Item, Resource, Week
    from app.workspace_models import Semester

    semester = Semester(id='prototype-semester', name='Desktop test workspace')
    course = Course(id='prototype-course', code='DESK55', title='Desktop prototype PDFs',
                    semester=semester.name, semester_id=semester.id, week_count=1)
    week = Week(id='prototype-week', course_id=course.id, number=1, title='PDF reader checks')
    task = Item(id='prototype-check', title='Desktop smoke test', planned_date=date.today())
    documents = [('semesters', semester), ('courses', course), ('weeks', week), ('items', task)]
    for file_id, path in fixtures.items():
        resource = Resource(id=file_id, course_id=course.id, week_number=1,
                            title=path.name[:240], kind='slides', source='drive', drive_file_id=file_id)
        documents.append(('resources', resource))
    for collection, document in documents:
        if tx.get(collection, document.id) is None:
            tx.put(collection, document.model_dump(mode='json'))


def create_app(files: list[Path], scratch: Path, snapshot_read: Event | None = None,
               *, session_token: str | None = None, picker_token: str | None = None,
               sample_directory: Path | None = None, workspaces=None, beta: bool = False) -> FastAPI:
    if os.getenv('VERCEL'):
        raise RuntimeError('The desktop prototype requires a local test environment.')
    if 'app.main' in sys.modules:
        raise RuntimeError('Start the desktop prototype in a fresh process.')

    # Use an isolated database, even if the shell is configured for another workspace.
    fixtures = {f'prototype-{hashlib.sha256(os.fsencode(path)).hexdigest()}': path for path in files}
    fixture_key = hashlib.sha256('\0'.join(sorted(fixtures)).encode()).hexdigest()[:16]
    scratch.mkdir(parents=True, exist_ok=True)
    prototype_database = scratch / f'desktop-prototype-{fixture_key}.sqlite3'
    legacy_profile = picker_token is not None and prototype_database.is_file()
    database = prototype_database if picker_token is None or legacy_profile else scratch / 'workspace.sqlite3'
    if picker_token is not None:
        from desktop_storage import check_workspace
        check_workspace(scratch, database, workspaces)
    os.environ.update(STUDY_HUB_AUTH_MODE='local', STORAGE_BACKEND='sqlite',
                      SQLITE_PATH=str(database), CORS_ORIGINS='')
    from app.main import app as workspace, app_store, create_resource_in_workspace

    fixture_routes = {f'/api/drive/files/{file_id}/pdf' for file_id in fixtures}
    prototype = FastAPI(title='Study Hub Desktop Prototype', docs_url=None, redoc_url=None, openapi_url=None)
    prototype.add_middleware(TrustedHostMiddleware, allowed_hosts=[HOST])
    desktop = None
    if picker_token is None:
        app_store.workspace_atomic('local-owner', lambda tx: seed_workspace(tx, fixtures))
    else:
        from desktop_workspace import DesktopWorkspace

        if sample_directory is None:
            raise ValueError('The desktop installer is missing the sample directory.')

        def seed_sample_workspace(tx):
            for target in files:
                target.parent.mkdir(parents=True, exist_ok=True)
                if not target.exists():
                    pending = target.with_suffix('.tmp')
                    pending.write_bytes((sample_directory / target.name).read_bytes())
                    pending.replace(target)
            seed_workspace(tx, fixtures)

        sample = workspaces is not None and beta and workspaces.active == 'sample'
        desktop = DesktopWorkspace(app_store, scratch, picker_token, seed_sample_workspace,
                                   create_resource_in_workspace, legacy_profile=legacy_profile,
                                   beta=beta, sample=sample,
                                   personal_directory=workspaces.personal if workspaces else None)
        if snapshot_read is not None:
            desktop.setup('sample')
        elif workspaces is not None and (sample or not beta or workspaces.configured):
            desktop.setup('sample' if sample else 'blank')
        prototype.include_router(desktop.router)

    @prototype.middleware('http')
    async def gate_local_client(request: Request, call_next):
        path = request.url.path
        if path.startswith('/api/'):
            # Keep the fixture API scoped to the desktop origins and prototype client.
            if (request.headers.get('x-study-hub-desktop') != CLIENT_MARKER
                    or request.headers.get('origin') not in DESKTOP_ORIGINS):
                if snapshot_read is not None and path == '/api/snapshot':
                    print('The local API rejected the snapshot request: invalid desktop origin or client marker.',
                          file=sys.stderr)
                return JSONResponse({'detail': 'Open this workspace from the desktop prototype.'}, status_code=403)
            if session_token is not None and not hmac.compare_digest(
                    request.headers.get('x-study-hub-session', '').encode('latin-1'), session_token.encode('ascii')):
                return JSONResponse({'detail': 'The desktop workspace session is invalid.'}, status_code=403)
            if path.startswith('/api/drive/') and path != '/api/drive/status' and path not in fixture_routes:
                return JSONResponse({'detail': 'This prototype serves only its selected PDF fixtures.'}, status_code=404)
        elif path != '/health':
            return JSONResponse({'detail': 'Not found'}, status_code=404)
        removal = desktop and (
            request.method == 'DELETE' and path.startswith('/api/resources/') and path.count('/') == 3
            or request.method == 'POST' and (path.startswith('/api/resources/') and path.endswith('/remove')
                                             or path.startswith('/api/courses/') and path.endswith('/permanent-delete'))
        )
        before = await run_in_threadpool(desktop.local_resources) if removal else None
        response = await call_next(request)
        if before and response.status_code < 300:
            await run_in_threadpool(desktop.reclaim_copies, before)
        if snapshot_read is not None and path == '/api/snapshot':
            if response.status_code == 200:
                snapshot_read.set()
            else:
                print(f'The local API returned HTTP {response.status_code} for the snapshot.', file=sys.stderr)
        return response

    @prototype.get('/health')
    def health():
        return {'status': 'ok', 'profile': CLIENT_MARKER}

    @prototype.get('/api/drive/status')
    def drive_status():
        return {'connected': False, 'configured': False}

    @prototype.get('/api/drive/files/{file_id}/pdf')
    def pdf_file(file_id: str, if_none_match: str | None = Header(default=None)):
        path = fixtures[file_id]
        try:
            with path.open('rb') as file:
                body = file.read(MAX_PDF_BYTES + 1)
        except OSError as error:
            raise HTTPException(404, 'The selected PDF is no longer available') from error
        if len(body) > MAX_PDF_BYTES:
            raise HTTPException(413, 'The selected PDF exceeds 100 MiB')
        if b'%PDF-' not in body[:1024]:
            raise HTTPException(415, 'The selected file is no longer a PDF')
        etag = f'"sha256-{hashlib.sha256(body).hexdigest()}"'
        headers = {'ETag': etag, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'}
        if if_none_match == etag:
            return Response(status_code=304, headers=headers)
        return Response(body, media_type='application/pdf', headers=headers)

    prototype.mount('/', workspace)
    return prototype


def launch(server: uvicorn.Server, listener: socket.socket, executable: Path,
           snapshot_read: Event | None) -> int:
    thread = Thread(target=server.run, kwargs={'sockets': [listener]}, name='studyhub-prototype-api')
    thread.start()
    try:
        deadline = monotonic() + 10
        while not server.started:
            if not thread.is_alive() or monotonic() >= deadline:
                raise RuntimeError('The desktop prototype API failed to start.')
            sleep(0.05)
        started_at = monotonic()
        with subprocess.Popen([str(executable)], cwd=executable.parent) as application:
            try:
                if snapshot_read is None:
                    return application.wait()
                deadline = started_at + 30
                while not snapshot_read.wait(0.1):
                    if application.poll() is not None:
                        raise RuntimeError(f'The desktop app exited before loading ({application.returncode}).')
                    if monotonic() >= deadline:
                        raise RuntimeError('The native window did not fetch the workspace within 30 seconds.')
                print(f'Native workspace API responded after {monotonic() - started_at:.2f}s.')
                return 0
            finally:
                if application.poll() is None:
                    application.terminate()
                    try:
                        application.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        application.kill()
    finally:
        server.should_exit = True
        thread.join()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, help='Path to the Windows or macOS executable.')
    parser.add_argument('--test-data', type=Path, help='Retain fixture data in this directory across launches.')
    parser.add_argument('--smoke', action='store_true', help='Exit after the native app loads the workspace API.')
    parser.add_argument('pdf', type=Path, nargs='+', help='One to four local test PDFs.')
    args = parser.parse_args()
    try:
        files = validate_pdfs(args.pdf)
        executable = args.app.resolve(strict=True) if args.app else None
    except (OSError, ValueError) as error:
        parser.error(str(error))
    if executable and not executable.is_file():
        parser.error('--app must point to a built executable.')
    if args.smoke and not executable:
        parser.error('--smoke requires --app.')

    snapshot_read = Event() if args.smoke else None

    with socket.socket() as listener:
        if os.name == 'nt':
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind((HOST, PORT))
        except OSError as error:
            parser.error(f'Cannot bind {HOST}:{PORT}. Close any running prototype first. {error}')
        test_data = nullcontext(args.test_data.resolve()) if args.test_data else TemporaryDirectory(prefix='studyhub-desktop-')
        with test_data as directory:
            app = create_app(files, Path(directory), snapshot_read)
            config = uvicorn.Config(app, host=HOST, port=PORT, proxy_headers=False, access_log=False,
                                    timeout_graceful_shutdown=3)
            server = uvicorn.Server(config)
            if executable:
                return launch(server, listener, executable, snapshot_read)
            server.run(sockets=[listener])
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
