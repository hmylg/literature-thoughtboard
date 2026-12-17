"""Build local unsigned Windows NSIS or ad-hoc macOS universal DMG candidates.

Runs native checks, never creates a GitHub release, signs with a personal key
or writes to an existing application directory. Needs Python 3.11+.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time

import licenses
import release

ROOT = release.ROOT
APP = 'Literature Thoughtboard'
UNIVERSAL = 'universal-apple-darwin'
WINDOWS = sys.platform == 'win32'
EXE = '.exe' if WINDOWS else ''
BIN = 'thoughtboard-desktop' + EXE
MCP = 'thoughtboard-mcp' + EXE
NOTICES = {'LICENSE.txt': ROOT / 'LICENSE',
           'THIRD_PARTY_NOTICES.txt': licenses.NOTICES,
           'RUST-COPYRIGHT.html': licenses.RUST_COPYRIGHT}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args, env=None, timeout=180, capture=False):
    return subprocess.run(args, cwd=ROOT, env=env, check=True, timeout=timeout,
                          stdout=subprocess.PIPE if capture else None).stdout


def digest(path):
    return release.sha(path.read_bytes())


def nsis_desktop_digest(path):
    # Tauri marks the installed copy as NSIS and restores the original
    # executable after bundling. Account only for that marker, never skip
    # verification of the rest of the executable (tauri-utils/platform.rs).
    data = path.read_bytes()
    generic = b'__TAURI_BUNDLE_TYPE_VAR_UNK'
    nsis = b'__TAURI_BUNDLE_TYPE_VAR_NSS'
    if generic in data:
        check(data.count(generic) == 1, 'Ambiguous Tauri bundle marker')
        data = data.replace(generic, nsis, 1)
    else:
        check(nsis in data, 'Expected a Tauri NSIS bundle marker')
    return release.sha(data)


def nsis_command(setup, install):
    # NSIS requires the /D= option to be last and unquoted, even when the
    # directory contains spaces. Pass a Windows command line without a shell.
    # Leave shortcuts enabled. The standard NSIS template creates the desktop
    # and Start menu links on silent installs and offers a checkbox in the UI.
    return subprocess.list2cmdline([str(setup), '/S']) + ' /D=' + str(install)


def check_shortcuts(install, present, env):
    # Resolve the current user's actual shell folders, including redirected desktops.
    # Read existing links through the Windows Shell. WScript.Shell can lose
    # characters outside the active code page in a path such as "Program 示例".
    command = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$shell = New-Object -ComObject Shell.Application
$found = @{}
foreach ($folder in 'DesktopDirectory', 'Programs') {
    $dir = [System.Environment]::GetFolderPath($folder)
    if (!$dir) { throw "Missing shell folder $folder" }
    $path = Join-Path $dir $env:THOUGHTBOARD_SHORTCUT_NAME
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        $item = $shell.NameSpace($dir).ParseName($env:THOUGHTBOARD_SHORTCUT_NAME)
        if (!$item -or !$item.IsLink) { throw "Invalid shortcut in $folder" }
        $found[$folder] = $item.GetLink.Path
    }
}
ConvertTo-Json -InputObject $found -Compress
"""
    result = run('powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command,
                 env=dict(env, THOUGHTBOARD_SHORTCUT_NAME=APP + '.lnk'), capture=True)
    found = json.loads(result)
    if not present:
        check(not found, f'Unexpected existing desktop or Start menu shortcut: {found!a}')
        return
    check(set(found) == {'DesktopDirectory', 'Programs'}, 'Expected desktop and Start menu shortcuts')
    expected = install / BIN
    for location, target in found.items():
        check(isinstance(target, str) and Path(target).is_absolute()
              and Path(target).is_file() and Path(target).samefile(expected),
              f'Incorrect shortcut target in {location}: expected {str(expected)!a}, got {target!a}')
    print('Verified desktop and Start menu shortcuts to the installed application.')


