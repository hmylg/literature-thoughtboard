// Opt in with a SHA-pinned 200-card synthetic fixture (scripts/demo.py --load).
// Browser + debug CLI timings include child process startup, unlike native IPC.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { Snapshot } from '../../apps/desktop/src/types';

const fixture = process.env.THOUGHTBOARD_READING_FIXTURE;
const approved = [
  'b1ddd3c49f4cbf7924fb5a0698bfaf973a4bc8e4f2a19c54017f608f9c4c95fb',
  'e0297571c8392898193eb3020f1daadbb3524b915cf1fa832d991297396c6e74',
  '9e42a0fd8f97dafc38bd886379acdfa8218ee5bd741f3ce8cf5d513dede66d39',
];
const binary = resolve(
  'target/debug/thoughtboard-cli' +
    (process.platform === 'win32' ? '.exe' : ''),
);

if (fixture) {
  const hash = createHash('sha256').update(readFileSync(fixture)).digest('hex');
  if (!approved.includes(hash))
    throw Error('Expected the 200-card synthetic fixture');
  for (const [count, refs] of [
    [6, 3],
    [200, 3],
    [200, 200],
    [1000, 3],
  ]) {
    test(`Reading load · ${count} cards · ${refs} papers`, async ({
      page,
    }, info) => {
      test.setTimeout(240_000);
      const dir = mkdtempSync(join(tmpdir(), 'thoughtboard-load-'));
      const cli = (args: string[], input?: string) =>
        execFileSync(binary, ['--data-dir', dir, ...args], {
          input,
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, THOUGHTBOARD_SETUP_HOME: join(dir, 'home') },
        });
      const read = (): Snapshot['data'] => JSON.parse(cli(['snapshot'])).data;
      const write = (action: object) =>
        JSON.parse(
          cli(
            ['bridge'],
            JSON.stringify({
              command: 'execute',
              args: { command: { command_id: randomUUID(), action } },
            }),
          ),
        ).data;
      try {
        if (count === 6) cli(['init-reading-demo']);
        else
          for (let i = 0; i < count / 200; i++)
            cli(['restore-pack', resolve(fixture), '--sha256', hash]);
        if (refs === 200) {
          const initial = read();
          const fields = Object.fromEntries(
            Object.entries(initial.references[0]).filter(
              ([k]) => k !== 'id' && k !== 'revision',
            ),
          );
          for (let i = 0; i < 197; i++) {
            const r = write({
              kind: 'put_reference',
              id: null,
              expected_revision: null,
              reference: {
                ...fields,
                title: `虚构论文 ${i + 1} · 对照研究 / Interface heating under cyclic loads`,
                metadata_source: 'manual',
                doi: `10.0000/example.${i}`,
                year: 2000 + (i % 27),
                notes: '仅用于负载测试',
                tags: ['实测', '待复核'],
              },
              include_board_id: initial.boards[0].id,
            });
            const c = initial.cards[i];
            write({
              kind: 'set_card_references',
              card_id: c.id,
              expected_revision: c.revision,
              reference_ids: [r.id],
            });
          }
        }
        const before = read();
        expect(before.cards).toHaveLength(count);
        expect(before.references).toHaveLength(refs);
        const segments: { command: string; ms: number }[] = [];
        await page.route('**/__test_bridge', async (route) => {
          const input = route.request().postData()!;
          const { command } = JSON.parse(input);
          const start = performance.now();
          const body = cli(['bridge'], input);
          segments.push({ command, ms: performance.now() - start });
          await route.fulfill({ body, contentType: 'application/json' });
        });
        await page.setViewportSize({ width: 2160, height: 900 });
        await page.addInitScript(() =>
          localStorage.setItem(
            'thoughtboard.appearance.v1',
            JSON.stringify({ scale: 125, weight: 'medium' }),
          ),
        );
        await page.goto('/');
        const size = Math.min(200, count);
        await expect(page.locator('.react-flow__node')).toHaveCount(size);
        const find: number[] = [],
          add: number[] = [];
        for (let i = 0; i < 7; i++) {
          find.push(
            await page.evaluate(async () => {
              const t = performance.now();
              document
                .querySelector<HTMLButtonElement>('[aria-label="查找"]')!
                .click();
              await new Promise(requestAnimationFrame);
              await new Promise(requestAnimationFrame);
              return performance.now() - t;
            }),
          );
          await page.locator('dialog button').first().click();
          await expect(page.locator('dialog')).toHaveCount(0);
        }
        segments.length = 0;
        for (let i = 0; i < 8; i++) {
          add.push(
            await page.evaluate(
              async (n) => {
                const t = performance.now();
                Array.from(
                  document.querySelectorAll<HTMLButtonElement>(
                    '.board-tools button',
                  ),
                )
                  .find((b) => b.textContent?.includes('思想卡'))!
                  .click();
                while (
                  document.querySelectorAll('.react-flow__node').length !== n ||
                  document.querySelector('.save-status')?.textContent !==
                    '已保存'
                ) {
                  if (performance.now() - t > 15000)
                    throw Error('Card was not saved');
                  await new Promise(requestAnimationFrame);
                }
                await new Promise(requestAnimationFrame);
                return performance.now() - t;
              },
              size + i + 1,
            ),
          );
        }
        const ids = new Set(before.cards.map((c) => c.id));
        const after = read();
        const added = after.cards.filter((c) => !ids.has(c.id));
        expect(after.cards).toHaveLength(count + 8);
        expect(new Set(added.map((c) => [c.x, c.y].join(','))).size).toBe(8);
        expect(new Set(added.map((c) => c.board_id)).size).toBe(1);
        expect(
          segments.filter((s) => s.command === 'card_history'),
        ).toHaveLength(8);
        // Store raw samples and use correctness assertions instead of a machine-dependent timing gate.
        const median = (a: number[]) => {
          const s = [...a].sort((x, y) => x - y);
          return (
            (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) /
            2
          );
        };
        const stats = {
          runtime: 'Playwright + debug CLI',
          platform: process.platform,
          count,
          refs,
          findMedianMs: median(find),
          addMedianMs: median(add),
        };
        console.log(JSON.stringify(stats));
        await info.attach('reading-load.json', {
          body: JSON.stringify({ ...stats, find, add, segments }),
          contentType: 'application/json',
        });
      } finally {
        try {
          await page.close();
        } finally {
          rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
        }
      }
    });
  }
}
