"""Google Picker authorization and validated PDF transfers. Authorization never enters the webview or SQLite."""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
from pathlib import Path
import re
import secrets
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic
from urllib.parse import parse_qs, urlencode, urlsplit
import webbrowser

from fastapi import HTTPException
import httpx

SCOPE = 'https://www.googleapis.com/auth/drive.file'
BROWSE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly'
API = 'https://www.googleapis.com/drive/v3/files/'
LIMIT = 100 * 1024 * 1024
BATCH_LIMIT = 250 * 1024 * 1024


def client_id():
    value = os.getenv('AULENO_GOOGLE_DESKTOP_CLIENT_ID', '')
    return value if re.fullmatch(r'[A-Za-z0-9_-]+\.apps\.googleusercontent\.com', value) else ''


def exchange(client, form):
    """Keep installed-client configuration and provider error bodies out of the webview."""
    secret = os.getenv('AULENO_GOOGLE_DESKTOP_CLIENT_SECRET', '').strip()
    configuration = 'Google Drive is not configured correctly in this build. Install an updated Auleno build.'
    if not secret:
        raise HTTPException(503, configuration)
    response = client.post('https://oauth2.googleapis.com/token', data={**form, 'client_secret': secret})
    if response.status_code in (400, 401):
        try:
            body = response.json()
        except ValueError:
            body = {}
        error = body.get('error') if isinstance(body, dict) else None
        if error == 'invalid_grant':
            if form.get('grant_type') == 'refresh_token':
                raise HTTPException(401, 'Reconnect Google Drive to continue.')
            raise HTTPException(409, 'Google sign-in expired or was already used. Please try again.')
        if error in ('invalid_client', 'unauthorized_client', 'redirect_uri_mismatch', 'invalid_request'):
            raise HTTPException(503, configuration)
        raise HTTPException(502, 'Google could not complete sign-in. Please try again.')
    return response.raise_for_status().json()


def check(cancel, deadline):
    if cancel.is_set():
        raise HTTPException(409, 'Drive import cancelled.')
    if monotonic() >= deadline:
        raise HTTPException(408, 'Drive import timed out. Please try again.')


def authorize(cancel: Event, deadline: float, *, pick=True):
    if not client_id():
        raise HTTPException(503, 'Google Drive is not configured in this desktop build.')
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    result = {}

    class Callback(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # The query string contains the one-use authorization code.

        def setup(self):
            self.request.settimeout(2)
            super().setup()

        def do_GET(self):
            try:
                url = urlsplit(self.path)
                query = parse_qs(url.query, max_num_fields=20)
            except ValueError:
                self.send_error(400)
                return
            if (self.headers.get('Host') != host or url.path != '/callback' or url.netloc
                    or query.get('state') != [state]):
                self.send_error(403)
                return
            result.update(query)
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.end_headers()
            self.wfile.write(b'Return to Auleno. You can close this tab.')

    with HTTPServer(('127.0.0.1', 0), Callback) as server:
        server.timeout = 0.3
        host = f'127.0.0.1:{server.server_port}'
        redirect = f'http://{host}/callback'
        params = dict(client_id=client_id(), redirect_uri=redirect, response_type='code',
                      scope=SCOPE if pick else BROWSE_SCOPE, prompt='consent', access_type='offline', state=state,
                      code_challenge=challenge, code_challenge_method='S256')
        if pick:
            params.update(trigger_onepick='true', allow_multiple='true', mimetypes='application/pdf')
        if not webbrowser.open('https://accounts.google.com/o/oauth2/v2/auth?' + urlencode(params)):
            raise HTTPException(503, 'Could not open your default browser.')
        while not result:
            check(cancel, deadline)
            server.handle_request()
    if 'error' in result or len(result.get('code', [])) != 1 or (pick and len(result.get('picked_file_ids', [])) != 1):
        raise HTTPException(409, 'No Google files selected or access was declined.')
    ids = list(dict.fromkeys(result['picked_file_ids'][0].split(','))) if pick else []
    if len(ids) > 30 or not all(re.fullmatch(r'[\w-]{5,200}', i, re.ASCII) for i in ids):
        raise HTTPException(422, 'Select between 1 and 30 Google Drive PDFs.')
    return ids, dict(client_id=client_id(), redirect_uri=redirect, code=result['code'][0],
                     code_verifier=verifier, grant_type='authorization_code')


def download(client, file_id, directory, headers, remaining, cancel, deadline):
    url = API + file_id
    info = client.get(url, headers=headers, params={'fields': 'name,mimeType,size,trashed,md5Checksum'})
    meta = info.raise_for_status().json()
    if meta.get('trashed') or meta.get('mimeType') != 'application/pdf':
        raise HTTPException(415, 'Select available PDF files only.')
    size = int(meta['size'])
    if size <= 0 or size > min(LIMIT, remaining):
        raise HTTPException(413, 'Choose up to 100 MiB per PDF and 250 MiB per import.')
    path = directory / 'document.pdf'
    digest = hashlib.sha256()
    checksum = hashlib.md5(usedforsecurity=False)
    written = 0
    with client.stream('GET', url, headers=headers, params={'alt': 'media'}) as response:
        response.raise_for_status()
        with path.open('xb') as output:
            for chunk in response.iter_bytes(256 * 1024):
                check(cancel, deadline)
                written += len(chunk)
                if written > size:
                    raise HTTPException(409, 'A Drive PDF changed during download. Try again.')
                output.write(chunk)
                digest.update(chunk)
                checksum.update(chunk)
    if written != size or (meta.get('md5Checksum') and checksum.hexdigest() != meta['md5Checksum']):
        raise HTTPException(409, 'Drive download incomplete. Please try again.')
    return path, ('drive:' + digest.hexdigest(), str(meta['name'])[:240] or 'Document.pdf'), size


def import_drive(cancel, save):
    deadline = monotonic() + 270
    try:
        ids, form = authorize(cancel, deadline)
        check(cancel, deadline)
        with httpx.Client(timeout=20, follow_redirects=False, trust_env=False) as client, TemporaryDirectory() as tmp:
            token = exchange(client, form)['access_token']
            headers = {'Authorization': f'Bearer {token}'}
            sources = {}
            remaining = BATCH_LIMIT
            for index, file_id in enumerate(ids):
                check(cancel, deadline)
                folder = Path(tmp) / str(index)
                folder.mkdir()
                path, identity, size = download(client, file_id, folder, headers, remaining, cancel, deadline)
                sources[path.resolve()] = identity
                remaining -= size
            check(cancel, deadline)
            return save(sources)
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 429:
            raise HTTPException(429, 'Google is busy. Wait before retrying.') from None
        raise HTTPException(502, 'Google could not authorize or download those files. Check access and retry.') from None
    except (httpx.HTTPError, OSError, ValueError, KeyError, TypeError, webbrowser.Error):
        raise HTTPException(502, 'Drive import failed. Check your connection and free space, then retry.') from None
