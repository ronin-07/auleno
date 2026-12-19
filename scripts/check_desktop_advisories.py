"""Check only registry crates in the locked native target tree against OSV."""
import json
from pathlib import Path
import subprocess
import sys
import tomllib
from urllib.request import Request, urlopen


def check(target):
    root = Path(__file__).resolve().parents[1] / 'web' / 'src-tauri'
    packages = tomllib.loads((root / 'Cargo.lock').read_text(encoding='utf-8'))['package']
    registry = {(p['name'], p['version']) for p in packages if p.get('source', '').startswith('registry+')}
    tree = subprocess.check_output(['cargo', 'tree', '--locked', '--target', target,
                                    '--prefix', 'none', '--edges', 'normal,build'],
                                   cwd=root, text=True, encoding='utf-8')
    selected = {(name, version.removeprefix('v')) for name, version, *_ in
                (line.split() for line in tree.splitlines() if line.strip())}
    crates = sorted(selected & registry)
    if not crates:
        raise RuntimeError('No locked registry packages found')
    findings = 0
    for start in range(0, len(crates), 150):
        batch = crates[start:start + 150]
        queries = [{'package': {'ecosystem': 'crates.io', 'name': name}, 'version': version}
                   for name, version in batch]
        request = Request('https://api.osv.dev/v1/querybatch', json.dumps({'queries': queries}).encode(),
                          {'Content-Type': 'application/json'})
        with urlopen(request, timeout=30) as response:
            results = json.load(response)['results']
        for crate, result in zip(batch, results, strict=True):
            for advisory in result.get('vulns', []):
                print(*crate, advisory['id'])
                findings += 1
    print(f'{target}: {len(crates)} registry packages, {findings} advisory matches')
    return int(findings > 0)


if __name__ == '__main__':
    sys.exit(check(sys.argv[1]))
