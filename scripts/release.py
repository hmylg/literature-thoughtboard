"""Review a public source set, check Git's actual index, or create a new source distribution.

No add, commit, Git configuration changes or network requests. Python 3.9+.
The file registry is reviewed separately from .gitignore. Do not generate it
from arbitrary local contents.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = 'scripts/release-files.json'
DEMO = 'examples/demo_workspace.thoughtpack'
DEMO_EN = 'examples/demo_workspace_en.thoughtpack'
SAMPLES = (DEMO, DEMO_EN, 'examples/quick_start.thoughtpack', 'examples/quick_start_en.thoughtpack')
FIGURE = 'examples/fixtures/thermal-demo.png'
EXECUTABLE = {'.githooks/pre-commit'}
BINARY = {'.png', '.ico', '.icns', '.thoughtpack'}
MAX_BYTES = 3 * 1024 * 1024
SENSITIVE = [
    ('home path', re.compile(r'(?i)(?:^|[\s"`\x27(=])(?:/(?:users|home)/[^/\s]+/|[A-Z]:[\\/]+users[\\/]+[^\\/\s]+[\\/])')),
    ('private key', re.compile(r'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----')),
    ('service token', re.compile(r'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{35,}|'
                                 r'sk-(?:proj-)?[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16}|xox[bpars]-[A-Za-z0-9-]{20,})')),
    ('embedded password', re.compile(r'(?i)\b(?:api[_-]?key|password|client[_-]?secret|access[_-]?token|authToken)'
                                      r"""["']?\s*[:=]\s*["'][^\s"']{8,}["']""")),
    ('URL with credentials', re.compile(r'(?i)\bhttps?://[^\s/@:]+:[^\s/@]+@')),
    ('embedded PDF', re.compile(r'JVBERi0xL[A-Za-z0-9+/]{6,}')),
]
PRIVATE = re.compile(r'(?i)(^|/)(?:\.git|\.env(?:\..*)?|\.aws|\.local-data|\.codex|\.agents|'
                     r'node_modules|target|dist|\.build|test-results|attachments|backups|user-data|'
                     r'[^/]*\.(?:log|db(?:-.*)?|sqlite.*|pem|key|pfx|p12|pdf|zip|docx?|xlsx?|pptx?|'
                     r'rdp|jsonl|exe|dmg|mp4|mov|jpe?g|heic|webp|thoughtpack))($|/)')
REQUIRED = {MANIFEST, 'LICENSE', 'Cargo.lock', 'pnpm-lock.yaml', '.gitignore', '.gitattributes',
            '.github/workflows/ci.yml', 'THIRD_PARTY_NOTICES.txt', 'third-party/inventory.json',
            'scripts/licenses.py', 'scripts/release.py', '.githooks/pre-commit',
            'README.md', 'README.zh-CN.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md',
            'docs/public/DOWNLOAD.md', 'docs/public/DOWNLOAD.zh-CN.md', 'scripts/downloads.py',
            'apps/desktop/src-tauri/tauri.conf.json', *SAMPLES, FIGURE}


class Rejected(ValueError):
    pass


def require(ok, message):
    if not ok:
        raise Rejected(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_name(name):
    require(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9_@+./-]+', name)
            and all(part not in ('', '.', '..') and not part.endswith('.')
                    for part in name.split('/')), 'Nonportable or invalid release path')
    require(name in SAMPLES or not PRIVATE.search(name), f'Disallowed file: {name}')


def check_text(name, data):
    require(b'\0' not in data and b'%PDF-' not in data[:1024] and not data.startswith(b'SQLite format 3'),
            f'Unexpected binary content: {name}')
    try:
        body = data.decode('utf-8')
    except UnicodeDecodeError as e:
        raise Rejected(f'Non-UTF-8 file: {name}') from e
    for reason, expression in SENSITIVE:
        if match := expression.search(body):
            line = body.count('\n', 0, match.start()) + 1
            raise Rejected(f'{reason} in {name} at line {line} (value redacted)')
    if name.endswith('.svg'):
        require(not re.search(r'(?i)<script|(?:xlink:)?href\s*=|onload\s*=', body),
                f'Unexpected active SVG: {name}')


def check_demo(data, figure):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        image = 'assets/' + sha(figure) + '.png'
        require(len(names) == len(set(names)) and len(names) < 32
                and sum(i.file_size for i in z.infolist()) < 1024 * 1024,
                'Unexpected demo archive layout')
        require(image in names and z.read(image) == figure, 'Demo must use the reviewed figure')
        for name in names:
            if name == image:
                continue
            require(name in {'manifest.json', 'README.txt', 'checksums.sha256'}
                    or re.fullmatch(r'data/[a-z_]+\.json', name), 'Unexpected file in demo')
            check_text('demo/' + name, z.read(name))
        require(all(r['metadata_source'] == 'synthetic-demo'
                    for r in json.loads(z.read('data/references.json'))), 'Non-synthetic reference')
        expected = {f'{sha(z.read(n))}  {n}' for n in names if n != 'checksums.sha256'}
        require(set(z.read('checksums.sha256').decode().splitlines()) == expected,
                'Demo integrity mismatch')