def environment(target_dir):
    env = os.environ.copy()
    for key in list(env):
        if key.startswith(('APPLE_', 'TAURI_SIGNING_', 'TAURI_BUNDLER_DMG_')) or key in {
                'VITE_TEST_BRIDGE', 'CARGO_BUILD_TARGET', 'THOUGHTBOARD_BUILD_UNIVERSAL',
                'THOUGHTBOARD_DATA_DIR', 'THOUGHTBOARD_SETUP_HOME', 'TAURI_ENV_TARGET_TRIPLE',
                'TAURI_CONFIG', 'RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS'}:
            env.pop(key)
    env['CARGO_TARGET_DIR'] = str(target_dir)
    # Avoid embedding private build and package-cache paths in panic strings.
    mappings = [(Path.home(), '/builder'), (ROOT, '/project'),
                (Path(env.get('CARGO_HOME', Path.home() / '.cargo')), '/cargo'),
                (Path(env.get('RUSTUP_HOME', Path.home() / '.rustup')), '/toolchain'),
                (target_dir, '/target')]
    flags = [f'--remap-path-prefix={source.resolve()}={to}' for source, to in mappings]
    env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(flags)
    if not WINDOWS:
        env['THOUGHTBOARD_BUILD_UNIVERSAL'] = '1'
    return env


def inspect_executables(folder):
    for binary in [folder / BIN, folder / MCP]:
        check(binary.is_file(), f'Missing executable {binary.name}')
        data = binary.read_bytes()
        for entry in [str(ROOT), str(Path.home()), '/Users/', '__test_bridge']:
            # The frontend must not have the browser acceptance bridge enabled.
            for codec in ('utf-8', 'utf-16le'):
                check(entry.encode(codec) not in data, f'Private path or test marker in {binary.name}')
        if WINDOWS:
            check(not any(dll in data.lower() for dll in [b'libunwind.dll', b'libgcc_s_seh-1.dll']),
                  'Expected a native MSVC build')
        else:
            archs = run('lipo', '-archs', binary, capture=True).split()
            check(set(archs) == {b'arm64', b'x86_64'}, f'Incomplete universal binary: {binary.name}')


def verify_install(bin_dir, resources, scratch, env):
    inspect_executables(bin_dir)
    for name, src in NOTICES.items():
        check(digest(resources / name) == digest(src), f'Missing or modified notice: {name}')
    guard = dict(env, THOUGHTBOARD_SETUP_HOME=str(scratch / 'unused-settings'),
                 THOUGHTBOARD_DATA_DIR=str(scratch / 'unused-data'))
    if not WINDOWS:
        guard['CFFIXED_USER_HOME'] = str(scratch / 'ephemeral-home')
        Path(guard['CFFIXED_USER_HOME']).mkdir(exist_ok=True)
        info = plistlib.loads((bin_dir.parent / 'Info.plist').read_bytes())
        check(info.get('LSRequiresNativeExecution') is True, 'Native execution is required')
        for lang in ('en', 'zh-Hans'):
            names = (resources / (lang + '.lproj') / 'InfoPlist.strings').read_text(encoding='utf-8')
            check('文献工作板' in names and APP in names, 'Missing bilingual Finder name')
        result = json.loads(run(bin_dir / BIN, '--check-install', env=guard, timeout=85, capture=True))
        check(result['ok'] and result['archive_folder_verified'] and result['practice_verified'],
              'Missing verification receipt')
        # A translated shell may also report x86_64. Ask the kernel for hardware support.
        arm = subprocess.run(['sysctl', '-n', 'hw.optional.arm64'], capture_output=True,
                             text=True, check=False).stdout.strip() == '1'
        check(result['architecture'] == ('aarch64' if arm else 'x86_64'),
              'Installed application did not run natively')
        print('Verified installed app on', result['architecture'], flush=True)
    else:
        # A Windows GUI executable may have no attached stdout.
        run(bin_dir / BIN, '--check-install', env=guard, timeout=85)
    run(bin_dir / BIN, '--check-window', env=guard, timeout=85)
    for key in ['THOUGHTBOARD_SETUP_HOME', 'THOUGHTBOARD_DATA_DIR']:
        check(not Path(guard[key]).exists(), 'Smoke test used a persistent path')
    run('node', 'scripts/mcp-workflow-smoke.mjs', bin_dir / MCP, env=guard)


