"""Rebuild the lockfile inventory and distributable notices. Python 3.11+.

The default is a byte comparison, never a silent refresh. Run from an installed
frozen workspace. Only --lookup may request missing platform metadata from npm.
"""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tomllib
import urllib.parse
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
THIRD = ROOT / 'third-party'
EXTRA = THIRD / 'supplements'
INDEX = THIRD / 'inventory.json'
NOTICES = ROOT / 'THIRD_PARTY_NOTICES.txt'
RUST_COPYRIGHT = THIRD / 'RUST-COPYRIGHT.html'
CRATES = 'registry+https://github.com/rust-lang/crates.io-index'
# Exact expressions, including the historic "/" form on older crates. There
# is no "contains MIT" shortcut. Changes need a review before refreshing.
REVIEWED = {
    'MIT', 'Apache-2.0', 'Zlib', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause',
    'Unicode-3.0', 'MPL-2.0', 'BlueOak-1.0.0', 'CC-BY-4.0',
    'MIT OR Apache-2.0', 'Apache-2.0 OR MIT', 'Zlib OR Apache-2.0 OR MIT',
    'MIT/Apache-2.0', 'Unlicense OR MIT', 'Apache-2.0/MIT', 'Apache-2.0 / MIT',
    'Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT',
    'MIT OR Apache-2.0 OR Zlib', 'CC0-1.0 OR MIT-0 OR Apache-2.0',
    'MIT OR Zlib OR Apache-2.0', 'BSD-3-Clause OR Apache-2.0',
    'BSD-3-Clause OR MIT OR Apache-2.0', 'MIT OR Apache-2.0 OR LGPL-2.1-or-later',
    'Unlicense/MIT', '0BSD OR MIT OR Apache-2.0', 'BSD-3-Clause AND MIT',
    'BSD-3-Clause/MIT', 'Apache-2.0 AND MIT', 'Apache-2.0 WITH LLVM-exception',
    '(MIT OR Apache-2.0) AND Unicode-3.0',
}
OPTIONAL = ('@rolldown/binding-', '@typescript/typescript-', 'lightningcss-', '@tauri-apps/cli-')
WEBVIEW_LIB = {
    'arm64': '4a1ca4b518337c508aa0d778b220c6e59558fce21f4fd0d79a6ea944dd9d5208',
    'x64': '89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8',
    'x86': '0513f7e61304321f2d91e1851475be07e091042aa3640597e660608f72521e6c',
}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def text(path):
    return path.read_text(encoding='utf-8-sig')


def command_json(*args):
    return json.loads(subprocess.check_output(args, cwd=ROOT))


def verify_project():
    manifest = tomllib.loads(text(ROOT / 'Cargo.toml'))['workspace']['package']
    version = manifest['version']
    for file in ['package.json', 'apps/desktop/package.json']:
        data = json.loads(text(ROOT / file))
        require(data['version'] == version and data.get('license') == manifest['license'] == 'MIT'
                and data.get('private') is True, f'Project license/version mismatch in {file}')
    config = json.loads(text(ROOT / 'apps/desktop/src-tauri/tauri.conf.json'))
    require(config['version'] == version and config['bundle']['license'] == 'MIT'
            and config['bundle']['copyright'] ==
            'Copyright (c) 2026 Literature Thoughtboard contributors',
            'Desktop version, license or attribution mismatch')
    require(text(ROOT / 'LICENSE').startswith(
        'MIT License\n\nCopyright (c) 2026 Literature Thoughtboard contributors\n'),
        'Review the project license and attribution')
    for demo in ('demo_workspace.thoughtpack', 'demo_workspace_en.thoughtpack',
                 'quick_start.thoughtpack', 'quick_start_en.thoughtpack'):
        with zipfile.ZipFile(ROOT / 'examples' / demo) as pack:
            require(json.loads(pack.read('manifest.json'))['app_version'] == version,
                    'Regenerate all bundled projects for this version')
    return version