def check_transfer(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 1024 * 1024,
            'Expect a small synthetic transport fixture')
    data = path.read_bytes()
    check_demo(data, (ROOT / FIGURE).read_bytes())
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        require(manifest['scope'] == 'workspace' and manifest['format_version'] == '1.1.0'
                and manifest['reading_anchor']['card_id'] and
                manifest['object_counts'] == {
                    'workspaces': 1, 'boards': 2, 'cards': 7, 'references': 3,
                    'workspace_reference_selection': 3, 'board_reference_selection': 3,
                    'regions': 2, 'region_memberships': 8, 'edges': 5,
                    'assets': 1, 'asset_usages': 1, 'card_references': 7,
                }, 'Unexpected synthetic transfer contents')
    print('Verified synthetic transfer', sha(data))


def verify(files):
    require(REQUIRED <= files.keys(), 'Missing required files: ' + ', '.join(sorted(REQUIRED - files.keys())))
    policy = json.loads(files[MANIFEST])
    listed = policy['files']
    hashes = policy['assets']
    require(listed == sorted(set(listed)), 'Keep the source list sorted and unique')
    require(len(set(s.casefold() for s in listed)) == len(listed), 'Case-insensitive path collision')
    require(set(files) == set(listed), 'Review the file list in ' + MANIFEST + '. Differences: '
            + ', '.join(sorted(set(listed) ^ set(files))[:12]))
    assets = {n for n in files if PurePosixPath(n).suffix in BINARY | {'.svg'}}
    require(assets == set(hashes), 'Review the complete asset list')
    for name, data in files.items():
        check_name(name)
        require(len(data) <= MAX_BYTES, f'Oversized source file: {name}')
        if name in hashes:
            require(sha(data) == hashes[name], f'Unreviewed asset change: {name}')
        if PurePosixPath(name).suffix not in BINARY:
            check_text(name, data)
    for sample in SAMPLES:
        check_demo(files[sample], files[FIGURE])
    require(sha(files['THIRD_PARTY_NOTICES.txt']) ==
            json.loads(files['third-party/inventory.json'])['notices_sha256'],
            'Notice digest mismatch')
    return {'files': len(files), 'assets': len(hashes), 'bytes': sum(map(len, files.values()))}


def read_index():
    # Read blobs from the index, including partially staged files. Never inspect
    # only the working tree or trust ignore rules for already tracked files.
    entries = subprocess.check_output(['git', 'ls-files', '--stage', '-z'], cwd=ROOT).split(b'\0')
    refs = {}
    for raw in filter(None, entries):
        header, path = raw.split(b'\t', 1)
        mode, oid, stage = header.split()
        name = path.decode('utf-8')
        check_name(name)
        require(stage == b'0' and mode in (b'100644', b'100755') and name not in refs,
                f'Non-regular or conflicted entry: {name}')
        require((mode == b'100755') == (name in EXECUTABLE), f'Check executable mode: {name}')
        refs[name] = oid
    require(0 < len(refs) < 2000, 'Empty or unexpectedly large Git index')
    query = b''.join(oid + b'\n' for oid in refs.values())
    sizes = subprocess.check_output(['git', 'cat-file', '--batch-check'], cwd=ROOT, input=query)
    total = 0
    for line in sizes.splitlines():
        _, kind, size = line.split()
        total += int(size)
        require(kind == b'blob' and int(size) <= MAX_BYTES and total <= 32 * 1024 * 1024,
                'Unexpected Git object type or size')
    stream = io.BytesIO(subprocess.check_output(['git', 'cat-file', '--batch'], cwd=ROOT, input=query))
    result = {}
    for name, expected in refs.items():
        oid, kind, count = stream.readline().split()
        require(oid == expected and kind == b'blob', 'Unexpected Git object')
        result[name] = stream.read(int(count))
        require(stream.read(1) == b'\n', 'Invalid Git response')
    return result


def visible_files():
    # A temporary empty Git index also works on downloaded ZIPs and ignores
    # private global exclude rules. It cannot modify the user's own index.
    with tempfile.TemporaryDirectory(prefix='thoughtboard-scan-') as d:
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        # Git for Windows rejects the NUL device as an excludes file.
        empty = Path(d) / 'empty'
        empty.touch()
        env.update(GIT_CONFIG_GLOBAL=str(empty), GIT_CONFIG_NOSYSTEM='1')
        subprocess.run(['git', 'init', '-q', '--bare', d], cwd=ROOT, env=env, check=True)
        git = ['git', '--git-dir=' + d, '--work-tree=' + str(ROOT), '-c', 'core.excludesFile=' + empty.as_posix()]
        probes = ['.env', 'lib/data.sqlite-wal', 'personal.pdf', 'archive/test.log',
                  '.local-data/test.db', 'apps/desktop/src/test.key', 'docs/public/test.pdf',
                  'examples/user.thoughtpack', 'examples/fixtures/research.png', 'attachments/draft.md',
                  'docs/private.md', 'personal/notes.md', 'scripts/token.pem']
        check = subprocess.check_output(git + ['check-ignore', '--no-index', '-z', '--stdin'],
                                        input=('\0'.join(probes)+'\0').encode(), env=env, cwd=ROOT)
        require(set(filter(None, check.decode().split('\0'))) == set(probes),
                'Private data ignore rules are incomplete')
        result = subprocess.check_output(git + ['ls-files', '--others', '--exclude-standard', '-z'],
                                         cwd=ROOT, env=env)
    return [n.decode() for n in result.split(b'\0') if n]