def mac_dmg(app, target, scratch, env):
    source = scratch / 'image'
    source.mkdir()
    staged = source / app.name
    run('ditto', '--norsrc', '--noextattr', app, staged)
    (source / 'Applications').symlink_to('/Applications', target_is_directory=True)
    # Seal the copy, from inner component outwards. No signing credentials.
    for path in [staged / 'Contents/MacOS' / MCP, staged]:
        run('codesign', '--force', '--sign', '-', '--timestamp=none', path)
    run('codesign', '--verify', '--deep', '--strict', staged)
    modern = int(platform.mac_ver()[0].split('.')[0]) >= 27
    if modern:
        run('diskutil', 'image', 'create', 'from', '--format', 'UDZO', '--volumeName', APP,
            source, target)
    else:
        run('hdiutil', 'create', '-format', 'UDZO', '-volname', APP, '-srcfolder', source, target)
    run('hdiutil', 'verify', target)
    mount = scratch / 'mounted'
    mount.mkdir()
    if modern:
        run('diskutil', 'image', 'attach', '--readOnly', '--nobrowse', '--mountPoint', mount, target)
    else:
        run('hdiutil', 'attach', target, '-nobrowse', '-readonly', '-mountpoint', mount)
    installed = scratch / 'Applications 示例' / app.name
    try:
        check((mount / 'Applications').readlink() == Path('/Applications'), 'Bad Applications link')
        installed.parent.mkdir()
        run('ditto', mount / app.name, installed)
    finally:
        if modern:
            run('diskutil', 'eject', mount)
        else:
            run('hdiutil', 'detach', mount)
    run('codesign', '--verify', '--deep', '--strict', '--verbose=2', installed)
    verify_install(installed / 'Contents/MacOS', installed / 'Contents/Resources', scratch, env)
    for path in [BIN, MCP]:
        check(digest(staged / 'Contents/MacOS' / path) ==
              digest(installed / 'Contents/MacOS' / path), f'Install mismatch: {path}')
    print('Verified ad-hoc universal DMG, detached volume and tested the installed copy.')


def windows_registered():
    import winreg
    key = rf'Software\Microsoft\Windows\CurrentVersion\Uninstall\{APP}'
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key):
            return True
    except FileNotFoundError:
        return False


def wait_for_windows_uninstall(install):
    # The NSIS child removes the files first, then the links, then the
    # current-user uninstall key. Directory removal alone is too early.
    deadline = time.monotonic() + 45
    while True:
        try:
            files = any(install.iterdir())
        except FileNotFoundError:
            files = False
        registered = windows_registered()
        if not files and not registered:
            return
        check(time.monotonic() < deadline,
              f'Uninstall did not finish (files={files}, registered={registered})')
        time.sleep(0.25)


