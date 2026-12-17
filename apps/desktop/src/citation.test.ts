import { describe, expect, it } from 'vitest';
import { shortCitation, shortTitle } from './citation';
import type { Reference } from './types';

const ref = (over: Partial<Reference>): Reference => ({
  id: 'r',
  revision: 1,
  title: '',
  authors: [],
  year: null,
  doi: '',
  publication_date: '',
  venue: '',
  url: '',
  notes: '',
  tags: [],
  raw_citation: '',
  metadata_status: 'unverified',
  metadata_source: '',
  parse_confidence: null,
  ...over,
});

describe('shortCitation', () => {
  it('abbreviates an English title, multiple authors and keeps the year', () => {
    expect(
      shortCitation(
        ref({
          title: 'Comparing Magnetic Resonance Methods for Rock Fracture',
          authors: [
            { family: 'Li', given: 'Wei' },
            { family: 'Chen', given: 'Yu' },
          ],
          year: 2013,
        }),
      ),
    ).toBe('Comparing Magnetic…; Li…; 2013');
  });
  it('cuts Chinese titles by characters and omits missing parts', () => {
    expect(
      shortCitation(
        ref({
          title: '非均匀加热与局部温度梯度',
          authors: [{ family: '研究者', given: '示例' }],
        }),
      ),
    ).toBe('非均匀加热与局部…; 研究者');
  });
  it('keeps short titles whole', () => {
    expect(shortTitle('Rock physics')).toBe('Rock physics');
    expect(shortTitle('相界应力')).toBe('相界应力');
    expect(shortTitle('  ')).toBe('无标题');
  });
});