def working_files():
    names = visible_files()
    if (ROOT / '.git').exists():
        tracked = subprocess.check_output(['git', 'ls-files', '--cached', '-z'], cwd=ROOT)
        require(set(filter(None, tracked.decode().split('\0'))) <= set(names),
                'Git tracks a hidden or absent file. Check the index before sharing.')
    files = {}
    for name in names:
        check_name(name)
        path = ROOT / name
        require(path.resolve() == path and not path.is_symlink() and path.is_file()
                and path.stat().st_size <= MAX_BYTES, f'Unsafe source file: {name}')
        files[name] = path.read_bytes()
    return files


def check_frontend(files):
    """Vite copies the complete public directory, including ignored files."""
    prefix = 'apps/desktop/public/'
    static = {n[len(prefix):]: data for n, data in files.items() if n.startswith(prefix)}
    dist = ROOT / 'apps/desktop/dist'
    require('guide/index.html' in static and dist.is_dir() and dist.resolve() == dist,
            'Build the reviewed frontend before checking it')
    seen = set()
    for path in dist.rglob('*'):
        name = path.relative_to(dist).as_posix()
        require(not path.is_symlink() and path.resolve() == path, 'Linked file in frontend')
        if path.is_dir():
            continue
        require(path.is_file() and path.stat().st_size <= MAX_BYTES,
                f'Unexpected frontend entry: {name}')
        data = path.read_bytes()
        if name in static:
            require(data == static[name], f'Unreviewed public asset: {name}')
        else:
            require(name == 'index.html' or re.fullmatch(
                r'assets/[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{8}\.(?:js|css)', name),
                f'Unreviewed file in application: {name}')
            require(b'__test_bridge' not in data and b'VITE_TEST_BRIDGE' not in data,
                    f'Browser test interface in production output: {name}')
            check_text(name, data)
        seen.add(name)
    require(static.keys() <= seen and 'index.html' in seen and
            any(n.startswith('assets/index-') and n.endswith('.js') for n in seen),
            'Incomplete frontend build')
    print(f'Checked {len(seen)} built files, including {len(static)} public resources.')


def package(files, destination):
    """Write exactly the approved bytes once, without touching existing outputs."""
    verify(files)
    out = Path(destination).absolute()
    require(not out.exists() and not out.is_symlink(), 'Choose a new output directory')
    version = json.loads(files['package.json'])['version']
    require(re.fullmatch(r'\d+\.\d+\.\d+', version), 'Invalid version')
    folder = 'literature-thoughtboard'
    tree = out / folder
    tree.mkdir(parents=True)
    archive = out / f'{folder}-{version}-source.zip'
    with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, data in sorted(files.items()):
            target = tree / name
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes(data)
            mode = 0o755 if name in EXECUTABLE else 0o644
            target.chmod(mode)
            info = zipfile.ZipInfo(folder + '/' + name, (2026, 12, 15, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | mode) << 16
            z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(archive) as z:
        require(z.testzip() is None and len(z.namelist()) == len(files), 'Archive verification failed')
        for name, data in files.items():
            require(z.read(folder + '/' + name) == data == (tree / name).read_bytes(),
                    f'Unexpected output mismatch: {name}')
    digest = sha(archive.read_bytes())
    (out / 'SHA256SUMS').write_bytes(f'{digest}  {archive.name}\n'.encode())
    print(f'{digest}  {archive.name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--staged', action='store_true', help='scan the complete Git index')
    group.add_argument('--frontend', action='store_true', help='also verify built desktop frontend')
    group.add_argument('--transfer', type=Path, help='verify only a synthetic CI exchange file')
    group.add_argument('--pack', metavar='NEW_DIRECTORY', help='create a clean source tree and ZIP')
    args = parser.parse_args()
    if args.transfer:
        check_transfer(args.transfer)
        return
    files = read_index() if args.staged else working_files()
    print(json.dumps(dict(verify(files), source='index' if args.staged else 'workspace')))
    if args.frontend:
        check_frontend(files)
    if args.pack:
        package(files, args.pack)


if __name__ == '__main__':
    try:
        main()
    except (Rejected, KeyError, ValueError, OSError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        raise SystemExit(f'Release check stopped: {error}')
