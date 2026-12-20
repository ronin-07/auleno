"""Desktop-only folder discovery and explicit import actions."""
import hashlib
import os
from pathlib import Path
import secrets
from threading import Lock
from typing import Literal

from fastapi import Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

import desktop_drive
from desktop_workspace import AddPdfs, FILE_RECORDS, OWNER, MAX_PDF_BYTES

WATCHES = 'desktop-watches'


class SourceRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    action: Literal['browse', 'connect', 'watch', 'scan', 'forget', 'add', 'drive', 'pick', 'reconnect', 'link', 'sync', 'disconnect', 'availability', 'cancel', 'progress']
    query: str = Field(default='', max_length=160)
    cursor: str | None = Field(default=None, max_length=64)
    path: str | None = None
    folder: str | None = None
    files: list[str] = Field(default_factory=list, max_length=30)
    mode: Literal['link', 'copy'] = 'link'
    course_id: str | None = None
    week_number: int | None = Field(default=None, ge=1, le=30)
    kind: Literal['slides', 'annotated', 'handwritten', 'textbook', 'exam_paper', 'exam_solution', 'other'] = 'other'


def discover(root, known, managed):
    """Bound each pass. Never traverse shortcuts, junctions or the managed PDF store."""
    found = {}
    pending = [root]
    budget = 10000
    warning = ''
    while pending:
        directory = pending.pop()
        try:
            if directory.is_symlink() or directory.is_junction() or directory.resolve(strict=True) != directory:
                warning = 'A folder moved. Choose it again.'
                continue
            with os.scandir(directory) as entries:
                for entry in entries:
                    budget -= 1
                    if budget < 0 or len(found) >= 500:
                        return found, 'Partial scan. Stop watching this folder and choose smaller subfolders to see all files.'
                    path = Path(entry.path)
                    if (entry.name.startswith('.') or entry.is_symlink() or path.is_junction()
                            or path == managed):
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        pending.append(path)
                    elif (path.suffix.lower() == '.pdf' and entry.is_file(follow_symlinks=False)
                          and os.path.normcase(str(path)) not in known):
                        info = entry.stat(follow_symlinks=False)
                        if not 0 < info.st_size <= MAX_PDF_BYTES:
                            warning = 'Skipped empty PDFs or files larger than 100 MiB.'
                            continue
                        identity = f'{path}:{info.st_size}:{info.st_mtime_ns}'
                        key = hashlib.sha256(os.fsencode(identity)).hexdigest()
                        found[key] = path
        except (OSError, RuntimeError):
            warning = 'Folder unavailable or unreadable. Check permissions and sync status.'
    return found, warning


class DesktopSources:
    def __init__(self, workspace):
        self.workspace = workspace
        self.lock = Lock()

    def handle(self, request: SourceRequest, x_study_hub_picker: str = Header(default='')):
        ws = self.workspace
        ws.require_picker(x_study_hub_picker)
        if request.action in ('cancel', 'progress'):
            return ws.import_status(request.action == 'cancel')
        if (ws.sample and not ws.beta) or not ws.status()['initialized']:
            raise HTTPException(403, 'Set up a supported workspace before adding documents.')
        destination = request.model_dump(include={'course_id', 'week_number', 'kind'})
        if request.action in ('sync', 'disconnect'):
            return ws.drive.handle(request)
        if request.action in ('connect', 'browse', 'pick', 'reconnect', 'link', 'availability'):
            with ws.importing():
                return ws.drive.handle(request)
        if request.action == 'drive':
            with ws.importing():
                def save(sources):
                    batch = AddPdfs(paths=list(map(str, sources)), mode='copy', **destination)
                    return ws.add_selected(batch, sources)

                return desktop_drive.import_drive(ws.cancel, save)
        if request.action == 'add':
            with ws.importing(), self.lock:
                return self.folders(request, destination)
        with self.lock:
            return self.folders(request, destination)

    def folders(self, request, destination):
        ws = self.workspace
        store = ws.store
        managed = ws.copies.resolve()
        personal = ws.personal_directory.resolve() if ws.sample and ws.personal_directory else None

        def overlaps_personal(root):
            return personal and (root.is_relative_to(personal) or personal.is_relative_to(root))

        if request.action == 'watch':
            try:
                root = Path(request.path or '')
                if not root.is_absolute():
                    raise ValueError()
                root = root.resolve(strict=True)
                if root == root.parent or not root.is_dir() or root.is_relative_to(managed) or overlaps_personal(root):
                    raise ValueError()
            except (OSError, RuntimeError, ValueError):
                raise HTTPException(422, 'Choose a readable document folder outside managed storage.') from None
            existing = store.list(OWNER, WATCHES)
            if not any(Path(item['path']) == root for item in existing):
                if any(root.is_relative_to(Path(item['path'])) or Path(item['path']).is_relative_to(root)
                       for item in existing):
                    raise HTTPException(409, 'Folders overlap. Stop watching the existing folder before replacing it.')
                if len(existing) >= 8:
                    raise HTTPException(422, 'You can watch up to eight folders.')
                store.create(OWNER, WATCHES, {'id': secrets.token_hex(16), 'path': str(root)})
        elif request.action == 'forget' and request.folder:
            store.delete(OWNER, WATCHES, request.folder)

        watches = store.list(OWNER, WATCHES)
        known = set()
        if watches:
            known = {row['source_path'] for row in store.list(OWNER, FILE_RECORDS)}
        folders = []
        for watch in watches:
            if request.action == 'add' and request.folder != watch['id']:
                continue
            root = Path(watch['path'])
            if overlaps_personal(root):
                continue
            found, warning = discover(root, known, managed)
            if request.action == 'add':
                ids = list(dict.fromkeys(request.files))
                if not ids or not all(i in found for i in ids):
                    raise HTTPException(409, 'Selection changed. Refresh the folder and try again.')
                paths = [found[i] for i in ids]
                if any(path.resolve() != path or not path.is_relative_to(root) for path in paths):
                    raise HTTPException(409, 'File location changed. Refresh the folder.')
                return ws.add_selected(AddPdfs(paths=list(map(str, paths)), mode=request.mode, **destination),
                                       watch_root=root)
            files = [{'id': key, 'name': str(path.relative_to(root))} for key, path in found.items()]
            known.update(os.path.normcase(str(path)) for path in found.values())
            duplicate = sum(Path(item['path']).name.casefold() == root.name.casefold() for item in watches) > 1
            folders.append({'id': watch['id'], 'name': str(root) if duplicate else root.name, 'warning': warning,
                            'files': sorted(files, key=lambda row: row['name'].casefold())})
        if request.action == 'add':
            raise HTTPException(404, 'This folder is no longer watched.')
        return {'folders': folders, 'drive': bool(desktop_drive.client_id())}
