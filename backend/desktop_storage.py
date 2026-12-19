"""Profile selection and relocating a closed personal desktop workspace."""
from contextlib import closing
from dataclasses import dataclass, replace
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
from tempfile import NamedTemporaryFile


DATABASE = 'workspace.sqlite3'
CONFIG = 'desktop-workspaces.json'
IMPORTED_PDF = re.compile(r'[0-9a-f]{32}\.pdf')


@dataclass(frozen=True)
class Workspaces:
    personal: Path
    sample: Path
    active: str = 'personal'
    configured: bool = False

    def directory(self, beta: bool) -> Path:
        return self.sample if beta and self.active == 'sample' else self.personal


def load_workspaces(root: Path) -> Workspaces:
    try:
        config = json.loads((root / CONFIG).read_text(encoding='utf-8'))
    except FileNotFoundError:
        # The previous beta kept whichever workspace was chosen in the app-data root.
        database = root / DATABASE
        if database.is_file():
            with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
                initialized = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'").fetchone()
                row = initialized and db.execute(
                    "SELECT payload FROM documents WHERE uid='local-owner' AND kind='desktop-settings' AND id='workspace'"
                ).fetchone()
            if row and json.loads(row[0])['mode'] == 'sample':
                return Workspaces(root / 'personal-workspace', root, 'sample')
        elif any(root.glob('desktop-prototype-*.sqlite3')):
            return Workspaces(root / 'personal-workspace', root, 'sample')
        return Workspaces(root, root / 'sample-workspace')
    return Workspaces(Path(config['personal']), Path(config['sample']), config['active'], configured=True)


def save_workspaces(root: Path, workspaces: Workspaces) -> None:
    root.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=root, delete=False, mode='w', encoding='utf-8') as output:
        pending = Path(output.name)
        try:
            json.dump({'personal': str(workspaces.personal), 'sample': str(workspaces.sample),
                       'active': workspaces.active}, output)
            output.flush()
            os.fsync(output.fileno())
        except Exception:
            output.close()
            pending.unlink(missing_ok=True)
            raise
    try:
        pending.replace(root / CONFIG)
    finally:
        pending.unlink(missing_ok=True)


def activate_workspace(root: Path, mode: str) -> None:
    save_workspaces(root, replace(load_workspaces(root), active=mode))


def check_workspace(directory: Path, database: Path, workspaces: Workspaces | None):
    """Fail closed before SQLite creates a replacement for a missing store."""
    relocated = (workspaces and workspaces.configured and directory == workspaces.personal
                 and directory.name == 'Study Hub Workspace')
    if not database.is_file() or not database.stat().st_size:
        if relocated or database.exists() or any((directory / 'pdfs').glob('*.pdf')):
            raise ValueError('Workspace database missing or empty. Restore it before reopening. PDFs preserved.')
        return
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'").fetchone():
            raise ValueError('Workspace database is incomplete. Restore it before reopening.')


def pdf_digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').digest()


def move_personal_workspace(root: Path, parent: Path) -> None:
    workspaces = load_workspaces(root)
    source = workspaces.personal.resolve()
    database = source / DATABASE
    check_workspace(source, database, workspaces)
    if not database.is_file():
        raise ValueError('Open the personal workspace before moving it.')
    target = parent.resolve(strict=True) / 'Study Hub Workspace'
    if target == source:
        return
    if source in target.parents and source != root:
        raise ValueError('Choose a folder outside your current workspace.')
    if target.is_relative_to(source / 'pdfs'):
        raise ValueError('Choose a folder outside your imported PDFs.')
    if target.is_relative_to(workspaces.sample) and workspaces.sample != root:
        raise ValueError('Choose a folder outside the sample workspace.')
    try:
        target.mkdir()
    except FileExistsError:
        raise ValueError('This folder already contains a Study Hub Workspace. Choose another folder.') from None

    copies = source / 'pdfs'
    files = [path for path in copies.glob('*.pdf') if IMPORTED_PDF.fullmatch(path.name) and path.is_file()]
    linked_paths = set()
    try:
        if database.is_file():
            with (closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as original,
                  closing(sqlite3.connect(target / DATABASE)) as copy):
                original.backup(copy)
                required = {f'{row[0]}.pdf' for row in original.execute("""
                    SELECT id FROM documents WHERE uid='local-owner' AND kind='resources'
                    AND json_extract(payload, '$.local_mode')='copy'
                """)}
                if not required.issubset({path.name for path in files}):
                    raise ValueError('Imported PDFs are missing. Restore them before moving the workspace.')
                # A user may also have linked to a managed copy from a different library entry.
                for payload, in original.execute('''
                    SELECT file.payload FROM documents AS file JOIN documents AS resource
                        ON file.uid=resource.uid AND file.id=resource.id
                    WHERE file.uid='local-owner' AND file.kind='desktop-files' AND resource.kind='resources'
                        AND json_extract(resource.payload, '$.local_mode')='link'
                '''):
                    linked_paths.add(os.path.normcase(json.loads(payload)['path']))
        else:
            raise ValueError('Workspace became unavailable. Reconnect it and try again.')
        with closing(sqlite3.connect((target / DATABASE).as_uri() + '?mode=ro', uri=True)) as reopened:
            if reopened.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                raise ValueError('Workspace verification failed. Original files preserved.')
            reopened.execute('SELECT id FROM documents LIMIT 1')
        if files:
            (target / 'pdfs').mkdir()
            for path in files:
                destination = target / 'pdfs' / path.name
                shutil.copy2(path, destination)
                if pdf_digest(path) != pdf_digest(destination):
                    raise ValueError('PDF verification failed. Original files preserved.')
        save_workspaces(root, replace(workspaces, personal=target))
    except Exception:
        for path in files:
            (target / 'pdfs' / path.name).unlink(missing_ok=True)
        if (target / 'pdfs').is_dir():
            (target / 'pdfs').rmdir()
        for name in (DATABASE, DATABASE + '-journal', DATABASE + '-wal', DATABASE + '-shm'):
            (target / name).unlink(missing_ok=True)
        target.rmdir()
        raise

    # The new workspace is committed. A locked old copy can safely remain in place.
    for path in [database, *(path for path in files if os.path.normcase(str(path)) not in linked_paths)]:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
    try:
        copies.rmdir()
    except OSError:
        pass