def npm_lock():
    lock = text(ROOT / 'pnpm-lock.yaml')
    require(lock.startswith("lockfileVersion: '9.0'\n"), 'Review pnpm lockfile format')
    # Parse only the flat identity + integrity records. Fail if the expected
    # layout changes, if a path/git override appears, or if a key is duplicated.
    section = lock.partition('\npackages:\n')[2].partition('\nsnapshots:\n')[0]
    pairs = {}
    key = None
    for line in section.splitlines():
        if not line.strip():
            continue
        if not line.startswith('    '):
            match = re.fullmatch(r"  ('?)([@A-Za-z0-9_.+/-]+@[0-9][A-Za-z0-9_.+-]*)\1:", line)
            require(match and key is None, f'Review pnpm package key {line!r}')
            key = match[2]
        elif line.startswith('    resolution:'):
            match = re.fullmatch(r'    resolution: \{integrity: (sha512-[A-Za-z0-9+/]{86}==)\}', line)
            require(match and key and key not in pairs, f'Review pnpm resolution for {key}')
            pairs[key] = match[1]
            key = None
    require(pairs and key is None and len(pairs) == lock.count('    resolution:'),
            'Missing or unexpected pnpm resolutions')
    patch = ROOT / 'patches/@xyflow__react@12.12.1.patch'
    require(f"'@xyflow/react@12.12.1': {sha(patch.read_bytes())}" in lock,
            'Review the React Flow patch and lockfile')
    return pairs


def npm_installed():
    modules = ROOT / 'node_modules/.pnpm'
    installed = {}
    for pattern in ('*/node_modules/*/package.json', '*/node_modules/@*/*/package.json'):
        for path in modules.glob(pattern):
            if path.parent.is_symlink() or getattr(path.parent, 'is_junction', lambda: False)():
                continue
            item = json.loads(text(path))
            key = item['name'] + '@' + item['version']
            require(key not in installed or installed[key][0] == item.get('license'),
                    f'Inconsistent npm license for {key}')
            installed[key] = item.get('license'), path.parent
    pnpm = shutil.which('pnpm')
    require(pnpm, 'Install pnpm first')
    prod = command_json(pnpm, 'licenses', 'list', '--prod', '--json')
    # The runtime dependency walk can include unbundled TypeScript peers.
    used = {item['name'] + '@' + v for items in prod.values() for item in items
            if not item['name'].startswith(('@types/', '@typescript/', 'typescript'))
            for v in item['versions']}
    require(used and used <= installed.keys() and 'react@19.3.1' in used
            and '@xyflow/react@12.12.1' in used, 'Unexpected production dependency tree')
    return installed, used


def platform_license(key, integrity, prior, lookup):
    name, version = key.rsplit('@', 1)
    # fsevents is Darwin-only. Keep the exception exact and the ledger checks below.
    require(name == 'fsevents' or name.startswith(OPTIONAL),
            f'Missing npm package {key}, run pnpm install --frozen-lockfile')
    if not lookup:
        require(key in prior and prior[key]['integrity'] == integrity,
                f'Need a reviewed registry declaration for {key}, see --lookup')
        return prior[key]['license']
    url = f'https://registry.npmjs.org/{urllib.parse.quote(name, safe="@")}/{version}'
    with urllib.request.urlopen(url, timeout=30) as response:
        obj = json.load(response)
    require((obj['name'], obj['version'], obj['dist']['integrity']) == (name, version, integrity),
            f'Registry identity mismatch for {key}')
    return obj.get('license')


def license_files(folder):
    return sorted(p for p in folder.iterdir() if p.is_file()
                  and re.match(r'^(?:(?:un)?licen[sc]e|copying|notice|thirdparty(?:notice)?)(?:[._-]|$)',
                               p.name, re.I))


def supplements():
    files = {}
    for name, data in json.loads(text(EXTRA / 'sources.json')).items():
        file = EXTRA / name
        require(file.parent == EXTRA and data['url'].startswith('https://')
                and sha(file.read_bytes()) == data['sha256'], f'Supplement changed: {name}')
        files[name] = file
    return files