def windows_install(setup, scratch, env, expected_binaries):
    # NSIS registers an uninstaller under the current user. Never install or
    # uninstall on a developer machine as part of a local package build.
    check(WINDOWS and os.environ.get('GITHUB_ACTIONS') == 'true'
          and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted',
          'Automatic NSIS lifecycle checks require a disposable GitHub-hosted Windows runner')
    check(not (Path(os.environ['LOCALAPPDATA']) / APP).exists(), 'An installation already exists')
    check(not windows_registered(), 'An uninstall entry already exists')
    # Pass the long path to NSIS even when TEMP uses an 8.3 alias. The
    # uninstaller compares shortcut targets to its own install path as text.
    install = scratch.resolve(strict=True) / 'Program 示例'
    check(not install.exists(), 'Choose an unused NSIS CI path')
    cli = ROOT / 'target/debug/thoughtboard-cli.exe'
    # On this disposable runner, use the application's actual default directory.
    # A separately named temp library would miss regressions in uninstall cleanup.
    library = Path(json.loads(run(cli, 'data-dir', env=env, capture=True))['data_dir'])
    expected = Path(os.environ['LOCALAPPDATA']) / 'thoughtboard/LiteratureThoughtboard/data'
    check(library == expected and not library.exists(), 'Expected a fresh default library')

    def snapshot():
        check((library / 'data.sqlite').is_file(), 'Missing local database')
        state = json.loads(run(cli, '--data-dir', library, 'snapshot', env=env, capture=True))
        assets = {p.relative_to(library): digest(p)
                  for p in (library / 'assets').rglob('*') if p.is_file()}
        check(len(state['data']['cards']) == 6 and len(assets) == 1, 'Missing preservation sentinel')
        return state, assets

    def install_and_check(step):
        print('Checking NSIS', step, flush=True)
        subprocess.run(nsis_command(setup, install), executable=setup, shell=False,
                       cwd=ROOT, env=env, check=True, timeout=360)
        check(windows_registered(), 'Missing current-user uninstall entry')
        for name, expected_hash in expected_binaries.items():
            check(digest(install / name) == expected_hash, f'Installed executable mismatch: {name}')
        check_shortcuts(install, True, env)
        verify_install(install, install, scratch, env)

    def uninstall_and_check(before):
        run(install / 'uninstall.exe', '/S', env=env)
        wait_for_windows_uninstall(install)
        check_shortcuts(install, False, env)
        check(snapshot() == before, 'Uninstall changed existing data')

    # Install before creating any data. Both probes use their own disposable
    # libraries. Then keep the same default library across removal and setup.
    check_shortcuts(install, False, env)
    install_and_check('first install without a library')
    check(not library.exists(), 'Setup or a probe wrote to the default library')
    run(cli, '--data-dir', library, 'init-reading-demo', env=env, capture=True)
    before = snapshot()
    uninstall_and_check(before)
    for step in ('install with an existing library', 'same-version reinstall'):
        install_and_check(step)
        check(snapshot() == before, 'Installation changed existing data')
    uninstall_and_check(before)
    print('Verified clean install, returning user, reinstall, uninstall and data preservation.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / '.build/distribution',
                        help='new output directory (never overwrite an earlier package)')
    parser.add_argument('--windows-ci-install', action='store_true', help='hosted Windows CI only')
    args = parser.parse_args()
    check(sys.platform in ('darwin', 'win32'), 'Use a Windows or macOS build host')
    check(not args.windows_ci_install or WINDOWS, 'Windows installation requested on another OS')
    out = args.output.absolute()
    check(not out.exists() and not out.is_symlink(), 'Choose a new output directory with --output')
    version = licenses.verify_project()
    files = release.working_files()
    release.verify(files)
    licenses.audit(make_sources=True)
    host = next(line.split(': ', 1)[1] for line in run('rustc', '-vV', capture=True).decode().splitlines()
                if line.startswith('host: '))
    if WINDOWS:
        check(host == 'x86_64-pc-windows-msvc', 'Use the x64 MSVC Rust toolchain')
    else:
        check(host in {'aarch64-apple-darwin', 'x86_64-apple-darwin'}, 'Use a native macOS toolchain')
    target_dir = Path(os.environ.get('CARGO_TARGET_DIR', ROOT / 'target')).resolve()
    env = environment(target_dir)
    debug_server = ROOT / 'target/debug' / MCP
    cli = ROOT / 'target/debug' / ('thoughtboard-cli' + EXE)
    check(debug_server.is_file() and cli.is_file(), 'Build the debug CLI and MCP test binaries first')
    debug_digest = digest(debug_server)
    pnpm = shutil.which('pnpm')
    check(pnpm, 'Install pnpm first')
    args_build = ['--bundles', 'nsis'] if WINDOWS else ['--target', UNIVERSAL, '--bundles', 'app']
    run(pnpm, '--dir', 'apps/desktop', 'tauri', 'build', '--ci', *args_build, '--', '--locked',
        env=env, timeout=3600)
    release.check_frontend(files)
    check(digest(debug_server) == debug_digest, 'Release build replaced the debug agent')
    binaries = ROOT / 'apps/desktop/src-tauri/binaries'
    server = binaries / ('thoughtboard-mcp-' + (host if WINDOWS else UNIVERSAL) + EXE)
    folder = (target_dir if WINDOWS else target_dir / UNIVERSAL) / 'release'
    with tempfile.TemporaryDirectory(prefix='thoughtboard-package-') as temp:
        scratch = Path(temp)
        if WINDOWS:
            inspect_executables(folder)
            check(digest(server) == digest(folder / MCP), 'Release agent mismatch')
            installer = folder / 'bundle/nsis' / f'{APP}_{version}_x64-setup.exe'
            check(installer.is_file(), 'Expected NSIS installer not found')
            output = scratch / f'literature-thoughtboard-{version}-windows-x64-setup.exe'
            shutil.copyfile(installer, output)
            if args.windows_ci_install:
                windows_install(output, scratch, env, {
                    BIN: nsis_desktop_digest(folder / BIN), MCP: digest(folder / MCP)})
        else:
            app = folder / 'bundle/macos' / (APP + '.app')
            check(digest(server) == digest(app / 'Contents/MacOS' / MCP), 'Bundled agent mismatch')
            output = scratch / f'literature-thoughtboard-{version}-macos-universal.dmg'
            mac_dmg(app, output, scratch, env)
        out.mkdir(parents=True)
        artifacts = [output, ROOT / '.build/legal/MPL-SOURCES.zip']
        for path in artifacts:
            shutil.copyfile(path, out / path.name)
            check(digest(out / path.name) == digest(path), 'Distribution copy mismatch')
        sums = ''.join(f'{digest(p)}  {p.name}\n' for p in artifacts)
        (out / 'SHA256SUMS').write_bytes(sums.encode())
        print(sums, end='')


if __name__ == '__main__':
    main()
