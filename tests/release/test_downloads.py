"""Offline tests. No API calls, real organizations or external credentials."""
import json
import re
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import downloads  # noqa: E402


class DownloadsTests(unittest.TestCase):
    def setUp(self):
        self.repo = 'fixture/repo'
        tag = 'v' + downloads.VERSION
        base = f'https://github.com/{self.repo}/releases'
        self.info = {
            'draft': False, 'prerelease': True, 'published_at': 'test', 'tag_name': tag,
            'html_url': f'{base}/tag/{tag}',
            'assets': [{'name': f, 'size': 11, 'state': 'uploaded',
                        'browser_download_url': f'{base}/download/{tag}/{f}'}
                       for f in [*downloads.PLATFORMS.values(), 'SHA256SUMS']],
        }

    def test_entrypoints_and_candidate(self):
        for lang, name in downloads.PAGES.items():
            page = (downloads.DOCS / name).read_text(encoding='utf-8')
            root = ROOT / ('README.md' if lang == 'en' else 'README.zh-CN.md')
            home = root.read_text(encoding='utf-8')
            self.assertIn(f'thoughtboard-download-{lang}.svg)](docs/public/{name})', home)
            self.assertEqual(page.count('[!['), 3)
            if '/releases/download/' not in page:
                self.assertEqual(page, downloads.render(lang, {}))
                self.assertNotIn('https://', page)
            else:
                # While a new version is being tested, keep the last public links live.
                release = re.search(r'\((https://github\.com/[^)]+/releases)/tag/v(\d+\.\d+\.\d+)\)', page)
                self.assertIsNotNone(release)
                base, version = release.groups()
                self.assertIn(release[0], home)
                self.assertLessEqual(tuple(map(int, version.split('.'))),
                                     tuple(map(int, downloads.VERSION.split('.'))))
                targets = re.findall(r'\)\]\(([^)]+)\)', page)
                links = re.findall(r'\((https://github\.com/[^)]+/releases/download/[^)]+)\)', home)
                self.assertTrue(links)
                self.assertEqual(links, [url for url in targets if url.startswith('https://')])
                for url in links:
                    self.assertTrue(url.startswith(f'{base}/download/v{version}/literature-thoughtboard-{version}-'))

    def test_readme_links_follow_release_and_approved_platforms(self):
        template = 'Before\n<!-- downloads:start -->\nold\n<!-- downloads:end -->\nAfter\n'
        for lang in downloads.PAGES:
            for platforms in (['macos'], ['windows'], ['macos', 'windows']):
                links = downloads.published(self.repo, self.info, platforms)
                home = downloads.update_readme(template, lang, links)
                self.assertEqual(downloads.update_readme(home, lang, links), home)
                self.assertEqual(home.replace(home.splitlines()[2], 'old'), template)
                self.assertEqual(re.findall(r'\]\(([^)]+)\)', home),
                                 [links['page']] + [links[p] for p in ('macos', 'macos', 'windows')
                                                    if p in platforms])
                label = '预发布版' if lang == 'zh' else 'Pre-release'
                self.assertIn(label, home)
                stable = downloads.published(self.repo, dict(self.info, prerelease=False), platforms)
                self.assertNotIn(label, downloads.update_readme(home, lang, stable))

    def test_refuse_to_overwrite_unexpected_readme_content(self):
        links = downloads.published(self.repo, self.info, ['windows'])
        block = '<!-- downloads:start -->\nold\n<!-- downloads:end -->'
        for text in ['no markers', block * 2, block.replace('old', 'old\nnotes'),
                     block.replace('downloads:end', 'missing')]:
            with self.assertRaises(ValueError):
                downloads.update_readme(text, 'en', links)

    def test_explicit_approval_single_dmg_and_exe(self):
        both = downloads.published(self.repo, self.info, ['macos', 'windows'])
        mac = downloads.published(self.repo, self.info, ['macos'])
        for lang in downloads.PAGES:
            pending = downloads.render(lang, mac)
            self.assertNotIn(both['windows'], pending)
            self.assertIn('](#windows)', pending)
            page = downloads.render(lang, both)
            self.assertEqual(re.findall(r'\)\]\(([^)]+)\)', page),
                             [both['macos'], both['macos'], both['windows']])
            self.assertIn(both['page'], page)
            self.assertNotIn(both['checksums'], page)
            self.assertIn('预发布版' if lang == 'zh' else 'Pre-release', page)

    def test_downloads_ask_readers_to_confirm_the_official_source(self):
        links = downloads.published(self.repo, self.info, ['macos', 'windows'])
        for lang, guide in [('zh', 'QUICKSTART.md'), ('en', 'GUIDE.en.md')]:
            readme = ROOT / ('README.zh-CN.md' if lang == 'zh' else 'README.md')
            texts = [readme.read_text(encoding='utf-8'),
                     (downloads.DOCS / guide).read_text(encoding='utf-8'),
                     downloads.render(lang, {}), downloads.render(lang, links)]
            for text in texts:
                self.assertIn('GitHub Releases', text)
                self.assertNotRegex(text, r'(?i)SHA-?256|Get-FileHash|shasum|checksum')
            for text in texts[1:]:
                self.assertIn('不要关闭系统保护' if lang == 'zh' else 'Keep Windows protections enabled', text)

    def test_refuse_bad_release_or_missing_assets(self):
        for fields in [{'draft': True}, {'published_at': None}, {'tag_name': 'v0.0.0'},
                       {'assets': self.info['assets'][:2]}, {'assets': self.info['assets'][1:]},
                       {'assets': self.info['assets'] * 2}]:
            with self.assertRaises(ValueError):
                downloads.published(self.repo, dict(self.info, **fields), ['macos'])
        for fields in [{'state': 'pending'}, {'size': 0}, {'browser_download_url': 'https://invalid.test'}]:
            info = json.loads(json.dumps(self.info))
            info['assets'][1].update(fields)
            with self.assertRaises(ValueError):
                downloads.published(self.repo, info, ['windows'])
        for invalid in ['a/b/c', '../repo', 'https://invalid.test', 'a/b?param']:
            with self.assertRaises(ValueError):
                downloads.check_repo(invalid)
