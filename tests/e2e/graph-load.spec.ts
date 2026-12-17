// Original scale target. Report actual samples, with correctness assertions
// independent of machine speed. Nothing is read from the user's library.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { Snapshot } from '../../apps/desktop/src/types';

const fixture = process.env.THOUGHTBOARD_GRAPH_FIXTURE;
const hash = '3672912990c4512a1a0f2c7c9422ff1536393ff09e5d6eebfb980818be26727f';
if (fixture) {
  test('M6 · open, zoom, drag and edit an illustrated 200-card graph', async ({
    page,
  }, info) => {
    test.setTimeout(150_000);
    const root = mkdtempSync(join(tmpdir(), 'thoughtboard-graph-'));
    const cli = (args: string[], input?: string) =>
      execFileSync(
        resolve(
          'target/debug/thoughtboard-cli' +
            (process.platform === 'win32' ? '.exe' : ''),
        ),
        ['--data-dir', root, ...args],
        {
          input,
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, THOUGHTBOARD_SETUP_HOME: join(root, 'home') },
        },
      );
    const read = (): Snapshot['data'] => JSON.parse(cli(['snapshot'])).data;
    const paint = () =>
      page.evaluate(
        () =>
          new Promise<void>((ready) =>
            requestAnimationFrame(() => requestAnimationFrame(() => ready())),
          ),
      );
    const stats: Record<string, number> = {};
    try {
      const restore = performance.now();
      cli(['restore-pack', resolve(fixture), '--sha256', hash]);
      stats.restoreMs = performance.now() - restore;
      const before = read();
      expect(before.references).toHaveLength(100);
      expect(before.cards).toHaveLength(200);
      expect(before.edges).toHaveLength(100);
      expect(before.regions).toHaveLength(30);
      expect(before.memberships).toHaveLength(120);
      const original = before.cards.find((c) => c.x === 36 && c.y === 36)!;
      const current = () => read().cards.find((c) => c.id === original.id)!;
      await page.route('**/__test_bridge', async (route) => {
        const body = cli(['bridge'], route.request().postData()!);
        await route.fulfill({ body, contentType: 'application/json' });
      });
      await page.setViewportSize({ width: 1440, height: 960 });
      const card = page.locator(`[data-card-id="${original.id}"]`);
      const started = performance.now();
      await page.goto('/');
      await expect(page.locator('[data-card-id]')).toHaveCount(200, {
        timeout: 45000,
      });
      await expect(card.locator('.card-image img[src]')).toBeVisible({
        timeout: 15000,
      });
      await paint();
      stats.openMs = performance.now() - started;
      const zoomTo = async (zoom: number) => {
        await page
          .getByRole('button', { name: '缩放比例', exact: true })
          .click();
        const t = performance.now();
        await page
          .getByRole('menuitem', { name: `${zoom}%`, exact: true })
          .click();
        await expect(
          page.getByRole('button', { name: '缩放比例', exact: true }),
        ).toHaveText(`${zoom}%`);
        await paint();
        stats['zoom' + zoom + 'Ms'] = performance.now() - t;
      };
      await zoomTo(50);
      await zoomTo(100);
      const header = card.locator('.drag-handle').first();
      const box = (await header.boundingBox())!;
      await page.mouse.move(box.x + box.width - 20, box.y + 20);
      const drag = performance.now();
      await page.mouse.down();
      await page.mouse.move(box.x + box.width + 12, box.y + 41, { steps: 5 });
      await page.mouse.up();
      await paint();
      stats.dragPaintMs = performance.now() - drag;
      await expect
        .poll(() => current().x, { timeout: 10000 })
        .toBeGreaterThan(original.x + 12);
      stats.dragCommittedMs = performance.now() - drag;
      const editor = card.getByRole('textbox', { name: '思想卡正文' });
      await editor.locator('p').first().click();
      await expect(editor).toBeFocused();
      await page.keyboard.press('Home');
      const key = performance.now();
      await page.keyboard.insertText('回归标记');
      await paint();
      stats.textPaintMs = performance.now() - key;
      await expect(editor).toContainText('回归标记');
      await expect
        .poll(() => current().plain_text, { timeout: 15000 })
        .toContain('回归标记');
      stats.textCommittedMs = performance.now() - key;
      await expect(card.locator('.card-image img[src]')).toBeVisible();
      const after = read();
      expect(after.memberships).toEqual(before.memberships);
      expect(after.edges).toEqual(before.edges);
      expect(after.cards).toHaveLength(200);
      expect(JSON.stringify(current().content_json)).toContain('thought-image');
      await page.reload();
      await expect(editor).toContainText('回归标记', { timeout: 30000 });
      const report = JSON.stringify({
        runtime: 'Playwright + debug CLI',
        browser: info.project.name,
        workload: '100 refs, 200 illustrated cards, 100 edges, 30 regions',
        ...stats,
      });
      console.log(report);
      await info.attach('graph-load.json', {
        body: report,
        contentType: 'application/json',
      });
    } finally {
      try {
        await page.close();
      } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
}
