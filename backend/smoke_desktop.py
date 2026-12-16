"""Smoke-test the packaged desktop backend or the installed Tauri app."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
from queue import Queue
import secrets
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener


def packaged_environment() -> dict[str, str]:
    return {**{key: value for key, value in os.environ.items() if not key.upper().startswith('PYTHON')},
            'PATH': os.defpath}


@contextmanager
def run_backend(executable: Path, data: Path, *options: str, port: int):
    token = secrets.token_hex(32)
    picker = secrets.token_hex(32)
    started = monotonic()
    with subprocess.Popen([str(executable), '--data-dir', str(data), '--test-port', str(port), *options],
                          env=packaged_environment(),
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
        try:
            child.stdin.write(token + '\n' + picker + '\n')
            child.stdin.flush()
            status = Queue()
            reader = Thread(target=lambda: status.put(child.stdout.readline().strip()), daemon=True)
            reader.start()
            ready = status.get(timeout=15)
            if not ready.startswith('READY '):
                raise RuntimeError(ready or 'The bundled backend stopped before it was ready.')
            print(f'Bundled backend ready in {monotonic() - started:.2f}s.')
            yield token, picker, int(ready.split()[1])
        finally:
            child.stdin.close()
            try:
                code = child.wait(timeout=8)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise
        if code:
            raise RuntimeError(f'The bundled backend exited with code {code}.')


def check_backend(executable: Path, data: Path, previous: Path | None = None) -> None:
    opener = build_opener(ProxyHandler({}))
    port = 0
    origin = 'http://tauri.localhost' if os.name == 'nt' else 'tauri://localhost'
    caller = {'Origin': origin, 'X-Study-Hub-Desktop': 'prototype-5.5a'}

    @contextmanager
    def open_backend(profile, *options, binary=executable):
        nonlocal port
        with run_backend(binary, profile, *options, port=port) as (token, picker, listening):
            port = listening
            yield token, picker

    def call(path, headers, *, method='GET', body=None, status=200, raw=False):
        request = Request(f'http://127.0.0.1:{port}/api' + path, method=method,
                          headers={**caller, **headers, 'Content-Type': 'application/json'},
                          data=json.dumps(body).encode('utf-8') if body is not None else None)
        try:
            response = opener.open(request, timeout=6)
        except HTTPError as error:
            response = error
        with response:
            assert response.status == status, (path, response.status, response.read())
            if raw:
                assert response.headers.get_content_type() == 'application/pdf'
                return response.read()
            return json.load(response) if status != 204 else None

    with open_backend(data, binary=previous or executable) as (token, picker):
        headers = {'X-Study-Hub-Session': token}
        native = {**headers, 'X-Study-Hub-Picker': picker}
        call('/snapshot', {}, status=403)
        assert not call('/desktop/setup', headers)['initialized']
        assert call('/desktop/setup', headers, method='POST', body={'mode': 'sample'})['initialized']
        resources = call('/snapshot', headers)['resources']
        sample = resources[0]['drive_file_id']
        pdf = call(f'/drive/files/{sample}/pdf', headers, raw=True)
        assert pdf.startswith(b'%PDF-')
        call('/items/prototype-check/with-successor', headers, method='PATCH', body={'done': True})

        original, second = data / 'Original study PDF.pdf', data / 'Second PDF.pdf'
        for path in (original, second):
            path.write_bytes(pdf)
        batch = {'paths': [str(original), str(second)], 'mode': 'link', 'course_id': 'prototype-course', 'week_number': 1}
        call('/desktop/pdfs', headers, method='POST', body=batch, status=403)
        assert call('/desktop/pdfs', native, method='POST', body=batch)['added'] == 2
        assert call('/desktop/pdfs', native, method='POST', body=batch)['skipped'] == 2
        assert not (data / 'pdfs').exists()
        assert call('/desktop/pdfs', native, method='POST',
                    body={**batch, 'paths': [str(original)], 'mode': 'copy'})['added'] == 1
        resources = call('/snapshot', headers)['resources']
        candidates = [entry for entry in resources if entry['source'] == 'local' and entry['title'] == original.name]
        linked, copied = (next(entry['id'] for entry in candidates if entry['local_mode'] == mode) for mode in ('link', 'copy'))
        edited = pdf + b'\n% replacement\n'
        original.write_bytes(edited)
        assert call(f'/desktop/pdfs/{linked}', headers, raw=True) == edited
        assert call(f'/desktop/pdfs/{copied}', headers, raw=True) == pdf
        call(f'/resources/{linked}/reading-position', headers, method='PATCH', body={'page': 3})
        call(f'/resources/{linked}/pdf-mark', headers, method='PATCH', body={'page': 3, 'bookmarked': True})

        moved = original.with_name('Moved original.pdf')
        original.rename(moved)
        call(f'/desktop/pdfs/{linked}', headers, status=404)
        call(f'/desktop/pdfs/{linked}/relink', native, method='POST', body={'path': str(moved)})
        assert call(f'/desktop/pdfs/{linked}', headers, raw=True) == edited
    with open_backend(data) as (token, _):
        headers = {'X-Study-Hub-Session': token}
        assert call('/desktop/setup', headers)['initialized']
        assert any(item['id'] == 'prototype-check' and item['done'] for item in call('/items', headers))
        assert any(entry['id'] == linked and entry['last_page'] == 3 for entry in call('/snapshot', headers)['resources'])
        assert call(f'/resources/{linked}/pdf-marks', headers)[0]['bookmarked']
        assert call(f'/desktop/pdfs/{linked}', headers, raw=True) == edited
        assert call(f'/desktop/pdfs/{copied}', headers, raw=True) == pdf
        call(f'/resources/{copied}', headers, method='DELETE', status=204)
        assert not (data / 'pdfs' / f'{copied}.pdf').exists() and moved.read_bytes() == edited

    if previous:
        print('The new bundle reopened a workspace from the previous installer. Completed tasks, linked and imported PDFs, reading position and bookmarks were retained.')

    with open_backend(data / 'blank-profile') as (token, picker):
        headers = {'X-Study-Hub-Session': token}
        assert not call('/desktop/setup', headers)['initialized']
        assert call('/desktop/setup', headers, method='POST', body={'mode': 'blank'})['initialized']
        assert call('/snapshot', headers)['courses'] == []
        assert not (data / 'blank-profile' / 'samples').exists()
        native = {**headers, 'X-Study-Hub-Picker': picker}
        watched = data / 'inbox'
        watched.mkdir()
        watch = {'action': 'watch', 'path': str(watched)}
        call('/desktop/sources', headers, method='POST', body=watch, status=403)
        assert not call('/desktop/sources', native, method='POST', body=watch)['folders'][0]['files']
        (watched / 'notes.pdf').write_bytes(pdf)
        scan = {'action': 'scan'}
        folder, = call('/desktop/sources', native, method='POST', body=scan)['folders']
        add = {'action': 'add', 'folder': folder['id'], 'files': [folder['files'][0]['id']], 'mode': 'copy'}
        assert call('/desktop/sources', native, method='POST', body=add)['added'] == 1
        assert not call('/desktop/sources', native, method='POST', body=scan)['folders'][0]['files']
        resource, = call('/snapshot', headers)['resources']
        assert call(f"/desktop/pdfs/{resource['id']}", headers, raw=True) == pdf

    def change(*options, success=True):
        result = subprocess.run([str(executable), '--data-dir', str(data), *options],
                                env=packaged_environment(), capture_output=True, text=True, timeout=20)
        assert (result.returncode == 0) == success, (result.stdout, result.stderr)

    with open_backend(data, '--managed', '--beta') as (token, _):
        headers = {'X-Study-Hub-Session': token}
        assert call('/desktop/setup', headers)['workspace'] == 'sample'
        assert any(item['id'] == 'prototype-check' and item['done'] for item in call('/items', headers))

    change('--activate-workspace', 'personal')
    with open_backend(data, '--managed', '--beta') as (token, picker):
        headers = {'X-Study-Hub-Session': token}
        native = {**headers, 'X-Study-Hub-Picker': picker}
        setup = call('/desktop/setup', headers)
        assert setup['initialized'] and setup['beta'] and setup['workspace'] == 'personal'
        assert call('/snapshot', headers)['courses'] == []
        for mode in ('copy', 'link'):
            assert call('/desktop/pdfs', native, method='POST', body={'paths': [str(moved)], 'mode': mode})['added'] == 1
        personal = Path(setup['personal_directory'])
        resources = call('/snapshot', headers)['resources']
        personal_copy = next(entry['id'] for entry in resources if entry['local_mode'] == 'copy')
        personal_link = next(entry['id'] for entry in resources if entry['local_mode'] == 'link')
        call(f'/resources/{personal_copy}/reading-position', headers, method='PATCH', body={'page': 4})

    occupied = data / 'occupied'
    (occupied / 'Study Hub Workspace').mkdir(parents=True)
    change('--move-workspace', str(occupied), success=False)
    assert (personal / 'workspace.sqlite3').exists()
    # Exercise an alternate spelling on every runner, including hosts where
    # their temporary directory already uses a symlink or a short path.
    target = occupied / '..' / 'new location'
    target.mkdir()
    change('--move-workspace', str(target))
    assert not (personal / 'workspace.sqlite3').exists()
    assert not (personal / 'pdfs' / f'{personal_copy}.pdf').exists()
    assert moved.read_bytes() == edited

    change('--activate-workspace', 'sample')
    with open_backend(data, '--managed', '--beta') as (token, _):
        headers = {'X-Study-Hub-Session': token}
        assert call('/desktop/setup', headers)['workspace'] == 'sample'
        assert call(f'/desktop/pdfs/{personal_copy}', headers, status=404)

    with open_backend(data, '--managed') as (token, _):
        headers = {'X-Study-Hub-Session': token}
        setup = call('/desktop/setup', headers)
        assert not setup['beta'] and setup['workspace'] == 'personal'
        actual = Path(setup['personal_directory'])
        expected = target / 'Study Hub Workspace'
        assert actual.is_dir() and actual.samefile(expected), (actual, expected)
        assert call(f'/desktop/pdfs/{personal_copy}', headers, raw=True) == edited
        assert call(f'/desktop/pdfs/{personal_link}', headers, raw=True) == edited
        assert any(entry['id'] == personal_copy and entry['last_page'] == 4
                   for entry in call('/snapshot', headers)['resources'])
        assert call('/items', headers) == []
    print('Bundled backend, workspace switching and relocation, PDF storage, persistence, and shutdown passed.')


def check_app(executable: Path, scratch: Path) -> None:
    report = scratch / 'result.txt'
    result = subprocess.run([str(executable), '--smoke', str(report)], env=packaged_environment(),
                            timeout=60)
    if report.is_file():
        print(report.read_text(encoding='utf-8'), flush=True)
    if result.returncode or not report.is_file():
        raise RuntimeError(f'The packaged app smoke test failed with exit code {result.returncode}.')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('--backend', type=Path)
    target.add_argument('--app', type=Path)
    parser.add_argument('--previous-backend', type=Path, help='Seed the synthetic workspace with the previous installer’s backend.')
    args = parser.parse_args()
    if args.previous_backend and not args.backend:
        parser.error('--previous-backend requires --backend')
    with TemporaryDirectory(prefix='studyhub-desktop-smoke-') as directory:
        if args.backend:
            previous = args.previous_backend.resolve(strict=True) if args.previous_backend else None
            check_backend(args.backend.resolve(strict=True), Path(directory), previous)
        else:
            check_app(args.app.resolve(strict=True), Path(directory))


if __name__ == '__main__':
    main()
