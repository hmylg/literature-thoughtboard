"""Only synthetic files inside disposable repositories. Run with unittest discovery."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import release
import licenses
import package


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / 'source 中文'
        self.root.mkdir()
        override = patch.object(release, 'ROOT', self.root)
        override.start()
        self.addCleanup(override.stop)
        self.git('init', '-q')
        self.git('config', 'core.autocrlf', 'false')
        excludes = self.root.parent / 'empty-excludes'
        excludes.touch()
        self.git('config', 'core.excludesfile', excludes.as_posix())
        for name in ['.gitignore', '.gitattributes']:
            shutil.copyfile(ROOT / name, self.root / name)

    def git(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        return subprocess.check_output(['git', *args], cwd=self.root, env=env)

    def write(self, name, value):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value)
        return path

    def test_ignore_rules_and_forced_private_entries(self):
        hidden = ['.local-data/test.sqlite-wal', 'papers/synthetic.pdf', '.env.local',
                  'docs/notes.md', 'research.key', 'docs/public/extra.db',
                  'apps/desktop/src/tmp.log', 'examples/personal.thoughtpack',
                  'user-data/notes.txt', 'scripts/client.jsonl',
                  'examples/fixtures/private.png', 'notes/unreviewed.md',
                  'apps/desktop/src-tauri/binaries/test.exe', 'third-party/new.pdf']
        for name in hidden:
            self.write(name, b'synthetic')
        self.write(release.DEMO, b'synthetic')
        self.git('add', '.')
        seen = set(self.git('ls-files').decode().splitlines())
        self.assertEqual(seen, {'.gitignore', '.gitattributes', release.DEMO})
        self.assertEqual(set(release.visible_files()), seen)
        self.git('add', '-f', 'docs/public/extra.db')
        with self.assertRaises(release.Rejected):
            release.read_index()
        with self.assertRaises(release.Rejected):
            release.working_files()

    def test_partial_stage_reads_index_and_hides_values(self):
        token = b'ghp_' + b'Z' * 36
        path = self.write('apps/desktop/src/sample.ts', b'// mock\n' + token + b'\n')
        self.git('add', '.')
        path.write_bytes(b'// innocent working tree\n')
        name = 'apps/desktop/src/sample.ts'
        release.check_text(name, path.read_bytes())
        with self.assertRaises(release.Rejected) as failure:
            release.check_text(name, release.read_index()[name])
        self.assertNotIn(token.decode(), str(failure.exception))
        self.assertIn('line 2', str(failure.exception))

    def test_reject_unexpected_content(self):
        for data in [b'%PDF-' + b'1.7', b'SQLite format 3' + bytes(2), bytes([0x81]),
                     b'----' + b'-BEGIN PRIVATE KEY-----',
                     b'export pass' + b'word="dummy-example-value"',
                     b'/' + b'Users/' + b'Example/private/file',
                     b'C:' + bytes([92]) + b'Users' + bytes([92]) + b'Example' + bytes([92]) + b'test',
                     b'https://' + b'user:test.invalid@invalid.example']:
            with self.subTest(value_type=len(data)), self.assertRaises(release.Rejected):
                release.check_text('docs/public/note.md', data)
        for path in ['../notes.txt', 'examples/paper.PDF', '.env', '/absolute', 'mock/.git/config',
                     'C:/folder/docs', 'apps/src/secret.P12', 'docs//text.md']:
            with self.subTest(path=path), self.assertRaises(release.Rejected):
                release.check_name(path)

    @unittest.skipIf(os.name == 'nt', 'Windows symlink permission varies')
    def test_symbolic_link_never_followed(self):
        target = self.write('private.md', b'not distributable')
        (self.root / 'README.md').symlink_to(target)
        with self.assertRaises(release.Rejected):
            release.working_files()
        self.git('add', '.')
        with self.assertRaises(release.Rejected):
            release.read_index()

    def test_index_and_manifest_reject_unreviewed_assets_and_sources(self):
        files = {k: b'fixture\n' for k in release.REQUIRED}
        for name in (*release.SAMPLES, release.FIGURE):
            files[name] = (ROOT / name).read_bytes()
        files['package.json'] = b'{"version":"0.0.0"}\n'
        files['third-party/inventory.json'] = json.dumps({
            'notices_sha256': release.sha(files['THIRD_PARTY_NOTICES.txt'])}).encode()
        files[release.MANIFEST] = json.dumps({
            'files': sorted(files), 'assets': {n: release.sha(files[n])
                                               for n in (*release.SAMPLES, release.FIGURE)}}).encode()
        release.verify(files)
        for path in ('docs/public/notes.md', *release.SAMPLES, release.FIGURE, 'THIRD_PARTY_NOTICES.txt'):
            with self.subTest(path=path), self.assertRaises(release.Rejected):
                release.verify({**files, path: b'private'})
        outputs = [self.root.parent / name for name in ('first', 'second')]
        for folder in outputs:
            with contextlib.redirect_stdout(io.StringIO()):
                release.package(files, folder)
        with self.assertRaises(release.Rejected):
            release.package(files, outputs[0])
        zips = [next(d.glob('*.zip')) for d in outputs]
        self.assertEqual(zips[0].read_bytes(), zips[1].read_bytes())
        with zipfile.ZipFile(zips[0]) as z:
            self.assertEqual(len(z.namelist()), len(files))
        self.assertIn(hashlib.sha256(zips[0].read_bytes()).hexdigest(),
                      (outputs[0] / 'SHA256SUMS').read_text())

    def test_missing_darwin_only_fsevents_still_requires_a_reviewed_digest(self):
        record, = [p for p in json.loads(licenses.INDEX.read_bytes())['packages']
                   if p['registry'] == 'npm' and p['name'] == 'fsevents']
        key = 'fsevents@' + record['version']
        lock = licenses.text(licenses.ROOT / 'pnpm-lock.yaml')
        packages, snapshots = lock.split('\nsnapshots:\n')
        self.assertIn('    os: [darwin]', packages.split('  ' + key + ':\n')[1].split('\n\n')[0])
        self.assertIn('  ' + key + ':\n    optional: true', snapshots)
        digest = licenses.npm_lock()[key]
        self.assertEqual(licenses.platform_license(key, digest, {key: record}, False), 'MIT')
        for name, prior in [(key, {}), (key, {key: dict(record, integrity='other')}),
                            ('fsevents-extra@1', {'fsevents-extra@1': record})]:
            with self.assertRaises(SystemExit):
                licenses.platform_license(name, digest, prior, False)

    def test_unreviewed_dependencies_fail_closed(self):
        key = '@rolldown/binding-win32-x64-msvc@0.0.0'
        for old in ({}, {key: dict(integrity='previous', license='MIT')}):
            with self.assertRaises(SystemExit):
                licenses.platform_license(key, 'new', old, False)
        self.assertNotIn('MIT AND unknown', licenses.REVIEWED)
        self.assertNotIn('GPL-3.0-only', licenses.REVIEWED)
        bad = "lockfileVersion: '9.0'\npackages:\n  invalid@1:\n    resolution: {tarball: x}\nsnapshots:\n"
        with patch.object(licenses, 'text', return_value=bad), self.assertRaises(SystemExit):
            licenses.npm_lock()

    def test_nsis_verifies_the_exact_bundled_executable(self):
        generic = b'prefix__TAURI_BUNDLE_TYPE_VAR_UNKsuffix'
        installed = b'prefix__TAURI_BUNDLE_TYPE_VAR_NSSsuffix'
        path = self.write('program.exe', generic)
        expected = release.sha(installed)
        self.assertEqual(package.nsis_desktop_digest(path), expected)
        self.assertEqual(path.read_bytes(), generic)
        path.write_bytes(installed)
        self.assertEqual(package.nsis_desktop_digest(path), expected)
        path.write_bytes(generic + b'changed')
        self.assertNotEqual(package.nsis_desktop_digest(path), expected)
        for data in (generic + generic, b'unknown', generic.replace(b'UNK', b'MSI')):
            path.write_bytes(data)
            with self.assertRaises(RuntimeError):
                package.nsis_desktop_digest(path)

    def test_nsis_preserves_unicode_and_spaces_in_the_final_directory_option(self):
        self.assertEqual(
            package.nsis_command(r'C:\Build output\setup.exe', r'C:\Test\Program 示例'),
            r'"C:\Build output\setup.exe" /S /D=C:\Test\Program 示例')

    def test_nsis_languages_replace_the_entire_default_table(self):
        root = ROOT / 'apps/desktop/src-tauri'
        config = json.loads((root / 'tauri.conf.json').read_bytes())
        nsis = config['bundle']['windows']['nsis']
        self.assertEqual(nsis['installMode'], 'currentUser')
        self.assertEqual(set(nsis['languages']), {'English', 'SimpChinese'})
        tables = []
        for lang in nsis['languages']:
            text = (root / nsis['customLanguageFiles'][lang]).read_text(encoding='utf-8')
            # The bundler adds a BOM. A second one breaks NSIS parsing.
            self.assertFalse(text.startswith('\ufeff'))
            rows = {}
            for line in text.splitlines():
                row = re.fullmatch(r'LangString (\w+) \$\{LANG_(\w+)\} "([^"]+)"', line)
                self.assertIsNotNone(row, line)
                key, locale, message = row.groups()
                self.assertEqual(locale, lang.upper())
                self.assertNotIn(key, rows)
                rows[key] = re.findall(r'\$\{\w+\}|\{\{\w+\}\}|\$\d', message)
            self.assertEqual(len(rows), 27)
            self.assertIn('deleteAppData', rows)
            self.assertEqual(rows['alreadyInstalledLong'], ['${PRODUCTNAME}', '${VERSION}'])
            self.assertEqual(rows['webview2DownloadError'], ['$0'])
            self.assertEqual(rows['webview2InstallError'], ['$1'])
            tables.append(rows)
        self.assertEqual(*tables)

    def test_windows_ci_starts_clean_then_protects_existing_data(self):
        # No executable runs. Only temporary marker files stand in for the library.
        library = self.root / 'thoughtboard/LiteratureThoughtboard/data'
        steps = []

        def command(exe, *args, **kwargs):
            if args == ('data-dir',):
                return json.dumps({'data_dir': str(library)}).encode()
            if args == ('/S',):
                steps.append('uninstall')
                return
            self.assertEqual(args[:2], ('--data-dir', library))
            if args[-1] == 'init-reading-demo':
                steps.append('seed')
                (library / 'assets').mkdir(parents=True)
                (library / 'data.sqlite').write_bytes(b'fixture')
                (library / 'assets/image').write_bytes(b'image')
                return
            self.assertEqual(args[-1], 'snapshot')
            return json.dumps({'data': {'cards': list(range(6))}}).encode()

        def registered():
            return bool(steps and steps[-1] in ('clean', 'returning'))

        env = dict(LOCALAPPDATA=str(self.root), GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted')
        with patch.dict(os.environ, env), patch.object(package, 'WINDOWS', True), \
                patch.object(package, 'windows_registered', side_effect=registered), \
                patch.object(package, 'run', side_effect=command), \
                patch.object(package.subprocess, 'run') as setup, \
                patch.object(package, 'verify_install') as probe, \
                patch.object(package, 'check_shortcuts') as shortcuts:
            setup.side_effect = lambda *a, **kw: steps.append('returning' if library.exists() else 'clean')
            args = (self.root / 'fixture.exe', self.root, {}, {})
            with patch.dict(os.environ, RUNNER_ENVIRONMENT='self-hosted'), self.assertRaises(RuntimeError):
                package.windows_install(*args)
            with patch.object(package, 'windows_registered', return_value=True), \
                    self.assertRaisesRegex(RuntimeError, 'uninstall entry already exists'):
                package.windows_install(*args)
            setup.assert_not_called()
            with contextlib.redirect_stdout(io.StringIO()):
                package.windows_install(*args)
            self.assertEqual(steps, ['clean', 'seed', 'uninstall', 'returning', 'returning', 'uninstall'])
            self.assertEqual(probe.call_count, 3)
            self.assertEqual([c.args[1] for c in shortcuts.call_args_list], [False, True, False, True, True, False])
            with self.assertRaisesRegex(RuntimeError, 'fresh default library'):
                package.windows_install(*args)
            self.assertEqual(setup.call_count, 3)

    def test_nsis_waits_for_unregistration_even_when_the_directory_is_gone(self):
        install = self.root / 'Program 示例'
        with patch.object(package, 'windows_registered', side_effect=[True, False]), \
                patch.object(package.time, 'sleep') as pause:
            package.wait_for_windows_uninstall(install)
            pause.assert_called_once()

        for registered in (True, False):
            if not registered:
                self.write('Program 示例/' + package.BIN, b'leftover')
            with self.subTest(registered=registered), \
                    patch.object(package, 'windows_registered', return_value=registered), \
                    patch.object(package.time, 'monotonic', side_effect=[0, 46]), \
                    self.assertRaisesRegex(RuntimeError, 'Uninstall did not finish'):
                package.wait_for_windows_uninstall(install)

    def test_shortcuts_need_both_links_to_the_installed_gui_and_clean_uninstall(self):
        target = self.write('安装 程序/' + package.BIN, b'GUI')
        other = self.write('安装 程序/' + package.MCP, b'MCP')
        links = dict(DesktopDirectory=str(target), Programs=str(target))
        with patch.object(package, 'run') as shell:
            shell.return_value = json.dumps(links, ensure_ascii=False).encode('utf-8')
            package.check_shortcuts(target.parent, True, {})
            self.assertEqual(shell.call_args.kwargs['env']['THOUGHTBOARD_SHORTCUT_NAME'],
                             'Literature Thoughtboard.lnk')
            with self.assertRaises(RuntimeError):
                package.check_shortcuts(target.parent, False, {})
            for broken in [dict(Programs=str(target)), dict(links, DesktopDirectory=str(other)), {}]:
                shell.return_value = json.dumps(broken).encode()
                with self.assertRaises(RuntimeError):
                    package.check_shortcuts(target.parent, True, {})
            package.check_shortcuts(target.parent, False, {})

    def test_shortcuts_reject_damaged_paths_and_a_different_install_with_the_same_name(self):
        target = self.write('Program 示例/' + package.BIN, b'GUI')
        other = self.write('Program backup/' + package.BIN, b'GUI')
        links = dict(DesktopDirectory=str(target), Programs=str(target))
        for folder in links:
            for wrong in (str(target).replace('示例', '??'), str(other), package.BIN, None):
                result = json.dumps({**links, folder: wrong}, ensure_ascii=False).encode('utf-8')
                with self.subTest(folder=folder, wrong=wrong), patch.object(package, 'run', return_value=result):
                    with self.assertRaisesRegex(RuntimeError, f'Incorrect shortcut target in {folder}'):
                        package.check_shortcuts(target.parent, True, {})

    def test_vite_outputs_keep_only_the_reviewed_public_files(self):
        approved = {'apps/desktop/public/guide/index.html': b'guide'}
        root = 'apps/desktop/dist/'
        guide = self.write(root + 'guide/index.html', b'guide')
        self.write(root + 'index.html', b'<main></main>')
        js = self.write(root + 'assets/index-abcd-123.js', b'const ok = true')
        with contextlib.redirect_stdout(io.StringIO()):
            release.check_frontend(approved)
        guide.write_bytes(b'local copy')
        with self.assertRaisesRegex(release.Rejected, 'Unreviewed public asset'):
            release.check_frontend(approved)
        guide.write_bytes(b'guide')
        js.write_bytes(b'/__test_bridge')
        with self.assertRaisesRegex(release.Rejected, 'test interface'):
            release.check_frontend(approved)
        js.write_bytes(b'const ok = true')
        self.write(root + 'guide/local-screenshot.png', b'private')
        with self.assertRaisesRegex(release.Rejected, 'Unreviewed file'):
            release.check_frontend(approved)


if __name__ == '__main__':
    unittest.main()
