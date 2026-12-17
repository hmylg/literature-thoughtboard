"""Check documentation against the public file list, even in a private checkout."""
from html.parser import HTMLParser
import json
from pathlib import Path
import posixpath
import re
import unittest
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = json.loads((ROOT / 'scripts/release-files.json').read_bytes())
FILES = set(MANIFEST['files'])


class Guide(HTMLParser):
    def __init__(self):
        super().__init__()
        self.anchors = []
        self.links = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if 'id' in attrs:
            self.anchors.append(attrs['id'])
        for attr in ('href', 'src'):
            if attr in attrs:
                self.links.append(attrs[attr])


class DocumentationTests(unittest.TestCase):
    def destination(self, source, href):
        uri = urlsplit(href)
        self.assertFalse(uri.scheme or uri.netloc or uri.path.startswith('/'), href)
        if not uri.path:
            return source, unquote(uri.fragment)
        path = posixpath.normpath(posixpath.join(posixpath.dirname(source), unquote(uri.path)))
        self.assertTrue(path in FILES or any(s.startswith(path + '/') for s in FILES),
                        f'{source} links to a missing public file or directory: {path}')
        return path, unquote(uri.fragment)

    def test_public_links_and_screenshots(self):
        images = set()
        for source in sorted(f for f in FILES if f.endswith('.md')):
            text = (ROOT / source).read_text(encoding='utf-8')
            # Validate both destinations in a clickable image [![alt](image)](link).
            text = re.sub(r'\[(!\[[^\]]+\]\([^)]+\))\]\(([^)]+)\)',
                          r'\1 [image link](\2)', text)
            for image, label, href in re.findall(r'(!?)\[([^\]]*)\]\(([^)]+)\)', text):
                if href.startswith('https://') and not image:
                    continue
                target, anchor = self.destination(source, href)
                if image:
                    self.assertTrue(label.strip(), f'Missing image description in {source}')
                    self.assertIn(target, MANIFEST['assets'])
                    images.add(target)
                if anchor:
                    doc = (ROOT / target).read_text(encoding='utf-8')
                    headings = re.findall(r'^#{1,6}\s+(.+)$', doc, re.M)
                    slugs = {re.sub(r'[^\w -]', '', h.lower()).replace(' ', '-') for h in headings}
                    self.assertIn(anchor, slugs, f'Broken heading in {source}: {href}')
        self.assertEqual(images, {f for f in FILES if f.startswith('docs/public/images/')})

    def test_bundled_guide_is_self_contained(self):
        linked = set()
        for page in ('index.html', 'en.html'):
            source = 'apps/desktop/public/guide/' + page
            linked.add(source)
            guide = Guide()
            guide.feed((ROOT / source).read_text(encoding='utf-8'))
            self.assertEqual(len(guide.anchors), len(set(guide.anchors)))
            for href in guide.links:
                target, anchor = self.destination(source, href)
                self.assertTrue(target.startswith('apps/desktop/public/guide/'))
                linked.add(target)
                if anchor:
                    self.assertEqual(target, source)
                    self.assertIn(anchor, guide.anchors)
        self.assertEqual(linked, {f for f in FILES if f.startswith('apps/desktop/public/guide/')})


if __name__ == '__main__':
    unittest.main()