def supplemental_files(name, folders, extra):
    # Several workspace-published crates declare their license in Cargo.toml
    # but omit the shared upstream license document from the crate tarball.
    if name.startswith('objc2') or name in {'dispatch2', 'block2'}:
        return [extra['objc2.txt']]
    if name.startswith('webview2-com'):
        return [extra['webview2-com.txt']]
    if name == 'selectors':
        return [folders['cssparser'] / 'LICENSE']
    if name in {'r-efi', 'cesu8'}:
        return [folders['tao'] / 'LICENSE']  # Apache option
    if name == 'libappindicator-sys':
        return license_files(folders['libappindicator'])
    alias = {'ndk-sys': 'ndk', 'dlopen2_derive': 'dlopen2',
             'winapi-x86_64-pc-windows-gnu': 'winapi-i686-pc-windows-gnu'}
    key = alias.get(name, name) + '.txt'
    require(key in extra, f'No license file found for {name}')
    return [extra[key]]


def cargo_packages(version):
    packages = tomllib.loads(text(ROOT / 'Cargo.lock'))['package']
    checks = {(p['name'], p['version']): p['checksum'] for p in packages if 'source' in p}
    metadata = command_json('cargo', 'metadata', '--locked', '--format-version', '1')
    local = set(metadata['workspace_members'])
    records = []
    for p in metadata['packages']:
        name, v = p['name'], p['version']
        if p['id'] in local:
            require(v == version and p['license'] == 'MIT' and p['publish'] == [],
                    f'Workspace version or license mismatch: {name}')
            continue
        require(p['source'] == CRATES and (name, v) in checks, f'Review Cargo source {name}')
        folder = Path(p['manifest_path']).parent
        crate = folder.parents[2] / 'cache' / folder.parent.name / f'{name}-{v}.crate'
        digest = checks.pop((name, v))
        require(crate.is_file() and sha(crate.read_bytes()) == digest, f'Invalid crate {name} {v}')
        records.append((name, v, p['license'], digest, folder, crate))
    require(records and not checks, f'Cargo packages not inspected: {list(checks)}')
    return sorted(records)

