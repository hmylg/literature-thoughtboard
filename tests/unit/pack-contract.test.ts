import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { expect, test } from 'vitest';

// Read only the fixed synthetic fixture. No extraction or untrusted filenames.
const sample = JSON.parse(
  execFileSync(
    process.env.THOUGHTBOARD_TEST_PYTHON ||
      (process.platform === 'win32' ? 'python' : 'python3'),
    [
      '-c',
      `
import json, zipfile
with zipfile.ZipFile('examples/demo_workspace.thoughtpack') as z:
    print(json.dumps({n: json.loads(z.read(n)) for n in z.namelist() if n.endswith('.json')}))
`,
    ],
    { encoding: 'utf8' },
  ),
);
const manifest = sample['manifest.json'];
const ajv = new Ajv();
const validate = (file: string) =>
  ajv.compile(
    JSON.parse(readFileSync('schemas/' + file + '.schema.json', 'utf8')),
  );
const valid = validate('thoughtpack-manifest.v1');

test('the reviewed archive includes the complete 1.1 reading manifest and a valid board', () => {
  expect(valid(manifest), JSON.stringify(valid.errors)).toBe(true);
  expect(manifest.app_version).toBe(
    JSON.parse(readFileSync('package.json', 'utf8')).version,
  );
  expect(manifest.min_reader_version).toBe('0.1.0');
  expect(manifest.reading_anchor.board_id).toBeTruthy();
  expect(sample['data/boards.json']).toContainEqual(
    expect.objectContaining({
      id: manifest.reading_anchor.board_id,
      name: '差异吸波与裂纹',
    }),
  );
  expect(manifest.object_counts).toMatchObject({
    workspaces: 1,
    boards: 2,
    cards: 7,
    assets: 1,
    references: 3,
    regions: 2,
    edges: 5,
  });
});
test('reading anchors and project identifiers must agree with version and scope', () => {
  const legacy = { ...manifest, format_version: '1.0.0' };
  expect(valid(legacy)).toBe(false);
  delete legacy.reading_anchor;
  expect(valid(legacy)).toBe(true);
  expect(valid({ ...legacy, format_version: '1.1.0' })).toBe(false);
  const full = { ...legacy, scope: 'all' };
  expect(valid(full)).toBe(false);
  delete full.source_workspace_id;
  expect(valid(full)).toBe(true);
  expect(valid({ ...full, scope: 'workspace' })).toBe(false);
  for (const patch of [
    { object_counts: {} },
    { object_counts: { ...manifest.object_counts, other: 1 } },
    { external_files_included: true },
    { reading_anchor: { board_id: '' } },
    { min_reader_version: '0.1' },
    { integrity: { algorithm: 'sha1', file: 'checksums.sha256' } },
    { local_path: 'private' },
  ])
    expect(valid({ ...manifest, ...patch })).toBe(false);
});
test('both region paths follow the public geometry contract and share explicit members', () => {
  const geometry = validate('region-geometry.v1');
  const regions: { id: string; path: string; geometry_version: number }[] =
    sample['data/regions.json'];
  const members: { region_id: string; card_id: string; source: string }[] =
    sample['data/region_memberships.json'];
  for (const r of regions)
    expect(
      geometry({
        geometry_version: r.geometry_version,
        coordinate_system: 'board-world',
        path: r.path,
        fill_rule: 'evenodd',
      }),
    ).toBe(true);
  const ids = regions.map(
    (r) =>
      new Set(
        members
          .filter((m) => m.region_id === r.id && m.source !== 'manual_exclude')
          .map((m) => m.card_id),
      ),
  );
  expect([...ids[0]].filter((c) => ids[1].has(c))).toHaveLength(2);
  expect(
    geometry({
      geometry_version: 1,
      coordinate_system: 'board-world',
      path: '<svg/>',
      fill_rule: 'evenodd',
    }),
  ).toBe(false);
  const edges: { detail: string; bullets_json: string[] }[] =
    sample['data/edges.json'];
  expect(edges.every((e) => e.detail && e.bullets_json[0])).toBe(true);
  expect(new Set(edges.map((e) => e.detail)).size).toBe(5);
  const links: { role: string; note: string }[] =
    sample['data/card_references.json'];
  expect(links.every((r) => r.note)).toBe(true);
  expect(new Set(links.map((r) => r.role))).toEqual(
    new Set(['supports', 'opposes', 'contrast', 'question']),
  );
});
