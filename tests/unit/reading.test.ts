import { describe, it, expect } from 'vitest';
import {
  contentBounds,
  readingViewport,
  workspaceLabel,
} from '../../apps/desktop/src/reading';
import {
  doiKey,
  linkText,
  matchesReference,
  sourceIndex,
} from '../../apps/desktop/src/citation';
import type { Reference } from '../../apps/desktop/src/types';
const paper = {
  id: 'p',
  revision: 1,
  title: '实验与模型',
  authors: [
    { family: '张', given: '宁' },
    { family: 'Chen', given: 'Kai' },
  ],
  year: 2024,
  tags: ['误差审计'],
  notes: '单位换算待查',
  doi: '10.1234/example',
  venue: 'Test',
  publication_date: '',
  raw_citation: '',
  metadata_source: 'manual',
  metadata_status: 'unverified',
  parse_confidence: null,
  url: '',
} satisfies Reference;
describe('research reading', () => {
  const far = { x: 4200, y: -1900, width: 320, height: 260 };
  it('frames a distant board independently of the world origin', () => {
    const right = { ...far, x: 4650 };
    expect(contentBounds([far, right])).toEqual({ ...far, width: 770 });
    const v = readingViewport([far, right], 560, 420);
    expect(v.zoom).toBeLessThan(1);
    expect(v.zoom).toBeGreaterThanOrEqual(0.25);
    expect(v.x + v.zoom * far.x).toBeGreaterThan(0);
    expect(v.x + v.zoom * (right.x + right.width)).toBeLessThan(560);
    expect(v.y + v.zoom * (far.y + 130)).toBeCloseTo(210);
  });
  it('keeps a valid center across window sizes and leaves an empty board alone', () => {
    const saved = { cx: 4300, cy: -1700, zoom: 1.5 };
    for (const boxes of [[], [far]]) {
      expect(readingViewport(boxes, 800, 600, saved)).toEqual({
        x: 400 - saved.cx * saved.zoom,
        y: 300 - saved.cy * saved.zoom,
        zoom: 1.5,
      });
    }
    expect(readingViewport([{ ...far, x: 120, y: 150 }], 800, 600)).toEqual({
      x: 0,
      y: 0,
      zoom: 1,
    });
  });
  it('recovers a stale blank view even when the midpoint between groups is empty at 25%', () => {
    const other = { ...far, x: -12000 };
    const v = readingViewport([other, far], 800, 600, {
      cx: 0,
      cy: 0,
      zoom: 0.5,
    });
    expect(v.zoom).toBe(0.5);
    expect(v.x + v.zoom * (far.x + 160)).toBeCloseTo(400);
    expect(v.y + v.zoom * (far.y + 130)).toBeCloseTo(300);
  });
  it('recognizes DOI URLs, manual prefixes and case without treating blank as a DOI', () => {
    for (const v of [
      'doi: 10.1234/Example',
      'HTTPS://DX.DOI.ORG/10.1234/example',
      ' 10.1234/EXAMPLE ',
    ])
      expect(doiKey(v)).toBe(paper.doi);
    expect(doiKey(null)).toBe('');
    expect(doiKey('doi:  ')).toBe('');
  });
  it('can recover metadata in either author order and from notes', () => {
    for (const q of [
      '张宁',
      'Kai Chen',
      'Chen Kai',
      'https://doi.org/10.1234/EXAMPLE',
      '误差审计',
      '单位换算',
      '模型',
      '2024',
    ])
      expect(matchesReference(paper, q)).toBe(true);
    expect(matchesReference(paper, '第 13 页')).toBe(false);
  });
  it('keeps per-card annotations, custom role text and locator separate', () => {
    const source = {
      card_id: 'c1',
      reference_id: 'p',
      role: 'opposes',
      note: '图 3b',
      source_locator_id: '第 17 页',
    };
    const { byCard, byRef } = sourceIndex(
      [paper],
      [source, { ...source, card_id: 'c2', role: '实验对比', note: '附录' }],
    );
    expect(byRef.get('p')).toHaveLength(2);
    expect(linkText(byCard.get('c1')![0].source)).toBe(
      '反证 · 第 17 页 · 图 3b',
    );
    expect(linkText(byCard.get('c2')![0].source)).toBe(
      '实验对比 · 第 17 页 · 附录',
    );
  });
  it('disambiguates even matching suffixes in the authorization list', () => {
    const rows = [
      { name: '同名', workspace_id: 'aa123456' },
      { name: '同名', workspace_id: 'bb123456' },
      { name: '独立', workspace_id: 'cc123456' },
    ];
    expect(workspaceLabel(rows, rows[0])).not.toBe(
      workspaceLabel(rows, rows[1]),
    );
    expect(workspaceLabel(rows, rows[2])).toBe('独立');
  });
});