def audit(refresh=False, lookup=False, make_sources=False):
    version = verify_project()
    cargo = cargo_packages(version)
    folders = {name: folder for name, _, _, _, folder, _ in cargo}
    extra = supplements()
    npm = npm_lock()
    installed, used = npm_installed()
    require(installed.keys() <= npm.keys(), 'Unexpected installed npm package, check frozen install')
    ledger = json.loads(text(INDEX)) if INDEX.exists() else {}
    prior = {x['name'] + '@' + x['version']: x for x in ledger.get('packages', [])
             if x['registry'] == 'npm'}
    records = []
    sections = defaultdict(set)
    source_links = []
    archives = []
    counts = defaultdict(int)

    def add(registry, name, v, declared, digest, files):
        label = f'{registry} {name} {v}'
        require(declared in REVIEWED, f'Unreviewed declaration {label}: {declared}')
        if registry == 'cargo' or name + '@' + v in used:
            require(files, f'No notice found for {label}')
        for path in files:
            body = text(path).strip()
            require(body, f'Empty notice in {label}')
            sections[body].add(label)
        records.append(dict(registry=registry, name=name, version=v, license=declared,
                            integrity=digest, notices=bool(files)))
        counts[registry] += 1

    for name, v, declared, digest, folder, crate in cargo:
        files = license_files(folder) or supplemental_files(name, folders, extra)
        add('cargo', name, v, declared, 'sha256-' + digest, files)
        if declared == 'MPL-2.0':
            source_links.append(f'{name} {v}  https://static.crates.io/crates/{name}/{crate.name}\n'
                                f'  SHA-256 {digest}')
            archives.append(crate)
    for key, digest in sorted(npm.items()):
        name, v = key.rsplit('@', 1)
        if key in installed:
            declared, folder = installed[key]
        else:
            declared = platform_license(key, digest, prior, lookup)
        files = license_files(folder) if key in used else []
        add('npm', name, v, declared, digest, files)

    for arch, digest in WEBVIEW_LIB.items():
        path = folders['webview2-com-sys'] / arch / 'WebView2LoaderStatic.lib'
        require(sha(path.read_bytes()) == digest, f'Review Microsoft WebView2 SDK ({arch})')
    for key in ['LICENSE', 'NOTICE']:
        sections[text(extra['WebView2-' + key + '.txt']).strip()].add(
            f'Microsoft.Web.WebView2 1.0.3800.47 • {key}.txt (Windows loader)')
    # The upstream objc2 license identifies the terms by URL only.
    sections['MIT License\n\n' + text(ROOT / 'LICENSE').split('\n\n', 2)[2].strip()].add(
        'objc2 family and block2 • MIT terms referenced by the upstream license document')
    toolchain = tomllib.loads(text(ROOT / 'rust-toolchain.toml'))['toolchain']['channel']
    require(toolchain == '1.99.1'
            and sha(RUST_COPYRIGHT.read_bytes()) ==
            '5647be074c8edf7339fd863055923a8fc80bc5610a8d4661ec3b767b9d392c27',
            'Update standard library attribution for the selected toolchain')
    header = f"""Literature Thoughtboard {version} — third-party notices

These terms apply to their respective components. The project MIT license is
provided separately. This file conservatively covers the Cargo lock (including
build tools and other targets), JavaScript production dependencies excluding
type-only packages, and the Microsoft WebView2 SDK loader. The complete locked
inventory, including JavaScript development tools, is in third-party/inventory.json
in the source tree. An entry here does not imply inclusion in every binary.
Upstream grants with alternatives retain those alternatives. For r-efi and
cesu8, the Apache-2.0 option is used. The license documents of components with
multiple applicable terms are reproduced below. Identical texts are grouped.

Rust {toolchain} standard library: see RUST-COPYRIGHT.html shipped alongside this file.
SQLite (bundled via libsqlite3-sys): https://sqlite.org/copyright.html
Windows loader: https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47
The independently installed Microsoft Edge WebView2 Runtime has its own terms.
React Flow was patched to defer resize updates. The changes are distributed
in patches/@xyflow__react@12.12.1.patch in the source tree.

Source code for unmodified Mozilla Public License 2.0 components
The source for each listed version is available under the MPL 2.0 at these
addresses. scripts/licenses.py --sources also collects the locked archives.

""" + '\n'.join(source_links)
    lines = [header]
    for body, labels in sorted(sections.items(), key=lambda pair: (sorted(pair[1]), pair[0])):
        lines.extend(['=' * 76, '\n'.join(sorted(labels)), body])
    notice = ('\n\n'.join(lines) + '\n').encode()
    info = dict(format=1, version=version, rust=toolchain, notices_sha256=sha(notice),
                packages=records)
    for path, result in [(INDEX, (json.dumps(info, indent=2, ensure_ascii=False) + '\n').encode()),
                         (NOTICES, notice)]:
        if refresh:
            path.write_bytes(result)
        else:
            require(path.is_file() and path.read_bytes() == result,
                    f'{path.name} differs. Review dependency/notice changes, then use --refresh')
    if make_sources:
        path = ROOT / '.build/legal/MPL-SOURCES.zip'
        require(path.resolve() == path and not path.is_symlink(), 'Refusing a linked output path')
        path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(path, 'w') as out:
            for source in archives + [NOTICES]:
                entry = zipfile.ZipInfo(source.name, (2026, 12, 15, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                out.writestr(entry, source.read_bytes())
    print(json.dumps(dict(verified=len(records), cargo=counts['cargo'], npm=counts['npm'],
                          npm_installed=len(installed), npm_production_notices=len(used),
                          mpl_sources=len(archives), notice_groups=len(sections),
                          notices_sha256=sha(notice))))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh', action='store_true', help='write ledger and notices after review')
    parser.add_argument('--lookup', action='store_true',
                        help='use npm registry metadata for missing optional platform packages')
    parser.add_argument('--sources', action='store_true', help='stage exact unmodified MPL crates')
    options = parser.parse_args()
    require(not options.lookup or options.refresh, '--lookup requires --refresh')
    audit(options.refresh, options.lookup, options.sources)
