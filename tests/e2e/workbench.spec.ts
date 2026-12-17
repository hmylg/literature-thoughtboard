import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  mkdtemp,
  rm,
  readFile,
  mkdir,
  copyFile,
  chmod,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
// The independent client speaks JSON-RPC over a real child process's stdio.
// @ts-expect-error JavaScript test utility has no public declaration file.
import { mcpClient, configuredClient } from '../../scripts/mcp-client.mjs';
import type { Snapshot } from '../../apps/desktop/src/types';
const evidenceDir =
  process.env.THOUGHTBOARD_EVIDENCE_DIR ?? 'test-results/evidence';
let dataDir: string;
let runtimeDir: string;
let binary = resolve(
  `target/debug/thoughtboard-cli${process.platform === 'win32' ? '.exe' : ''}`,
);
let mcpExecutable = resolve(
  `target/debug/thoughtboard-mcp${process.platform === 'win32' ? '.exe' : ''}`,
);
test.beforeAll(async () => {
  // Keep the CLI and its adjacent MCP component fixed throughout acceptance.
  // Concurrent local builds may replace target/debug binaries while tests run.
  runtimeDir = await mkdtemp(join(tmpdir(), 'thoughtboard-e2e-runtime-'));
  const cli = join(
    runtimeDir,
    `thoughtboard-cli${process.platform === 'win32' ? '.exe' : ''}`,
  );
  const mcp = join(
    runtimeDir,
    `thoughtboard-mcp${process.platform === 'win32' ? '.exe' : ''}`,
  );
  await Promise.all([copyFile(binary, cli), copyFile(mcpExecutable, mcp)]);
  await Promise.all([chmod(cli, 0o755), chmod(mcp, 0o755)]);
  binary = cli;
  mcpExecutable = mcp;
  const [cliBytes, mcpBytes] = await Promise.all([
    readFile(cli),
    readFile(mcp),
  ]);
  process.stdout.write(
    JSON.stringify({
      kind: 'isolated-test-runtime',
      cli_sha256: createHash('sha256').update(cliBytes).digest('hex'),
      mcp_sha256: createHash('sha256').update(mcpBytes).digest('hex'),
    }) + '\n',
  );
});
test.afterAll(async () => {
  if (runtimeDir)
    await rm(runtimeDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});
function bridge(command: string, args = {}) {
  const result = spawnSync(binary, ['--data-dir', dataDir, 'bridge'], {
    input: JSON.stringify({ command, args }),
    encoding: 'utf8',
    // One-click setup writes user-level client files; never the real home.
    env: { ...process.env, THOUGHTBOARD_SETUP_HOME: join(dataDir, 'home') },
  });
  return {
    status: result.status === 0 ? 200 : 409,
    body: result.stdout.trim(),
  };
}
// Secondary actions live in the top bar "更多操作" menu, zoom presets in the
// zoom group and card actions in each card's "卡片操作" menu.
async function more(page: Page, name: string) {
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
// Clicking a region title only selects it; editing opens from its ··· menu.
async function openRegion(page: Page, id: string) {
  await page.locator(`[data-region-title="${id}"]`).click();
  await page.getByRole('button', { name: '区域操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑区域' }).click();
}
// The region panel folds members and shape tools; unfold a group before use.
async function panelGroup(page: Page, name: '外观' | '成员' | '修改形状') {
  const head = page.locator('.panel-group-head', { hasText: name });
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
}
async function zoomTo(page: Page, name: string) {
  await page.getByRole('button', { name: '缩放比例', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
async function cardMenu(card: Locator, name: string) {
  await card.getByRole('button', { name: '卡片操作', exact: true }).click();
  await card.page().getByRole('menuitem', { name, exact: true }).click();
}
function snapshot(): Snapshot {
  return JSON.parse(bridge('get_snapshot').body);
}
function domain(action: Record<string, unknown>) {
  const r = bridge('execute', {
    command: { command_id: randomUUID(), action },
  });
  expect(r.status, r.body).toBe(200);
  return JSON.parse(r.body);
}
test('M3 detached paint is rejected and the title rectangle stays inside the actual contour', async ({
  page,
}) => {
  const r = snapshot().data.regions[0],
    before = snapshot();
  await openRegion(page, r.id);
  const panel = page.getByRole('complementary', { name: '区域管理' });
  await panelGroup(page, '修改形状');
  await panel.getByRole('button', { name: '圆刷', exact: true }).click();
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.click(canvas.x + 740, canvas.y + 700);
  await expect(page.getByRole('alert')).toContainText('区域必须保持连通');
  expect(snapshot().data.regions[0].path).toBe(r.path);
  expect(snapshot().data.history.version).toBe(before.data.history.version);
  await panelGroup(page, '修改形状');
  await panel.getByRole('button', { name: '选择', exact: true }).click();
  const inside = await page
    .locator(`[data-region-title="${r.id}"]`)
    .evaluate((label, id) => {
      const path = document.querySelector(
        `[data-region-id="${id}"]`,
      ) as SVGGeometryElement;
      const b = label.getBoundingClientRect(),
        matrix = path.getScreenCTM()!.inverse();
      return [
        [b.left, b.top],
        [b.right, b.top],
        [b.left, b.bottom],
        [b.right, b.bottom],
      ].every(([x, y]) =>
        path.isPointInFill(new DOMPoint(x, y).matrixTransform(matrix)),
      );
    }, r.id);
  expect(inside).toBe(true);
});
test.beforeEach(async ({ page }, info) => {
  dataDir = await mkdtemp(join(tmpdir(), 'thoughtboard-e2e-'));
  if (process.platform === 'darwin' && info.tags.includes('@windows-wheel')) {
    // Both the app and React Flow read the platform before binding listeners.
    // Preserve trusted browser input and exercise the non-Mac branch locally.
    await page.addInitScript(() => {
      Object.defineProperties(navigator, {
        platform: { value: 'Win32' },
        userAgent: { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        userAgentData: { value: { platform: 'Windows' } },
      });
    });
  }
  await page.route('**/__test_bridge', async (route) => {
    const { command, args } = route.request().postDataJSON();
    const result = bridge(command, args);
    await route.fulfill({ ...result, contentType: 'application/json' });
  });
  // Exercise the shipped first-run flow separately. Earlier editing tests use
  // an intentionally smaller fixture with well-known card identifiers.
  if (info.tags.includes('@first-run')) {
    await page.goto('/');
    return;
  }
  expect(bridge('seed_demo').status).toBe(200);
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: '温度场的差异' }),
  ).toBeVisible();
});
test.afterEach(async ({ page }) => {
  await page.close();
  await rm(dataDir, { recursive: true, force: true });
});

test('M3 copy preview, cross-workspace clone, independent inline edit and grouped undo survive reload', async ({
  page,
}) => {
  const initial = snapshot(),
    region = initial.data.regions[0];
  domain({
    kind: 'set_region_members',
    id: region.id,
    expected_revision: region.revision,
    include_ids: initial.data.cards.map((c) => c.id),
    exclude_ids: [],
  });
  const target = domain({
    kind: 'create_workspace',
    name: '独立验证空间',
  }).data;
  await page.reload();
  await openRegion(page, region.id);
  await page.getByRole('button', { name: '复制区域和卡片' }).click();
  const dialog = page.getByRole('dialog', { name: '复制区域和卡片' });
  await expect(dialog.getByLabel('复制预览')).toContainText('2 张思想卡');
  await dialog.getByLabel('复制到工作空间').selectOption(target.id);
  await page.screenshot({ path: join(evidenceDir, 'm4-copy-preview.png') });
  await dialog.getByRole('button', { name: '复制并前往' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('工作空间', { exact: true })).toHaveValue(
    target.id,
  );
  await expect(page.locator('[data-card-id]')).toHaveCount(2);
  const copies = snapshot().data.cards.filter(
    (c) => c.board_id === target.board_id,
  );
  expect(
    copies.every((c) => !initial.data.cards.some((old) => old.id === c.id)),
  ).toBe(true);
  expect(
    snapshot().data.edges.filter((e) => e.board_id === target.board_id),
  ).toHaveLength(1);
  const title = page
    .getByRole('textbox', { name: '思想卡标题', exact: true })
    .first();
  await title.fill('副本中的新假设');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect
    .poll(
      () =>
        snapshot().data.cards.find((c) => c.id === initial.data.cards[0].id)
          ?.title,
    )
    .toBe(initial.data.cards[0].title);
  await page.reload();
  await expect(
    page.getByRole('textbox', { name: '思想卡标题', exact: true }).first(),
  ).toHaveText('副本中的新假设');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect
    .poll(
      () =>
        snapshot().data.cards.filter((c) => c.title === '副本中的新假设')
          .length,
    )
    .toBe(0);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(2);
  // Lexical also inserts a spacer img for line breaks in WebKit.
  await expect(page.locator('[data-card-id] .card-image img')).toHaveCount(1);
  await page.screenshot({ path: join(evidenceDir, 'm4-independent-copy.png') });
});

test('M3 four-side handles and independent arrow flags persist with real drag connection', async ({
  page,
}) => {
  await page.getByRole('button', { name: '连线', exact: true }).click();
  const nodes = page.locator('.react-flow__node');
  await expect(nodes.first().locator('.react-flow__handle')).toHaveCount(4);
  const a = (await nodes.first().locator('[data-handleid=top]').boundingBox())!;
  const b = (await nodes
    .nth(1)
    .locator('[data-handleid=bottom]')
    .boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 });
  await page.mouse.up();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('起点连接位置')).toHaveValue('top');
  await expect(dialog.getByLabel('终点连接位置')).toHaveValue('bottom');
  await dialog.getByLabel('起点显示箭头').check();
  await dialog.getByLabel('终点显示箭头').check();
  await dialog.getByLabel('关系要点', { exact: true }).fill('双向联系');
  await page.screenshot({ path: join(evidenceDir, 'm4-edge-options.png') });
  await dialog.getByRole('button', { name: '保存连线' }).click();
  await expect.poll(() => snapshot().data.edges.length).toBe(2);
  const edge = snapshot().data.edges.find((e) => e.bullets[0] === '双向联系')!;
  const path = page.locator(`[data-id="${edge.id}"] .react-flow__edge-path`);
  await expect(path).toHaveAttribute('marker-start', /url/);
  await expect(path).toHaveAttribute('marker-end', /url/);
  await page.reload();
  await page.getByRole('button', { name: '连线', exact: true }).click();
  await page
    .getByRole('complementary', { name: '连线管理' })
    .getByRole('button', { name: /双向联系/ })
    .click();
  await expect(dialog.getByLabel('起点显示箭头')).toBeChecked();
  await expect(dialog.getByLabel('终点显示箭头')).toBeChecked();
  await dialog.getByLabel('起点显示箭头').uncheck();
  await dialog.getByLabel('终点显示箭头').uncheck();
  await dialog.getByRole('button', { name: '保存连线' }).click();
  await expect(path).not.toHaveAttribute('marker-start', /url/);
  await expect(path).not.toHaveAttribute('marker-end', /url/);
});

test('M3 inline heading uses durable history and success toast leaves after one second', async ({
  page,
}) => {
  const card = page.locator('[data-card-id]').first(),
    title = card.getByRole('textbox', { name: '思想卡标题', exact: true });
  await title.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card.locator('.editor-tools')).not.toBeVisible();
  await title.fill('沉浸式标题编辑');
  await card.getByLabel('卡片标题字号').selectOption('24');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect
    .poll(() => snapshot().data.cards[0].title)
    .toBe('沉浸式标题编辑');
  await title.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.history-toast')).toBeVisible();
  await expect(page.locator('.history-toast')).toHaveCount(0, {
    timeout: 2200,
  });
  await expect(title).toHaveText('温度场的差异');
  await more(page, '操作历史');
  const list = page.getByRole('region', { name: '操作历史列表' });
  await expect(list).toContainText('已撤销');
  await page.screenshot({ path: join(evidenceDir, 'm4-history.png') });
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(title).toHaveText('沉浸式标题编辑');
  await page.reload();
  await expect(title).toHaveText('沉浸式标题编辑');
  await expect(card.locator('.title-content span').first()).toHaveCSS(
    'font-size',
    '24px',
  );
});
test('caret stays in place when typing resumes after each autosave', async ({
  page,
}) => {
  const card = page.locator('[data-card-id]').first(),
    editor = card.getByRole('textbox', { name: '思想卡正文' });
  await editor.locator('p').first().click();
  await page.keyboard.press('ControlOrMeta+End');
  for (const [index, chunk] of ['甲', '乙', '丙'].entries()) {
    await page.keyboard.type(chunk);
    // Wait past the autosave debounce so the saved snapshot flows back.
    await expect.poll(() => snapshot().data.history.undo_count).toBe(index + 1);
  }
  await expect
    .poll(() => snapshot().data.cards[0].plain_text)
    .toContain('甲乙丙');
});
test('text, file image, clipboard image, resize and drag persist across reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const card = page.locator('[data-card-id]').first(),
    editor = card.getByRole('textbox', { name: '思想卡正文' });
  await editor.locator('p').first().click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('Persistent observation');
  await expect
    .poll(() => snapshot().data.cards[0].plain_text)
    .toContain('Persistent observation');
  await card
    .locator('input[type=file]')
    .setInputFiles('examples/fixtures/thermal-demo.png');
  await expect(card.locator('.card-image img')).toHaveCount(2);
  const bytes = [...(await readFile('examples/fixtures/thermal-demo.png'))];
  await editor.evaluate((element, data) => {
    const clipboard = new DataTransfer();
    clipboard.items.add(
      new File([new Uint8Array(data)], 'clipboard.png', { type: 'image/png' }),
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: clipboard,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, bytes);
  await expect(card.locator('.card-image img')).toHaveCount(3);
  await expect
    .poll(
      () =>
        JSON.stringify(snapshot().data.cards[0].content_json).match(
          /thought-image/g,
        )?.length,
    )
    .toBe(3);
  const header = card.locator('.drag-handle');
  const box = (await header.boundingBox())!;
  await page.mouse.move(box.x + box.width - 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 30, box.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => snapshot().data.cards[0].x).toBeGreaterThan(120);
  const moved = (await page
    .locator('.react-flow__node')
    .first()
    .boundingBox())!;
  const canvasBox = (await page.locator('.canvas').boundingBox())!;
  expect(snapshot().data.cards[0].x).toBeCloseTo(moved.x - canvasBox.x, 0);
  const handle = page
    .locator('.react-flow__node')
    .first()
    .locator('.react-flow__resize-control.bottom.right.handle');
  const resize = (await handle.boundingBox())!;
  await page.mouse.move(resize.x + 2, resize.y + 2);
  await page.mouse.down();
  await page.mouse.move(resize.x + 62, resize.y + 42, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => snapshot().data.cards[0].width).toBeGreaterThan(350);
  await page.reload();
  await expect(
    page.locator('[data-card-id]').first().locator('.card-image img'),
  ).toHaveCount(3);
  await expect(
    page.getByText('Persistent observation', { exact: false }).first(),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
for (const zoom of [0.5, 1, 1.16, 2])
  test(`SVG and nodes align with pan at zoom ${zoom}; pointer paints the correct world coordinate`, async ({
    page,
  }) => {
    await zoomTo(page, `${Math.round(zoom * 100)}%`);
    const canvas = (await page.locator('.canvas').boundingBox())!;
    // Pan the actual React Flow pane in a clear bottom-left part of the canvas.
    await page.mouse.move(canvas.x + 30, canvas.y + canvas.height - 70);
    await page.mouse.down();
    // Zoom presets use the center. At 200% pan further right to expose
    // the same world point (200, 250) as the smaller scales.
    await page.mouse.move(
      canvas.x + (zoom === 2 ? 330 : 67),
      canvas.y + canvas.height - 43,
      {
        steps: 6,
      },
    );
    await page.mouse.up();
    const transform = await page
      .locator('.region-layer g')
      .getAttribute('transform');
    const values = transform!.match(/[-\d.]+/g)!.map(Number);
    const [panX, panY] = values;
    const nodeBox = (await page
      .locator('.react-flow__node')
      .first()
      .boundingBox())!;
    expect(nodeBox.x - canvas.x).toBeCloseTo(panX + 120 * zoom, 0);
    expect(nodeBox.y - canvas.y).toBeCloseTo(panY + 150 * zoom, 0);
    await page.getByRole('button', { name: '区域', exact: true }).click();
    await page.getByRole('button', { name: /^管理已有区域/ }).click();
    await panelGroup(page, '修改形状');
    await page.getByRole('button', { name: '擦除', exact: true }).click();
    const screen = {
      x: canvas.x + panX + 200 * zoom,
      y: canvas.y + panY + 250 * zoom,
    };
    expect(screen.x).toBeGreaterThan(canvas.x);
    expect(screen.y).toBeGreaterThan(canvas.y);
    const before = snapshot().data.regions[0].path;
    await page.mouse.click(screen.x, screen.y);
    await expect.poll(() => snapshot().data.regions[0].path).not.toBe(before);
    const path = snapshot().data.regions[0].path;
    const hit = await page.evaluate(
      async ({ path, x, y }) => {
        const geometry = await import('/src/geometry.ts');
        return geometry.contains(path, { x, y });
      },
      { path, x: 200, y: 250 },
    );
    expect(hit).toBe(false);
  });
test('MCP updates appear without restart; stale draft is retained and cannot overwrite', async ({
  page,
}) => {
  const access = JSON.parse(bridge('get_agent_access').body);
  bridge('set_agent_access', {
    expectedRevision: access.revision,
    grants: access.data.map((w: { workspace_id: string }) => ({
      workspace_id: w.workspace_id,
      mode: 'write',
    })),
  });
  const client = mcpClient(dataDir, true, mcpExecutable);
  await client.initialize();
  try {
    const card = snapshot().data.cards[0];
    await client.call('tb_update_card_title', {
      card_id: card.id,
      title: '来自真实 MCP 的更新',
      expected_revision: card.revision,
      command_id: randomUUID(),
    });
    await expect(
      page.getByRole('heading', { name: '来自真实 MCP 的更新' }),
    ).toBeVisible({ timeout: 6000 });
    const editor = page
      .locator('[data-card-id]')
      .first()
      .getByRole('textbox', { name: '思想卡正文' });
    await editor.locator('p').first().click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('LOCAL DRAFT');
    const latest = snapshot().data.cards[0];
    await client.call('tb_update_card_title', {
      card_id: card.id,
      title: '外部新版本',
      expected_revision: latest.revision,
      command_id: randomUUID(),
    });
    await expect(
      page.getByText('资料已被其他进程修改', { exact: false }),
    ).toBeVisible();
    await expect(editor).toContainText('LOCAL DRAFT');
    expect(snapshot().data.cards[0].plain_text).not.toContain('LOCAL DRAFT');
    expect(snapshot().data.cards[0].title).toBe('外部新版本');
    await page.getByRole('button', { name: '比较两个版本' }).click();
    await expect(page.locator('.conflict-diff')).toContainText('外部新版本');
    await expect(page.locator('.conflict-diff')).toContainText('LOCAL DRAFT');
    await page.screenshot({
      path: join(evidenceDir, 'm4-conflict-review.png'),
    });
    await page
      .getByRole('button', { name: '将我的改动应用到最新版本' })
      .click();
    await expect
      .poll(() => snapshot().data.cards[0].plain_text)
      .toContain('LOCAL DRAFT');
    expect(snapshot().data.cards[0].title).toBe('外部新版本');
    const seen = await client.call('tb_get_card', { card_id: card.id });
    expect(seen.data.plain_text).toContain('LOCAL DRAFT');
    expect(
      (
        await client.call('tb_update_card_title', {
          card_id: card.id,
          title: 'Stale agent',
          expected_revision: latest.revision,
          command_id: randomUUID(),
        })
      ).error.code,
    ).toBe('CONFLICT');
  } finally {
    await client.close();
  }
});
test('capture M2 same-data workbench', async ({ page }) => {
  await page.locator('.reference-summary').first().click();
  await page.getByRole('button', { name: /^可能共同作用/ }).click();
  await expect(
    page.getByRole('img', { name: '虚构示意：四组相对温升，不代表实验结果' }),
  ).toBeVisible();
  await mkdir(evidenceDir, { recursive: true });
  const regionZ = await page
    .locator('.region-layer')
    .evaluate((e) => Number(getComputedStyle(e).zIndex));
  const flowZ = await page
    .locator('.react-flow')
    .evaluate((e) => Number(getComputedStyle(e).zIndex));
  expect(regionZ).toBeLessThanOrEqual(flowZ);
  await page.screenshot({ path: join(evidenceDir, 'm4-workbench.png') });
});

test('M1 creates a reference and independent boards; immediate navigation flushes a linked idea', async ({
  page,
}) => {
  await page.getByRole('button', { name: '添加文献', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('标题', { exact: true }).fill('可追溯的虚构文献');
  await dialog.getByRole('button', { name: '＋ 作者' }).click();
  await dialog.getByLabel('作者 1 姓或全名').fill('示例作者');
  await dialog.getByLabel('年份', { exact: true }).fill('2026');
  await dialog.getByLabel('备注', { exact: true }).fill('保持证据与推测的区别');
  await dialog.getByRole('button', { name: '保存文献', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '新建画板', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByLabel('名称', { exact: true })
    .fill('对照实验');
  await page.getByRole('button', { name: '保存名称', exact: true }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(0);
  await page.getByRole('button', { name: '＋ 思想卡', exact: true }).click();
  const card = page.locator('[data-card-id]').first();
  await expect(card).toBeVisible();
  // Wait for the new card's automatic focus before moving to its title.
  await expect(card.getByRole('textbox', { name: '思想卡正文' })).toBeFocused();
  const geometry = await card.evaluateHandle((element) => {
    const collapsed: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const style of [
        ...records.map((record) => record.oldValue),
        element.getAttribute('style'),
      ]) {
        if (style && /(?:width|height):\s*0px\b/.test(style))
          collapsed.push(style);
      }
    });
    observer.observe(element, {
      attributes: true,
      attributeFilter: ['style'],
      attributeOldValue: true,
    });
    return { observer, collapsed };
  });
  await card
    .getByRole('textbox', { name: '思想卡标题', exact: true })
    .fill('下一步验证');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card.getByRole('heading')).toHaveText('下一步验证');
  await expect
    .poll(
      () =>
        snapshot().data.cards.find((item) => item.title === '下一步验证')
          ?.title,
    )
    .toBe('下一步验证');
  await expect(page.locator('.save-status')).toHaveText('已保存');
  await card.getByRole('button', { name: '关联文献', exact: true }).click();
  expect(
    await geometry.evaluate(({ observer, collapsed }) => {
      observer.disconnect();
      return collapsed;
    }),
  ).toEqual([]);
  await page
    .getByRole('dialog')
    .getByLabel('可追溯的虚构文献', { exact: false })
    .check();
  await page.getByRole('button', { name: '保存关联' }).click();
  await expect(page.locator('.reference-summary')).toHaveCount(3);
  await expect(page.getByLabel('1 张思想卡引用')).toBeVisible();
  const editor = card.getByRole('textbox', { name: '思想卡正文' });
  await editor.fill('立即切换也必须写入数据库。');
  const currentBoard = await page
    .getByRole('combobox', { name: '画板', exact: true })
    .inputValue();
  await page
    .getByRole('combobox', { name: '画板', exact: true })
    .selectOption('00000000-0000-4000-8000-000000000002');
  await expect(
    page.getByRole('heading', { name: '温度场的差异' }),
  ).toBeVisible();
  expect(
    snapshot().data.cards.find((c) => c.board_id === currentBoard)?.plain_text,
  ).toContain('立即切换');
  await more(page, '新建项目');
  await page
    .getByRole('dialog')
    .getByLabel('名称', { exact: true })
    .fill('第二个研究空间');
  await page.getByRole('button', { name: '保存名称' }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(0);
  await page.getByRole('button', { name: '全部文献', exact: true }).click();
  await expect(page.locator('.reference-summary')).toHaveCount(3);
  await page.reload();
  await expect(
    page.getByRole('combobox', { name: '工作空间', exact: true }),
  ).toHaveValue(snapshot().data.workspaces[1].id);
  await expect(page.locator('[data-card-id]')).toHaveCount(0);
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await page.getByLabel('思想卡搜索范围').selectOption('all');
  await page.getByLabel('搜索思想卡', { exact: true }).fill('立即切换');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '下一步验证', exact: false })
    .click();
  await expect(card.getByRole('textbox', { name: '思想卡正文' })).toContainText(
    '立即切换',
  );
});

test('region appearance, brush diameter and multi-column divider persist without moving cards', async ({
  page,
}) => {
  const original = snapshot().data.cards;
  await page.getByRole('button', { name: '区域', exact: true }).click();
  await page
    .getByRole('toolbar', { name: '新建区域工具' })
    .getByRole('button', { name: '矩形', exact: true })
    .click();
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 500, canvas.y + 80);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 760, canvas.y + 180, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => snapshot().data.regions[1]?.path.length ?? 0)
    .toBeGreaterThan(5);
  const panel = page.getByRole('complementary', { name: '区域管理' });
  await panelGroup(page, '修改形状');
  await panel.getByRole('button', { name: '选择', exact: true }).click();
  await panel.getByLabel('区域名称', { exact: true }).fill('可编辑的区域');
  await panel.getByLabel('区域颜色', { exact: true }).fill('#c97651');
  await panel.getByLabel('显示填充', { exact: true }).uncheck();
  await expect.poll(() => snapshot().data.regions[1].name).toBe('可编辑的区域');
  await expect.poll(() => snapshot().data.regions[1].fill_visible).toBe(false);
  await panel.getByLabel('笔刷大小').fill('64');
  await expect
    .poll(() => snapshot().data.preferences.value.brush_radius)
    .toBe(64);
  await panel.getByRole('button', { name: '方刷', exact: true }).click();
  const editCanvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.click(editCanvas.x + 400, editCanvas.y + 240);
  await page.getByRole('button', { name: '关闭区域管理' }).click();
  const divider = page.getByRole('separator', { name: '调整文献库宽度' });
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(660, box.y + 200, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => snapshot().data.preferences.value.sidebar_width)
    .toBeCloseTo(660, 0);
  const refs = page.locator('.reference');
  const a = (await refs.nth(0).boundingBox())!,
    b = (await refs.nth(1).boundingBox())!;
  expect(b.x).toBeGreaterThan(a.x + 200);
  expect(b.y).toBeCloseTo(a.y, 0);
  expect(snapshot().data.cards).toEqual(original);
  await page.screenshot({ path: join(evidenceDir, 'm4-library-columns.png') });
  await page.reload();
  await expect(divider).toHaveAttribute('aria-valuenow', '660');
  await page.getByRole('button', { name: '区域', exact: true }).click();
  await page.getByRole('button', { name: /^管理已有区域/ }).click();
  await panel
    .getByRole('button', { name: '可编辑的区域', exact: true })
    .click();
  await expect(panel.getByLabel('区域颜色')).toHaveValue('#c97651');
  await expect(panel.getByLabel('显示填充', { exact: true })).not.toBeChecked();
  await panelGroup(page, '修改形状');
  await expect(panel.getByLabel('笔刷大小')).toHaveValue('64');
});

test('116 and 200 percent text keeps the correct bounds, hit testing and image crop persistence', async ({
  page,
}) => {
  const card = page.locator('[data-card-id]').first();
  for (const zoom of [1.16, 2]) {
    await zoomTo(page, `${Math.round(zoom * 100)}%`);
    const box = (await card.boundingBox())!,
      node = (await page.locator('.react-flow__node').first().boundingBox())!;
    expect(box.width).toBeCloseTo(320 * zoom, 0);
    expect(box.x).toBeCloseTo(node.x, 0);
    expect(box.y).toBeCloseTo(node.y, 0);
    if (zoom === 2) await expect(card).toBeInViewport({ ratio: 0.95 });
    await card
      .getByRole('textbox', { name: '思想卡正文' })
      .locator('p')
      .first()
      .click();
    await page.keyboard.type(`缩放${zoom}仍可输入`);
    await expect
      .poll(() => snapshot().data.cards[0].plain_text)
      .toContain(`缩放${zoom}仍可输入`);
    await page.screenshot({
      path: join(evidenceDir, `m4-zoom-${Math.round(zoom * 100)}.png`),
    });
  }
  await zoomTo(page, '100%');
  const beforeCropCard = snapshot().data.cards[0];
  const beforeImage = JSON.stringify(beforeCropCard.content_json);
  const image = card.locator('.card-image');
  await image.click({ button: 'right' });
  await image.getByRole('menuitem', { name: '裁剪图片', exact: true }).click();
  const crop = page.getByRole('dialog', { name: '裁剪图片' });
  const handle = crop.getByRole('button', { name: '裁剪左边', exact: true });
  await handle.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  expect(
    await crop
      .getByTestId('crop-selection')
      .evaluate((e) => parseFloat((e as HTMLElement).style.left)),
  ).toBeCloseTo(20, 1);
  await crop.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.save-status')).toHaveText('已保存');
  expect(snapshot().data.cards[0]).toEqual(beforeCropCard);
  expect(JSON.stringify(snapshot().data.cards[0].content_json)).toBe(
    beforeImage,
  );
  await image.click();
  await image.getByRole('button', { name: '裁剪图片', exact: true }).click();
  const stage = (await crop.locator('.crop-stage').boundingBox())!;
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 2 + stage.width * 0.2,
    box.y + box.height / 2,
    { steps: 6 },
  );
  await page.mouse.up();
  await page.screenshot({ path: join(evidenceDir, 'm4-visual-crop.png') });
  await crop.getByRole('button', { name: '应用裁剪' }).click();
  await expect
    .poll(() => JSON.stringify(snapshot().data.cards[0].content_json))
    .not.toBe(beforeImage);
  const cropped = JSON.stringify(snapshot().data.cards[0].content_json);
  expect(snapshot().data.cards[0].x).toBe(beforeCropCard.x);
  expect(snapshot().data.cards[0].y).toBe(beforeCropCard.y);
  await page.reload();
  await expect(image).toBeVisible();
  expect(JSON.stringify(snapshot().data.cards[0].content_json)).toBe(cropped);
  await image.click({ button: 'right' });
  await image.getByRole('menuitem', { name: '恢复完整图片' }).click();
  await expect
    .poll(() => JSON.stringify(snapshot().data.cards[0].content_json))
    .toBe(beforeImage);
});

test('BibTeX preview requires confirmation and delete shows affected relations', async ({
  page,
}) => {
  await page.getByRole('button', { name: '添加文献', exact: true }).click();
  await page
    .getByLabel('引用原文', { exact: true })
    .fill(
      '@article{x, title={待核对的条目}, author={Doe, Jane and 王五}, year={2026}}',
    );
  await page.getByRole('button', { name: '解析并预览' }).click();
  await expect(
    page.getByRole('dialog').getByLabel('标题', { exact: true }),
  ).toHaveValue('待核对的条目');
  expect(snapshot().data.references).toHaveLength(2);
  await page.getByRole('button', { name: '保存文献', exact: true }).click();
  expect(snapshot().data.references).toHaveLength(3);
  expect(snapshot().data.references[2].metadata_status).toBe('unverified');
  const card = page.locator('[data-card-id]').first();
  await card.hover();
  await cardMenu(card, '删除思想卡');
  await expect(page.getByRole('dialog')).toContainText('1 条连线');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(snapshot().data.cards).toHaveLength(2);
  await cardMenu(card, '删除思想卡');
  await page.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(1);
  expect(snapshot().data.edges).toHaveLength(0);
  expect(snapshot().data.references).toHaveLength(3);
});

test('reading fixture at 1440 and 1920 keeps six mixed cards, five relations and overlapping regions', async ({
  page,
}) => {
  await page.goto('about:blank');
  await rm(dataDir, { recursive: true, force: true });
  const result = spawnSync(
    binary,
    ['--data-dir', dataDir, 'init-reading-demo'],
    { encoding: 'utf8' },
  );
  expect(result.status).toBe(0);
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await expect(page.locator('.reference-summary')).toHaveCount(3);
    await expect(page.locator('.edge-note')).toHaveCount(5);
    await expect(page.getByTestId('region-path')).toHaveCount(2);
    await expect(
      page.getByRole('img', { name: '虚构示意：四组相对温升，不代表实验结果' }),
    ).toBeVisible();
    await page.screenshot({
      path: join(evidenceDir, `m4-reading-${size.width}.png`),
    });
  }
  expect(
    snapshot().data.memberships.filter((m) => m.card_id.endsWith('12')),
  ).toHaveLength(2);
});

test('M2 region members, whole movement, Esc cancellation and one-step undo keep overlapping regions intact', async ({
  page,
}) => {
  await page.goto('about:blank');
  await rm(dataDir, { recursive: true, force: true });
  expect(
    spawnSync(binary, ['--data-dir', dataDir, 'init-reading-demo'], {
      encoding: 'utf8',
    }).status,
  ).toBe(0);
  await page.goto('/');
  await expect(page.locator('[data-card-id]')).toHaveCount(6);
  const before = snapshot(),
    region = before.data.regions[0],
    other = before.data.regions[1];
  const memberIds = new Set(
    before.data.memberships
      .filter((m) => m.region_id === region.id && m.source !== 'manual_exclude')
      .map((m) => m.card_id),
  );
  const label = page.locator(`[data-region-title="${region.id}"]`);
  const box = (await label.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 10);
  await page.mouse.down();
  await expect(label).toBeFocused();
  await page.mouse.move(box.x + 100, box.y + 60, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => snapshot().data.regions[0].path)
    .not.toBe(region.path);
  const moved = snapshot();
  for (const c of before.data.cards) {
    const next = moved.data.cards.find((v) => v.id === c.id)!;
    expect(next.x).toBeCloseTo(c.x + (memberIds.has(c.id) ? 80 : 0), 0);
    expect(next.y).toBeCloseTo(c.y + (memberIds.has(c.id) ? 50 : 0), 0);
  }
  expect(moved.data.regions[1]).toEqual(other);
  expect(moved.data.edges).toEqual(before.data.edges);
  expect(moved.data.memberships).toEqual(before.data.memberships);
  expect(moved.data.history.undo_count).toBe(
    before.data.history.undo_count + 1,
  );
  const second = (await label.boundingBox())!;
  await page.mouse.move(second.x + 20, second.y + 10);
  await page.mouse.down();
  await page.mouse.move(second.x + 50, second.y + 40, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(snapshot()).toEqual(moved);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => snapshot().data.regions[0].path).toBe(region.path);
  for (const c of before.data.cards)
    expect(snapshot().data.cards.find((v) => v.id === c.id)?.x).toBe(c.x);
  await page.reload();
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect
    .poll(() => snapshot().data.regions[0].path)
    .toBe(moved.data.regions[0].path);
  await openRegion(page, region.id);
  const panel = page.getByRole('complementary', { name: '区域管理' });
  const card = before.data.cards.find((c) => memberIds.has(c.id))!;
  await panelGroup(page, '成员');
  await panel
    .getByRole('checkbox', { name: `区域成员：${card.title}`, exact: true })
    .uncheck();
  await expect
    .poll(
      () =>
        snapshot().data.memberships.find(
          (m) => m.region_id === region.id && m.card_id === card.id,
        )?.source,
    )
    .toBe('manual_exclude');
  await expect(page.locator(`[data-card-id="${card.id}"]`)).toHaveAttribute(
    'data-region-member',
    'false',
  );
  await panel
    .getByRole('checkbox', { name: `区域成员：${card.title}`, exact: true })
    .check();
  await expect(page.locator(`[data-card-id="${card.id}"]`)).toHaveAttribute(
    'data-region-member',
    'true',
  );
  await panel.getByLabel('区域标题字号').selectOption('24');
  await panel.getByLabel('显示边线', { exact: true }).uncheck();
  await expect(page.locator(`[data-region-id="${region.id}"]`)).toHaveAttribute(
    'stroke',
    'none',
  );
  await expect(label).toHaveCSS('font-size', '24px');
  await page.screenshot({ path: join(evidenceDir, 'm4-region-members.png') });
  await page.reload();
  await expect(label).toHaveCSS('font-size', '24px');
  await expect(page.locator(`[data-region-id="${region.id}"]`)).toHaveAttribute(
    'stroke',
    'none',
  );
});

test('M2 direct region drawing yields candidates and manual exclusion survives contour changes', async ({
  page,
}) => {
  const original = snapshot();
  await page.getByRole('button', { name: '区域', exact: true }).click();
  const toolbar = page.getByRole('toolbar', { name: '新建区域工具' });
  await toolbar.getByRole('button', { name: '矩形', exact: true }).click();
  expect(await page.getByRole('dialog').count()).toBe(0);
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 50, canvas.y + 70);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 900, canvas.y + 530, { steps: 12 });
  await page.mouse.up();
  const panel = page.getByRole('complementary', { name: '区域管理' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: '加入范围内的 2 张卡' }).click();
  const r = snapshot().data.regions[1];
  await expect
    .poll(
      () =>
        snapshot().data.memberships.filter(
          (m) => m.region_id === r.id && m.source !== 'manual_exclude',
        ).length,
    )
    .toBe(2);
  await panel
    .getByRole('checkbox', { name: '区域成员：温度场的差异', exact: true })
    .uncheck();
  await expect
    .poll(
      () =>
        snapshot().data.memberships.find(
          (m) =>
            m.region_id === r.id && m.card_id === original.data.cards[0].id,
        )?.source,
    )
    .toBe('manual_exclude');
  await panelGroup(page, '修改形状');
  await panel.getByRole('button', { name: '圆刷', exact: true }).click();
  const editCanvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.click(editCanvas.x + 50, editCanvas.y + 520);
  await panelGroup(page, '修改形状');
  await panel.getByRole('button', { name: '选择', exact: true }).click();
  await expect(panel.getByRole('button', { name: /加入范围内/ })).toHaveCount(
    0,
  );
  expect(snapshot().data.cards).toEqual(original.data.cards);
  await panel.getByRole('button', { name: '删除区域（保留卡片）' }).click();
  await expect.poll(() => snapshot().data.regions.length).toBe(1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => snapshot().data.regions.length).toBe(2);
  expect(
    snapshot().data.memberships.find(
      (m) => m.region_id === r.id && m.card_id === original.data.cards[0].id,
    )?.source,
  ).toBe('manual_exclude');
});

test('M2 connection handles create a stable editable edge; reverse, hide, delete and undo persist', async ({
  page,
}) => {
  const before = snapshot();
  await page.getByRole('button', { name: '连线', exact: true }).click();
  const source = page
    .locator('.react-flow__node')
    .first()
    .locator('.react-flow__handle[data-handleid=right]');
  const target = page
    .locator('.react-flow__node')
    .nth(1)
    .locator('.react-flow__handle[data-handleid=left]');
  const a = (await source.boundingBox())!,
    b = (await target.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 });
  await page.mouse.up();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAttribute('aria-label', '创建连线');
  await dialog
    .getByLabel('关系要点', { exact: true })
    .fill('先复核条件\n再比较结果');
  await dialog
    .getByLabel('关系详细说明')
    .fill('虚构关系，仅用于验证方向与持久化。');
  await dialog.getByRole('button', { name: '保存连线' }).click();
  await expect.poll(() => snapshot().data.edges.length).toBe(2);
  const created = snapshot().data.edges.find(
    (e) => !before.data.edges.some((v) => v.id === e.id),
  )!;
  const panel = page.getByRole('complementary', { name: '连线管理' });
  await panel.getByRole('button', { name: /先复核条件/ }).click();
  await dialog.getByRole('button', { name: '反转连线方向' }).click();
  await dialog.getByLabel('显示关系摘要').uncheck();
  await dialog.getByRole('button', { name: '保存连线' }).click();
  await expect
    .poll(
      () =>
        snapshot().data.edges.find((e) => e.id === created.id)?.label_visible,
    )
    .toBe(false);
  expect(
    snapshot().data.edges.find((e) => e.id === created.id)?.source_id,
  ).toBe(created.target_id);
  await page.reload();
  await page.getByRole('button', { name: '连线', exact: true }).click();
  await panel.getByRole('button', { name: /先复核条件/ }).click();
  await expect(dialog.getByLabel('关系详细说明')).toHaveValue(
    '虚构关系，仅用于验证方向与持久化。',
  );
  await expect(dialog.getByLabel('显示关系摘要')).not.toBeChecked();
  await dialog.getByLabel('显示关系摘要').check();
  await dialog.getByRole('button', { name: '保存连线' }).click();
  await page.screenshot({ path: join(evidenceDir, 'm4-connections.png') });
  await panel.getByRole('button', { name: /先复核条件/ }).click();
  await dialog.getByRole('button', { name: '删除连线' }).click();
  await expect.poll(() => snapshot().data.edges.length).toBe(1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => snapshot().data.edges.length).toBe(2);
  expect(
    snapshot().data.edges.find((e) => e.id === created.id)?.bullets,
  ).toEqual(['先复核条件', '再比较结果']);
});

test('M2 collection-aware reference creation, two columns and card title size persist', async ({
  page,
}) => {
  const board = snapshot().data.boards[0];
  await page.getByRole('button', { name: '添加文献', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByLabel('标题', { exact: true })
    .fill('新增即加入本板');
  await page.getByRole('button', { name: '保存文献', exact: true }).click();
  await expect(
    page.locator('.reference-summary').filter({ hasText: '新增即加入本板' }),
  ).toBeVisible();
  const ref = snapshot().data.references.find(
    (r) => r.title === '新增即加入本板',
  )!;
  expect(snapshot().data.board_references).toContainEqual({
    board_id: board.id,
    reference_id: ref.id,
  });
  await page.getByRole('button', { name: '切换双列文献' }).click();
  const refs = page.locator('.reference'),
    a = (await refs.nth(0).boundingBox())!,
    b = (await refs.nth(1).boundingBox())!;
  expect(b.x).toBeGreaterThan(a.x + 100);
  expect(b.y).toBeCloseTo(a.y, 0);
  expect((await page.locator('.library').boundingBox())!.width).toBeLessThan(
    450,
  );
  const card = page.locator('[data-card-id]').first();
  await card.getByRole('textbox', { name: '思想卡标题', exact: true }).click();
  await card.getByLabel('卡片标题字号').selectOption('24');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(card.locator('.title-content span').first()).toHaveCSS(
    'font-size',
    '24px',
  );
  await expect(card).toHaveCSS('border-radius', '10px');
  await page.reload();
  await expect(
    page.getByRole('button', { name: '切换双列文献' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(card.locator('.title-content span').first()).toHaveCSS(
    'font-size',
    '24px',
  );
});

for (const conflict of [false, true]) {
  test(`M2 queued arrow keys ${conflict ? 'stop on an external edit' : 'preserve each step during a slow refresh'}`, async ({
    page,
  }) => {
    const before = snapshot().data;
    const r = before.regions[0],
      card = before.cards[0];
    const ready = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let moves = 0,
      held = false;
    await page.route('**/__test_bridge', async (route) => {
      const { command, args } = route.request().postDataJSON();
      if (command === 'execute' && args.command.action.kind === 'move_region')
        moves++;
      if (command !== 'get_snapshot' || moves !== 1 || held)
        return route.fallback();
      held = true;
      const result = bridge(command, args);
      ready.resolve();
      await resume.promise;
      await route.fulfill({ ...result, contentType: 'application/json' });
    });
    const label = page.locator(`[data-region-title="${r.id}"]`);
    try {
      await label.press('ArrowRight');
      await ready.promise;
      await label.press('Shift+ArrowRight');
      await label.press('ArrowDown');
      await label.press('ArrowLeft');
      expect(moves).toBe(1);
      const committed = snapshot().data;
      expect(committed.cards[0].x).toBe(card.x + 1);
      if (conflict) {
        const latest = committed.regions[0];
        domain({
          kind: 'style_region',
          id: latest.id,
          expected_revision: latest.revision,
          name: '外部修订',
          description: latest.description,
          color: latest.color,
          fill_visible: latest.fill_visible,
          fill_opacity: latest.fill_opacity,
          border_visible: latest.border_visible,
          label_visible: latest.label_visible,
          label_font_size: latest.label_font_size,
        });
      }
    } finally {
      resume.resolve();
    }
    if (conflict) {
      await expect(page.getByRole('alert')).toContainText('其他进程修改');
      await expect(label).toContainText('外部修订');
      expect(moves).toBe(2);
      expect(snapshot().data.cards[0]).toMatchObject({
        x: card.x + 1,
        y: card.y,
      });
    } else {
      await expect
        .poll(() => snapshot().data.history.undo_count)
        .toBe(before.history.undo_count + 4);
      await expect(page.locator('.save-status')).toHaveText('已保存');
      expect(moves).toBe(4);
      expect(snapshot().data.cards[0]).toMatchObject({
        x: card.x + 10,
        y: card.y + 1,
      });
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect.poll(() => snapshot().data.cards[0].x).toBe(card.x + 11);
    }
  });
}

test('M2 global text and geometry history survives reload for 20 undo and redo steps', async ({
  page,
}) => {
  // Sixty persisted operations, each checked via a separate CLI snapshot.
  test.slow();
  const r = snapshot().data.regions[0],
    label = page.locator(`[data-region-title="${r.id}"]`);
  for (let i = 0; i < 20; i++) {
    await label.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => snapshot().data.history.undo_count).toBe(i + 1);
  }
  const moved = snapshot().data.cards[0].x;
  await page.reload();
  for (let i = 0; i < 20; i++) {
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => snapshot().data.history.redo_count).toBe(i + 1);
  }
  expect(snapshot().data.cards[0].x).toBe(moved - 20);
  await page.reload();
  for (let i = 0; i < 20; i++) {
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(() => snapshot().data.history.undo_count).toBe(i + 1);
  }
  // A committed redo is observable from the CLI before the UI finishes
  // processing it. Start editing once the board accepts history commands.
  await expect(
    page.getByRole('button', { name: '撤销', exact: true }),
  ).toBeEnabled();
  const editor = page
    .locator('[data-card-id]')
    .first()
    .getByRole('textbox', { name: '思想卡正文' });
  const original = snapshot().data.cards[0].plain_text;
  await editor.fill('正文使用同一份撤销历史');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => snapshot().data.cards[0].plain_text).toBe(original);
  await expect(editor).toContainText(original.split('\n')[0]);
  await expect(
    page.getByRole('button', { name: '重做', exact: true }),
  ).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(editor).toContainText('正文使用同一份撤销历史');
});

test('M4 project home and shared literature collection survive canvas switching and restart', async ({
  page,
}) => {
  const first = snapshot().data.boards[0];
  const second = domain({
    kind: 'create_board',
    workspace_id: first.workspace_id,
    name: '第二张画布',
  }).data;
  const other = domain({
    kind: 'create_workspace',
    name: '另一个研究项目',
  }).data;
  await page.reload();
  await expect(page.locator('.reference')).toHaveCount(2);
  await page.getByLabel('画板', { exact: true }).selectOption(second.id);
  await expect(page.locator('[data-card-id]')).toHaveCount(0);
  await expect(page.locator('.reference')).toHaveCount(2);
  await page.getByRole('button', { name: '添加文献', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加文献' });
  await dialog.getByLabel('标题', { exact: true }).fill('整个项目共享的文献');
  await dialog.getByRole('button', { name: '保存文献', exact: true }).click();
  await expect(page.locator('.reference')).toHaveCount(3);
  await page.getByLabel('画板', { exact: true }).selectOption(first.id);
  await expect(page.locator('.reference')).toHaveCount(3);
  await page.getByRole('button', { name: '项目首页', exact: true }).click();
  await expect(page.getByRole('heading', { name: '我的项目' })).toBeVisible();
  await expect(page.getByRole('img', { name: /画板缩略图/ })).toHaveCount(2);
  await page.screenshot({ path: join(evidenceDir, 'm4-project-home.png') });
  await page.getByRole('button', { name: /另一个研究项目.*画板/ }).click();
  await expect(page.getByLabel('工作空间', { exact: true })).toHaveValue(
    other.id,
  );
  await expect(page.locator('.reference')).toHaveCount(0);
  await page
    .getByLabel('工作空间', { exact: true })
    .selectOption(first.workspace_id);
  await page.reload();
  await expect(page.locator('.reference')).toHaveCount(3);
});

test('M4 region selection clears on blank canvas, preserves edits and stays cleared after refresh', async ({
  page,
}) => {
  const controls = page.locator('.region-resize');
  const region = snapshot().data.regions[0];
  const title = page.locator(`[data-region-title="${region.id}"]`);
  await expect(controls).toHaveCount(0);
  await title.click();
  await expect(controls).toHaveCount(1);
  const panel = page.getByRole('complementary', { name: '区域管理' });
  // Selecting shows ··· and ⠿ beside the title; the panel opens from ···.
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.region-drag-grip')).toHaveCount(1);
  await page.getByRole('button', { name: '区域操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑区域' }).click();
  await panel
    .getByLabel('区域名称', { exact: true })
    .fill('选中后仍可正常保存');
  const canvas = (await page.locator('.canvas').boundingBox())!;
  // Empty space at the bottom left stays clear of the region and side panel.
  await page.mouse.click(canvas.x + 100, canvas.y + canvas.height - 100);
  await expect(controls).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(title).not.toHaveClass('selected');
  await expect
    .poll(() => snapshot().data.regions[0].name)
    .toBe('选中后仍可正常保存');
  // A committed external change must not select the first region implicitly.
  const card = snapshot().data.cards[0];
  domain({
    kind: 'style_card_title',
    id: card.id,
    expected_revision: card.revision,
    title: '外部刷新仍无区域选中',
    title_font_size: card.title_font_size,
  });
  await expect(
    page.getByRole('textbox', { name: '思想卡标题', exact: true }).first(),
  ).toHaveText('外部刷新仍无区域选中');
  await expect(controls).toHaveCount(0);
  // Clicking a region's interior selects it again without opening its editor.
  const interior = await page
    .locator(`[data-region-id="${region.id}"]`)
    .evaluate((element) => {
      const path = element as SVGGraphicsElement,
        b = path.getBBox();
      const point = new DOMPoint(b.x + 10, b.y + b.height / 2).matrixTransform(
        path.getScreenCTM()!,
      );
      return { x: point.x, y: point.y };
    });
  await page.mouse.click(interior.x, interior.y);
  await expect(controls).toHaveCount(1);
  await expect(panel).toHaveCount(0);
  await page.screenshot({
    path: join(evidenceDir, 'm4-polish-region-selected.png'),
  });
  await page.mouse.click(canvas.x + 100, canvas.y + canvas.height - 100);
  await expect(controls).toHaveCount(0);
  await page.screenshot({
    path: join(evidenceDir, 'm4-polish-region-cleared.png'),
  });
  await page.reload();
  await expect(controls).toHaveCount(0);
  await page.getByRole('button', { name: '区域', exact: true }).click();
  await page
    .getByRole('button', { name: '管理已有区域', exact: false })
    .click();
  await expect(panel).toBeVisible();
  await expect(controls).toHaveCount(1);
  await page.getByRole('button', { name: '项目首页', exact: true }).click();
  await expect(page.getByRole('heading', { name: '我的项目' })).toBeVisible();
});

test('region shadows survive navigation and follow edited outlines, holes and undo', async ({
  page,
}) => {
  const region = snapshot().data.regions[0];
  const shadow = page.locator('.region-layer image');
  const outline = page.locator(`[data-region-id="${region.id}"]`);
  await expect(shadow).toHaveAttribute('href', /^data:image\/png/);
  const original = await shadow.getAttribute('href');
  await zoomTo(page, '200%');
  await expect(shadow).toHaveAttribute('href', original!);
  const edit = (path: string) =>
    domain({
      kind: 'edit_region_geometry',
      id: region.id,
      expected_revision: snapshot().data.regions[0].revision,
      path,
    });
  const ring = 'M0,0h400v400h-400z M100,100h200v200h-200z';
  edit(ring);
  await expect(outline).toHaveAttribute('d', ring);
  await expect(shadow).toHaveAttribute('href', /^data:image\/png/);
  await expect(shadow).not.toHaveAttribute('href', original!);
  // Sample the transparency of the decorative image in board coordinates.
  const pixels = await shadow.evaluate(async (element) => {
    const svg = element as SVGImageElement;
    const image = new Image();
    image.src = svg.href.baseVal;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const alpha = (x: number, y: number) =>
      ctx.getImageData(
        Math.floor(
          ((x - svg.x.baseVal.value) / svg.width.baseVal.value) * canvas.width,
        ),
        Math.floor(
          ((y - svg.y.baseVal.value) / svg.height.baseVal.value) *
            canvas.height,
        ),
        1,
        1,
      ).data[3];
    return {
      hole: alpha(200, 200),
      innerEdge: alpha(200, 103),
      outerEdge: alpha(200, 403),
    };
  });
  expect(pixels.hole).toBe(0);
  expect(pixels.innerEdge).toBeGreaterThan(0);
  expect(pixels.outerEdge).toBeGreaterThan(0);
  const large = 'M0,0h14000v400h-14000z';
  edit(large);
  await expect(outline).toHaveAttribute('d', large);
  await expect(shadow).toHaveCount(0);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(outline).toHaveAttribute('d', ring);
  await expect(shadow).toHaveAttribute('href', /^data:image\/png/);
});

test('continuous zoom keeps the focused editor, card and input target together', async ({
  page,
}) => {
  const card = page.locator('[data-card-id]').first();
  const id = await card.getAttribute('data-card-id');
  const editor = card.getByRole('textbox', { name: '思想卡正文' });
  await editor.focus();
  await page.keyboard.press('End');
  await page.keyboard.insertText('【前】');
  const measured = await editor.evaluate(async (input) => {
    const article = input.closest<HTMLElement>('[data-card-id]')!;
    const node = document.querySelector<HTMLElement>(
      `.react-flow__node[data-id="${article.dataset.cardId}"]`,
    )!;
    const pane = document.querySelector<HTMLElement>('.react-flow__pane')!;
    const b = pane.getBoundingClientRect();
    const frame = () =>
      new Promise<void>((ok) => requestAnimationFrame(() => ok()));
    const error = () => {
      const a = article.getBoundingClientRect(),
        n = node.getBoundingClientRect();
      return Math.max(
        Math.abs(a.left - n.left),
        Math.abs(a.top - n.top),
        Math.abs(a.width - n.width),
        Math.abs(a.height - n.height),
      );
    };
    const initialWidth = article.getBoundingClientRect().width;
    let maxError = 0;
    for (let i = 0; i < 12; i++) {
      pane.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: i >= 4,
          deltaMode: 0,
          clientX: b.left + 48,
          clientY: b.top + 60,
          deltaX: i < 4 ? 6 : 0,
          deltaY: i < 4 ? 3 : -4,
        }),
      );
      await frame();
      maxError = Math.max(maxError, error());
    }
    const widthDuringGesture = article.getBoundingClientRect().width;
    // A focused card can leave the screen and return during the same edit.
    const panAcross = (dx: number) =>
      pane.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: dx,
          deltaY: 0,
          deltaMode: 0,
          clientX: b.left + 48,
          clientY: b.top + 60,
        }),
      );
    panAcross(6 * b.width);
    await frame();
    const movedOffscreen = article.getBoundingClientRect().right < b.left;
    panAcross(-6 * b.width);
    await frame();
    // Check both the live transform and the reading layout after the last input.
    await new Promise((ok) => setTimeout(ok, 260));
    return {
      maxError: Math.max(maxError, error()),
      widthGain: widthDuringGesture - initialWidth,
      stayedFocused: input === document.activeElement,
      movedOffscreen,
    };
  });
  expect(measured.widthGain).toBeGreaterThan(5);
  expect(measured.maxError).toBeLessThan(1);
  expect(measured.stayedFocused).toBe(true);
  expect(measured.movedOffscreen).toBe(true);
  await page.keyboard.insertText('【后】');
  const saved = () => snapshot().data.cards.find((c) => c.id === id)!;
  await expect.poll(() => saved().plain_text).toContain('【前】【后】');
  await page.reload();
  await expect(card).toContainText('【前】【后】');
});

async function checkZoomLimits(page: Page, pixelRatio: number) {
  const world = page.locator('.canvas-world-content');
  const layoutScale = await world.evaluate((el) => getComputedStyle(el).zoom);
  const control = page.locator('.edge-note > button').first();
  const controlWidth = (await control.boundingBox())!.width;
  for (const zoom of [0.25, 2.5]) {
    const actual = await world.evaluate(async (el, limit) => {
      const pane = document.querySelector<HTMLElement>('.react-flow__pane')!;
      const viewport = document.querySelector<HTMLElement>(
        '.react-flow__viewport',
      )!;
      const box = pane.getBoundingClientRect();
      const card = el.querySelector<HTMLElement>('[data-card-id]')!;
      const node = document.querySelector<HTMLElement>(
        `.react-flow__node[data-id="${card.dataset.cardId}"]`,
      )!;
      pane.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          // React Flow multiplies Ctrl-wheel deltas by 10 only on macOS, so
          // use a delta large enough to reach either limit on every platform.
          deltaY: limit < 1 ? 10000 : -10000,
          clientX: box.left + 80,
          clientY: box.top + 80,
        }),
      );
      await new Promise<void>((ok) => requestAnimationFrame(() => ok()));
      const onRelease = getComputedStyle(el).zoom;
      await new Promise((ok) => setTimeout(ok, 260));
      const a = card.getBoundingClientRect();
      const b = node.getBoundingClientRect();
      return {
        camera: new DOMMatrix(viewport.style.transform).a,
        onRelease,
        settled: getComputedStyle(el).zoom,
        inverseScale: Number(
          getComputedStyle(el).getPropertyValue('--inverse-board-zoom'),
        ),
        hitError: Math.max(
          Math.abs(a.x - b.x),
          Math.abs(a.y - b.y),
          Math.abs(a.width - b.width),
          Math.abs(a.height - b.height),
        ),
      };
    }, zoom);
    expect(actual.camera).toBeCloseTo(zoom, 4);
    expect(actual.onRelease).toBe(layoutScale);
    expect(actual.settled).toBe(layoutScale);
    expect(Number(layoutScale) * pixelRatio).toBeGreaterThanOrEqual(zoom);
    expect(Number(layoutScale)).toBe(pixelRatio >= 2 ? 1.5 : 2.5);
    expect(actual.inverseScale).toBeCloseTo(1 / zoom, 4);
    expect(actual.hitError).toBeLessThan(1);
  }
  expect((await control.boundingBox())!.width).toBeCloseTo(controlWidth, 0);
}
test('releasing zoom at both board limits keeps text layout stable and restores control size', async ({
  page,
}) => checkZoomLimits(page, 1));
test.describe('high density display', () => {
  test.use({ deviceScaleFactor: 2 });
  test('reading at 2x retains physical text resolution and the full zoom range', async ({
    page,
  }) => checkZoomLimits(page, 2));
});
test.describe('150% Windows display', () => {
  test.use({ deviceScaleFactor: 1.5 });
  test('reading at 1.5x keeps the full layout density and zoom range', async ({
    page,
  }) => checkZoomLimits(page, 1.5));
});

test('M4 wheel pans, pinch zooms and region handles resize only geometry with escape and durable undo', async ({
  page,
}) => {
  const card = page.locator('[data-card-id]').first();
  const original = (await card.boundingBox())!;
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.move(
    canvas.x + canvas.width - 140,
    canvas.y + canvas.height - 160,
  );
  await page.mouse.wheel(80, 100);
  await expect
    .poll(async () => (await card.boundingBox())!.x)
    .toBeLessThan(original.x - 20);
  expect((await card.boundingBox())!.width).toBeCloseTo(original.width, 0);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect
    .poll(async () => (await card.boundingBox())!.width)
    .toBeGreaterThan(original.width);
  await page.reload();
  // Reopening now deliberately retains the pan and pinch instead of resetting
  // the view. Prove it, then bring the region's corner handles back on screen.
  await expect
    .poll(async () => (await card.boundingBox())?.width)
    .toBeGreaterThan(original.width);
  await zoomTo(page, '50%');
  const region = snapshot().data.regions[0],
    before = snapshot();
  const label = page.locator(`[data-region-title="${region.id}"]`);
  const pos = (await label.boundingBox())!;
  await page.mouse.move(
    canvas.x + canvas.width - 140,
    canvas.y + canvas.height - 160,
  );
  // React Flow translates the canvas by half the wheel delta.
  await page.mouse.wheel(
    2 * (pos.x - canvas.x - 175),
    2 * (pos.y - canvas.y - 115),
  );
  await expect
    .poll(async () => (await label.boundingBox())!.x)
    .toBeGreaterThan(canvas.x + 40);
  await openRegion(page, region.id);
  await page.getByRole('button', { name: '关闭区域管理' }).click();
  const path = page.locator(`[data-region-id="${region.id}"]`);
  const savedResize = async (previous: string) => {
    const currentPath = () => snapshot().data.regions[0].path;
    await expect.poll(currentPath).not.toBe(previous);
    // A resize preview can still occupy the handle while the mutation
    // response travels back from SQLite. Wait for the committed view.
    await expect(page.locator('.save-status')).toHaveText('已保存');
    const saved = currentPath();
    await expect(path).toHaveAttribute('d', saved);
    return saved;
  };
  const bbox = () =>
    path.evaluate((e) => {
      const b = (e as SVGGraphicsElement).getBBox();
      return { x: b.x, y: b.y, width: b.width, height: b.height };
    });
  const b0 = await bbox();
  let handle = page.getByRole('button', { name: '缩放区域 se', exact: true });
  let hb = (await handle.boundingBox())!;
  // Corners resize freely like cards; Shift keeps the proportions.
  await page.mouse.move(hb.x + 5, hb.y + 5);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(hb.x + 65, hb.y + 45, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const ratioPath = await savedResize(region.path);
  const b1 = await bbox();
  expect(b1.width / b1.height).toBeCloseTo(b0.width / b0.height, 3);
  hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + 12, hb.y + 12);
  await page.mouse.down();
  await page.mouse.move(hb.x + 52, hb.y + 12, { steps: 6 });
  await page.mouse.up();
  await savedResize(ratioPath);
  const free = await bbox();
  expect(free.width).toBeGreaterThan(b1.width + 30);
  expect(free.height).toBeCloseTo(b1.height, 1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => snapshot().data.regions[0].path).toBe(ratioPath);
  // The CLI sees SQLite commit before React moves the handles. Hit the
  // restored edge, not the previous position of the free-resize preview.
  await expect(path).toHaveAttribute('d', ratioPath);
  expect(snapshot().data.cards).toEqual(before.data.cards);
  expect(snapshot().data.memberships).toEqual(before.data.memberships);
  handle = page.getByRole('button', { name: '缩放区域 e', exact: true });
  hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + 5, hb.y + 5);
  await page.mouse.down();
  await page.mouse.move(hb.x + 35, hb.y + 5, { steps: 5 });
  await page.mouse.up();
  const committed = await savedResize(ratioPath);
  await expect
    .poll(async () => (await bbox()).width)
    .toBeGreaterThan(b1.width + 30);
  expect((await bbox()).height).toBeCloseTo(b1.height, 1);
  hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + 5, hb.y + 5);
  await page.mouse.down();
  await page.mouse.move(hb.x + 25, hb.y + 5);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(snapshot().data.regions[0].path).toBe(committed);
  await page.screenshot({ path: join(evidenceDir, 'm4-region-resize.png') });
  await page.reload();
  expect(snapshot().data.regions[0].path).toBe(committed);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(path).toHaveAttribute('d', ratioPath);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => snapshot().data.regions[0].path).toBe(region.path);
  await expect(path).toHaveAttribute('d', region.path);
});

test('M4 title uses rich formatting in place and preserves it through restart', async ({
  page,
}) => {
  const card = page.locator('[data-card-id]').first(),
    title = card.getByRole('textbox', { name: '思想卡标题', exact: true });
  await title.fill('可格式化的想法');
  await card.getByLabel('卡片标题字号').selectOption('28');
  await card.getByLabel('标题文字颜色').fill('#9c3b41');
  await card.getByRole('button', { name: '标题斜体', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect
    .poll(() => JSON.stringify(snapshot().data.cards[0].title_content_json))
    .toContain('#9c3b41');
  expect(snapshot().data.cards[0].title).toBe('可格式化的想法');
  await title.focus();
  await page.screenshot({ path: join(evidenceDir, 'm4-rich-title.png') });
  await page.reload();
  await expect(title).toHaveText('可格式化的想法');
  const span = title.locator('[data-lexical-text]').first();
  await expect(span).toHaveCSS('color', 'rgb(156, 59, 65)');
  await expect(span).toHaveCSS('font-size', '28px');
  await expect(span).toHaveCSS('font-style', 'italic');
});

test('M4 desktop project grants and real stdio connection check', async ({
  page,
}) => {
  await more(page, '连接智能体');
  const dialog = page.getByRole('dialog', { name: '连接智能体' });
  const access = dialog.getByLabel(/智能体授权/);
  await expect(access).toHaveValue('none');
  await access.selectOption('read');
  await dialog.getByRole('button', { name: '保存项目授权' }).click();
  await expect(dialog.getByRole('status')).toContainText('授权已保存');
  await dialog.getByRole('button', { name: '检查本地连接' }).click();
  await expect(dialog.getByRole('status')).toContainText('个工具可用');
  await dialog.getByText(/^手动方式/).click();
  await dialog.getByLabel('智能体客户端').selectOption('codex');
  expect(await dialog.getByLabel('智能体连接配置').inputValue()).toContain(
    '[mcp_servers.thoughtboard]',
  );
  await dialog.getByLabel('智能体客户端').selectOption('claude');
  expect(
    JSON.parse(await dialog.getByLabel('智能体连接配置').inputValue())
      .mcpServers.thoughtboard.command,
  ).toContain('thoughtboard-mcp');
  await page.screenshot({ path: join(evidenceDir, 'm4-agent-access.png') });
  await access.selectOption('none');
  await dialog.getByRole('button', { name: '保存项目授权' }).click();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe('none');
});

test('one-click agent setup writes project config, keeps user keys, matches the command and is idempotent', async ({
  page,
}) => {
  const project = join(dataDir, "论文 '项目'");
  const windows = process.platform === 'win32';
  await mkdir(join(project, '.claude'), { recursive: true });
  await writeFile(
    join(project, '.mcp.json'),
    '{\n  "zeta": 1,\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n',
  );
  await writeFile(
    join(project, '.claude', 'settings.local.json'),
    '﻿{ "permissions": { "allow": [] } }',
  );
  // Screenshots double as the illustrated guide shipped in the app
  // (apps/desktop/public/guide/img); set THOUGHTBOARD_TUTORIAL_DIR there to refresh it.
  const shots = process.env.THOUGHTBOARD_TUTORIAL_DIR ?? evidenceDir;
  // The entry lives in the top-right "更多操作" menu; show it open.
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.screenshot({
    path: join(shots, 'guide-1-toolbar.png'),
    clip: { x: 840, y: 0, width: 600, height: 340 },
  });
  await page.getByRole('menuitem', { name: '连接智能体', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '连接智能体' });
  await expect(dialog.getByLabel('智能体客户端')).toHaveValue('codex');
  await dialog.getByLabel('智能体客户端').selectOption('claude');
  await dialog.getByLabel(/智能体授权/).selectOption('read');
  await page.screenshot({ path: join(shots, 'guide-0-dialog.png') });
  // The illustrated guide ships with the app and opens over this dialog;
  // Escape closes only the guide and keeps the unsaved grant choice.
  await dialog.getByRole('button', { name: '看图解步骤' }).click();
  const guide = page.getByRole('dialog', { name: '图解：连接智能体' });
  const guidePage = page.frameLocator('.guide-frame');
  await expect(
    guidePage.getByRole('heading', { name: '三步速览，一分钟连上' }),
  ).toBeVisible();
  for (const src of await guidePage
    .locator('img')
    .evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src)))
    expect((await page.request.get(src)).ok()).toBe(true);
  await guide.getByRole('heading', { name: '图解：连接智能体' }).click();
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/智能体授权/)).toHaveValue('read');
  await dialog.getByLabel(/智能体授权/).selectOption('none');
  const setup = dialog.getByRole('button', { name: '一键配置' });
  await expect(setup).toBeDisabled();
  // A greyed-out button says what is missing, in view and on hover.
  const blocked = dialog.getByText('先在上方填写项目文件夹，就能点了');
  await expect(blocked).toBeVisible();
  await expect(setup).toHaveAttribute('title', /项目文件夹/);
  // Explorer's “复制为路径” adds quotes; they are accepted.
  await dialog.getByLabel('项目文件夹', { exact: true }).fill(`"${project}"`);
  await expect(blocked).toHaveCount(0);
  await expect(setup).toBeEnabled();
  const section = dialog.getByRole('region', { name: '一键连接' });
  await section.screenshot({ path: join(shots, 'guide-2-choose.png') });
  await dialog
    .getByText(
      windows
        ? '手动方式：PowerShell 命令或配置文本'
        : '手动方式：终端命令或配置文本',
    )
    .click();
  const command = dialog.getByLabel(
    windows ? 'PowerShell 配置命令' : '终端配置命令',
  );
  await expect(command).toHaveValue(/setup --client claude --scope project/);
  expect(await command.inputValue()).toContain('thoughtboard-mcp');
  await setup.click();
  const result = dialog.getByLabel('配置结果');
  await expect(result).toContainText('已更新');
  await expect(result).toContainText('原文件已备份');
  await expect(result).toContainText('列出 thoughtboard 获准的项目');
  await section.screenshot({ path: join(shots, 'guide-3-result.png') });
  await dialog
    .locator('details.agent-manual')
    .screenshot({ path: join(shots, 'guide-4-manual.png') });
  const mcpText = await readFile(join(project, '.mcp.json'), 'utf8');
  expect(mcpText.startsWith('{\n  "zeta": 1,\n  "mcpServers": {')).toBe(true);
  const mcp = JSON.parse(mcpText);
  expect(mcp.mcpServers.other).toEqual({ command: 'x' });
  expect(mcp.mcpServers.thoughtboard.args).toContain('--allow-write');
  expect(mcp.mcpServers.thoughtboard.args.at(-1)).toBe('claude');
  const settingsText = await readFile(
    join(project, '.claude', 'settings.local.json'),
    'utf8',
  );
  expect(settingsText.startsWith('﻿')).toBe(true);
  expect(JSON.parse(settingsText.slice(1))).toEqual({
    permissions: { allow: [] },
    enabledMcpjsonServers: ['thoughtboard'],
  });
  // The copyable command runs the same logic: a second run changes nothing.
  const commandText = await command.inputValue();
  const shellArgs = windows
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
          commandText +
          '; exit $LASTEXITCODE',
      ]
    : ['-c', commandText];
  const rerun = spawnSync(windows ? 'powershell.exe' : '/bin/sh', shellArgs, {
    encoding: 'utf8',
    env: { ...process.env, THOUGHTBOARD_SETUP_HOME: join(dataDir, 'home') },
  });
  expect(rerun.status, rerun.stderr).toBe(0);
  expect(rerun.stdout).toContain('无需修改');
  expect(await readFile(join(project, '.mcp.json'), 'utf8')).toBe(mcpText);
  // "All folders" writes only into the (isolated) home.
  await dialog.getByText('所有文件夹', { exact: true }).click();
  await setup.click();
  await expect(result).toContainText('.claude.json');
  const home = JSON.parse(
    await readFile(join(dataDir, 'home', '.claude.json'), 'utf8'),
  );
  expect(home.mcpServers.thoughtboard.command).toContain('thoughtboard-mcp');
  // A broken file is reported and left untouched.
  await writeFile(join(project, '.mcp.json'), '{ broken');
  await dialog.getByText('只在一个项目文件夹（推荐）').click();
  await setup.click();
  await expect(dialog.getByRole('alert')).toContainText('不是有效 JSON');
  expect(await readFile(join(project, '.mcp.json'), 'utf8')).toBe('{ broken');
});

test('Antigravity sets up local stdio in either scope and respects live grants', async ({
  page,
}) => {
  const project = join(dataDir, "论文 '示例'");
  const file = join(project, '.agents', 'mcp_config.json');
  const globalFile = join(
    dataDir,
    'home',
    '.gemini',
    'config',
    'mcp_config.json',
  );
  await mkdir(join(project, '.agents'), { recursive: true });
  const original = '{"mcpServers":{"keep":{"command":"unchanged"}}}';
  await writeFile(file, original);
  await more(page, '连接智能体');
  const dialog = page.getByRole('dialog', { name: '连接智能体' });
  const selector = dialog.getByLabel('智能体客户端');
  await selector.selectOption({ label: 'Antigravity' });
  const section = dialog.getByRole('region', { name: '一键连接' });
  await expect(section).toContainText('.agents/mcp_config.json');
  const setup = section.getByRole('button', { name: '一键配置' });
  await expect(setup).toBeDisabled();
  await section.screenshot({
    path: join(evidenceDir, 'antigravity-setup.png'),
  });
  await dialog.getByLabel('项目文件夹', { exact: true }).fill(project);
  await dialog.getByText(/^手动方式/).click();
  const command = dialog.getByLabel(/终端配置命令|PowerShell 配置命令/);
  await expect(command).toHaveValue(
    /setup --client antigravity --scope project/,
  );
  const manual = JSON.parse(
    await dialog.getByLabel('智能体连接配置').inputValue(),
  );
  expect(manual.mcpServers.thoughtboard.args.slice(-2)).toEqual([
    '--client-name',
    'antigravity',
  ]);
  expect(await readFile(file, 'utf8')).toBe(original);
  await setup.click();
  const result = dialog.getByLabel('配置结果');
  await expect(result).toContainText('刷新 MCP Servers');
  await expect(result).toContainText('原文件已备份');
  const config = JSON.parse(await readFile(file, 'utf8'));
  expect(config.mcpServers.keep.command).toBe('unchanged');
  const cfg = config.mcpServers.thoughtboard;
  expect(cfg).toEqual(manual.mcpServers.thoughtboard);
  await setup.click();
  await expect(result).toContainText('无需修改');
  await expect(readFile(globalFile)).rejects.toMatchObject({ code: 'ENOENT' });

  // Launch the configured program, without relying on an installed client.
  const client = configuredClient(cfg.command, cfg.args);
  try {
    await client.initialize();
    const list = async () => (await client.call('tb_list_workspaces')).data;
    expect(await list()).toEqual([]);
    const grant = dialog.getByLabel(/智能体授权/).first();
    const save = dialog.getByRole('button', { name: '保存项目授权' });
    await grant.selectOption('read');
    await save.click();
    await expect.poll(list).toHaveLength(1);
    const denied = await client.call('tb_create_board', {
      workspace_id: snapshot().data.workspaces[0].id,
      name: 'Denied',
      command_id: randomUUID(),
    });
    expect(denied.error.code).toBe('READ_ONLY_SCOPE');
    await grant.selectOption('none');
    await save.click();
    await expect.poll(list).toEqual([]);
    await dialog.getByRole('button', { name: '刷新客户端记录' }).click();
    await expect(dialog.getByLabel('连接状态')).toContainText('antigravity');
  } finally {
    await client.close();
  }
  await dialog.getByText('所有文件夹', { exact: true }).click();
  await expect(command).toHaveValue(/setup --client antigravity --scope user/);
  await expect(section).toContainText(
    /\.gemini[\\/]config[\\/]mcp_config\.json/,
  );
  await setup.click();
  await expect(result).toContainText('已创建');
  expect(JSON.parse(await readFile(globalFile, 'utf8'))).toEqual(manual);
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await more(page, '连接智能体');
  await expect(selector).toHaveValue('antigravity');
  await expect(dialog.getByLabel('项目文件夹', { exact: true })).toHaveCount(0);
  await selector.selectOption('codex');
  await expect(dialog.getByLabel('项目文件夹', { exact: true })).toHaveValue(
    project,
  );
  await expect(result).toHaveCount(0);
});

test('M4 agent authorization saves on completion and guards close, Escape and failed saves', async ({
  page,
}) => {
  const open = () => more(page, '连接智能体');
  await open();
  const dialog = page.getByRole('dialog', { name: '连接智能体' }),
    access = dialog.getByLabel(/智能体授权/);
  await access.selectOption('write');
  await expect(dialog).toContainText('授权选择尚未保存');
  await dialog.getByRole('button', { name: '保存并完成', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe(
    'write',
  );
  await open();
  await access.selectOption('none');
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await expect(dialog.getByRole('alert')).toContainText('授权选择尚未保存');
  await page.screenshot({
    path: join(evidenceDir, 'm4-agent-permission-close.png'),
  });
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe(
    'write',
  );
  await dialog.getByRole('button', { name: '继续设置' }).click();
  await page.keyboard.press('Escape');
  await expect(
    dialog.getByRole('button', { name: '保存并关闭' }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: '保存并关闭' }).click();
  await expect(dialog).toHaveCount(0);
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe('none');
  await open();
  await access.selectOption('write');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '放弃未保存修改' }).click();
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe('none');
  await open();
  await access.selectOption('read');
  const currentAccess = JSON.parse(bridge('get_agent_access').body);
  bridge('set_agent_access', {
    expectedRevision: currentAccess.revision,
    grants: currentAccess.data.map((item: { workspace_id: string }) => ({
      workspace_id: item.workspace_id,
      mode: 'write',
    })),
  });
  await dialog.getByRole('button', { name: '保存并完成' }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    '授权已被另一个窗口更新',
  );
  await expect(dialog).toBeVisible();
  await expect(access).toHaveValue('read');
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe(
    'write',
  );
  await page.screenshot({
    path: join(evidenceDir, 'm4-agent-permission-guard.png'),
  });
  await dialog
    .getByRole('button', { name: '载入最新授权，放弃本次选择' })
    .click();
  await expect(access).toHaveValue('write');
  await access.selectOption('none');
  await dialog.getByRole('button', { name: '保存并完成' }).click();
  await expect(dialog).toHaveCount(0);
  expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe('none');
});

test('M4 region references flush edits, locate exact objects and identify stale or foreign references', async ({
  page,
  context,
  browserName,
}) => {
  await context.grantPermissions(
    browserName === 'webkit'
      ? ['clipboard-read']
      : ['clipboard-read', 'clipboard-write'],
  );
  const original = snapshot().data.regions[0];
  await openRegion(page, original.id);
  const panel = page.getByRole('complementary', { name: '区域管理' });
  await panel.getByLabel('区域名称').fill('精确的区域引用');
  await panel.getByRole('button', { name: '复制引用给智能体' }).click();
  await expect(page.locator('.toast')).toContainText('已复制区域引用');
  const reference = await page.evaluate(() => navigator.clipboard.readText());
  expect(reference).toMatch(/^thoughtboard:/);
  const saved = snapshot().data.regions.find(
    (item) => item.id === original.id,
  )!;
  expect(saved.name).toBe('精确的区域引用');
  const resolved = JSON.parse(
    bridge('resolve_object_reference', { reference }).body,
  ).data;
  expect(resolved.id).toBe(original.id);
  expect(resolved.referenced_revision).toBe(saved.revision);
  domain({
    kind: 'create_region',
    board_id: original.board_id,
    name: saved.name,
    path: 'M1800 100 L2200 100 L2200 500 L1800 500 Z',
  });
  domain({
    kind: 'style_region',
    id: original.id,
    expected_revision: saved.revision,
    name: '区域已更新',
    description: saved.description,
    color: saved.color,
    fill_visible: saved.fill_visible,
    fill_opacity: saved.fill_opacity,
    border_visible: saved.border_visible,
    label_visible: saved.label_visible,
    label_font_size: saved.label_font_size,
  });
  await more(page, '按引用定位');
  let locator = page.getByRole('dialog', { name: '按引用定位' });
  await locator
    .getByLabel('对象引用')
    .fill(`请定位这个区域：\`${reference}\`。`);
  await locator.getByRole('button', { name: '定位对象' }).click();
  await expect(locator).toHaveCount(0);
  await expect(panel.getByLabel('区域名称')).toHaveValue('区域已更新');
  await expect(page.locator('.toast')).toContainText('显示最新内容');
  await more(page, '按引用定位');
  await locator
    .getByLabel('对象引用')
    .fill(`这是 [讨论过的区域](${reference})，请打开。`);
  await locator.getByRole('button', { name: '定位对象' }).click();
  await expect(locator).toHaveCount(0);
  await expect(panel.getByLabel('区域名称')).toHaveValue('区域已更新');
  await page.screenshot({ path: join(evidenceDir, 'm4-region-reference.png') });
  const otherDir = await mkdtemp(join(tmpdir(), 'thoughtboard-reference-'));
  try {
    spawnSync(binary, ['--data-dir', otherDir, 'init-demo'], {
      encoding: 'utf8',
    });
    const readOther = (command: string, args = {}) =>
      JSON.parse(
        spawnSync(binary, ['--data-dir', otherDir, 'bridge'], {
          input: JSON.stringify({ command, args }),
          encoding: 'utf8',
        }).stdout,
      );
    const foreign = readOther('get_object_reference', {
      kind: 'region',
      id: readOther('get_snapshot').data.regions[0].id,
    }).data.reference;
    await more(page, '按引用定位');
    locator = page.getByRole('dialog', { name: '按引用定位' });
    await locator.getByLabel('对象引用').fill(foreign);
    await locator.getByRole('button', { name: '定位对象' }).click();
    await expect(locator.getByRole('alert')).toContainText('资料库');
    await expect(locator).toBeVisible();
  } finally {
    await rm(otherDir, { recursive: true, force: true });
  }
});

test('M4 failed draft flush never copies a region reference', async ({
  page,
  context,
  browserName,
}) => {
  await context.grantPermissions(
    browserName === 'webkit'
      ? ['clipboard-read']
      : ['clipboard-read', 'clipboard-write'],
  );
  await page.evaluate(() => navigator.clipboard.writeText('keep-clipboard'));
  const region = snapshot().data.regions[0];
  await openRegion(page, region.id);
  await page.route('**/__test_bridge', async (route) => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'execute' && args.command.action.kind === 'style_region')
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'CONFLICT', message: 'draft conflict' },
        }),
      });
    else await route.fallback();
  });
  const panel = page.getByRole('complementary', { name: '区域管理' });
  await panel.getByLabel('区域名称').fill('尚未保存的区域');
  await panel.getByRole('button', { name: '复制引用给智能体' }).click();
  await expect(
    page.getByText('还有未保存的修改，请先处理卡片或区域中的提示。'),
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'keep-clipboard',
  );
  expect(snapshot().data.regions[0].name).toBe(region.name);
});

test('M4 agent receipts show committed batch changes, locate cards and preserve one-step undo', async ({
  page,
}) => {
  const access = JSON.parse(bridge('get_agent_access').body);
  const cards = snapshot().data.cards,
    historyBefore = snapshot().data.history.undo_count;
  const client = mcpClient(dataDir, true, mcpExecutable);
  await client.initialize();
  try {
    // Commit after the GUI reads a user event but before it fetches the
    // corresponding snapshot. The next poll must still deliver the AI receipt.
    let applied = false;
    await page.route('**/__test_bridge', async (route) => {
      const { command, args } = route.request().postDataJSON();
      if (applied || command !== 'get_changes') return route.fallback();
      const pageOfChanges = bridge(command, args);
      if (JSON.parse(pageOfChanges.body).data.length) {
        const result = await client.call('tb_apply_batch', {
          command_id: randomUUID(),
          commands: cards.map((card, index) => ({
            key: `card${index}`,
            action: {
              kind: 'update_card',
              id: card.id,
              expected_revision: card.revision,
              patch: { title: `可核对的批次 ${index + 1}` },
            },
          })),
        });
        expect(result.ok).toBe(true);
        applied = true;
      }
      await route.fulfill({
        ...pageOfChanges,
        contentType: 'application/json',
      });
    });
    bridge('set_agent_access', {
      expectedRevision: access.revision,
      grants: access.data.map((item: { workspace_id: string }) => ({
        workspace_id: item.workspace_id,
        mode: 'write',
      })),
    });
    await expect(page.locator('.toast')).toContainText('已载入外部修改');
    await page
      .locator('.toast')
      .getByRole('button', { name: '查看改动' })
      .click();
    const dialog = page.getByRole('dialog', { name: '查看改动' });
    await expect(dialog).toContainText('智能体批量编辑');
    await expect(dialog).toContainText('可核对的批次 1');
    await expect(dialog).toContainText('可核对的批次 2');
    await dialog.getByText('查看内容变化摘要', { exact: true }).first().click();
    await expect(dialog).toContainText('修改前');
    await expect(dialog).toContainText('温度场的差异');
    await page.screenshot({
      path: join(evidenceDir, 'm4-agent-change-receipt.png'),
    });
    await dialog.getByRole('button', { name: '定位思想卡' }).first().click();
    await expect(dialog).toHaveCount(0);
    expect(snapshot().data.history.undo_count).toBe(historyBefore + 1);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect
      .poll(() => snapshot().data.cards.map((card) => card.title))
      .toEqual(cards.map((card) => card.title));
    await page.reload();
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect
      .poll(() =>
        snapshot().data.cards.every((card) =>
          card.title.startsWith('可核对的批次'),
        ),
      )
      .toBe(true);
  } finally {
    await client.close();
  }
});

test('M4 component check is distinct from observed external client requests', async ({
  page,
}) => {
  await more(page, '连接智能体');
  const dialog = page.getByRole('dialog', { name: '连接智能体' });
  await expect(dialog.getByRole('region', { name: '连接状态' })).toContainText(
    '尚无外部客户端请求记录',
  );
  await dialog.getByRole('button', { name: '检查本地连接' }).click();
  await expect(dialog.getByRole('status')).toContainText(
    '不代表外部客户端已连接',
  );
  await expect(dialog.getByRole('region', { name: '连接状态' })).toContainText(
    '尚无外部客户端请求记录',
  );
  const client = mcpClient(dataDir, false, mcpExecutable);
  await client.initialize();
  try {
    await client.call('tb_list_workspaces');
    await dialog.getByRole('button', { name: '刷新客户端记录' }).click();
    await expect(
      dialog.getByRole('region', { name: '连接状态' }),
    ).toContainText('最近请求');
    await expect(
      dialog.getByRole('region', { name: '连接状态' }),
    ).toContainText('不表示请求成功或客户端现在仍在线');
    await page.screenshot({
      path: join(evidenceDir, 'm4-agent-connection-status.png'),
    });
  } finally {
    await client.close();
  }
});

test('M4 external deletion keeps an unsaved card draft visible until explicitly discarded', async ({
  page,
}) => {
  const old = snapshot().data.cards[0],
    card = page.locator(`[data-card-id="${old.id}"]`),
    editor = card.getByRole('textbox', { name: '思想卡正文' });
  await editor.fill('删除竞争中必须保留的草稿');
  const state = snapshot(),
    latest = state.data.cards.find((c) => c.id === old.id)!;
  domain({
    kind: 'delete_card',
    id: old.id,
    expected_revision: latest.revision,
    expected_change_seq: state.change_seq,
  });
  await expect(card.getByRole('alert')).toContainText('卡片已在外部删除');
  await expect(editor).toContainText('删除竞争中必须保留的草稿');
  await page.getByRole('button', { name: '项目首页', exact: true }).click();
  await expect(editor).toBeVisible();
  await card.getByRole('button', { name: '放弃草稿并载入已保存版本' }).click();
  await expect(card).toHaveCount(0);
});

test('M4 region conflict merges only edited appearance fields after explicit review', async ({
  page,
}) => {
  const r = snapshot().data.regions[0];
  await openRegion(page, r.id);
  const panel = page.getByRole('complementary', { name: '区域管理' });
  await panel.getByLabel('区域名称', { exact: true }).fill('我的本地名称');
  domain({
    kind: 'style_region',
    id: r.id,
    expected_revision: r.revision,
    name: r.name,
    description: '外部新增的说明',
    color: '#a34545',
    fill_visible: r.fill_visible,
    fill_opacity: r.fill_opacity,
    border_visible: r.border_visible,
    label_visible: r.label_visible,
    label_font_size: r.label_font_size,
  });
  await expect(panel.getByRole('alert')).toContainText('资料已被其他进程修改');
  await expect(panel.getByRole('alert')).toContainText('外部新增的说明');
  await panel.getByRole('button', { name: '在最新外观上应用我的修改' }).click();
  await expect.poll(() => snapshot().data.regions[0].name).toBe('我的本地名称');
  expect(snapshot().data.regions[0].color).toBe('#a34545');
  expect(snapshot().data.regions[0].description).toBe('外部新增的说明');
});

test('region note opens from the thought bubble beside the title and persists', async ({
  page,
}) => {
  const region = snapshot().data.regions[0];
  const title = page.locator(`[data-region-title="${region.id}"]`);
  await title.click();
  const bubble = page.getByRole('button', { name: '区域说明', exact: true });
  await bubble.click();
  const note = page.getByRole('dialog', { name: '区域说明' });
  const stepsBefore = snapshot().data.history.undo_count;
  // Typed key by key: the note saves once after the pause, not per keystroke.
  const field = note.getByLabel('区域说明内容');
  await field.press('ControlOrMeta+a');
  await field.pressSequentially('先比较温度梯度，再看裂纹位置。', {
    delay: 40,
  });
  await expect(note.getByText('已保存')).toBeVisible();
  await expect
    .poll(() => snapshot().data.regions[0].description)
    .toBe('先比较温度梯度，再看裂纹位置。');
  expect(snapshot().data.history.undo_count).toBe(stepsBefore + 1);
  await note.getByRole('button', { name: '完成' }).click();
  await expect(note).toHaveCount(0);
  // Deselected, the bubble stays as a hint that this region has a note.
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.click(canvas.x + 100, canvas.y + canvas.height - 100);
  await expect(page.locator('.region-drag-grip')).toHaveCount(0);
  // Hovering shows the note in the app's own soft tooltip.
  await bubble.hover();
  await expect(bubble.locator('.region-note-tip')).toHaveText(
    '先比较温度梯度，再看裂纹位置。',
  );
  await page.screenshot({ path: join(evidenceDir, 'region-note-bubble.png') });
  await page.reload();
  await page.getByRole('button', { name: '区域说明', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: '区域说明' }).getByLabel('区域说明内容'),
  ).toHaveValue('先比较温度梯度，再看裂纹位置。');
});

test('card menu joins and leaves a region; the colour bar and format bar follow', async ({
  page,
}) => {
  const data = snapshot().data,
    region = data.regions[0];
  const outsider = data.cards.find(
    (c) =>
      !data.memberships.some(
        (m) => m.card_id === c.id && m.source !== 'manual_exclude',
      ),
  )!;
  const card = page.locator(`[data-card-id="${outsider.id}"]`);
  await expect(card.locator('.card-member-bar')).toHaveCount(0);
  await card.hover();
  await card.getByRole('button', { name: '卡片操作', exact: true }).click();
  await page
    .getByRole('menuitemcheckbox', { name: region.name, exact: true })
    .click();
  await expect
    .poll(() =>
      snapshot().data.memberships.some(
        (m) =>
          m.card_id === outsider.id &&
          m.region_id === region.id &&
          m.source === 'manual_include',
      ),
    )
    .toBe(true);
  await expect(card.locator('.card-member-bar')).toHaveCount(1);
  // The body format bar floats outside the card, above every region title.
  const tools = card.locator('.editor-tools');
  await expect(tools).toBeVisible();
  const box = (await card.boundingBox())!,
    bar = (await tools.boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(box.y);
  const top = await tools.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(
      document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
    );
  });
  expect(top).toBe(true);
  await card.getByRole('button', { name: '卡片操作', exact: true }).click();
  await page
    .getByRole('menuitemcheckbox', { name: region.name, exact: true })
    .click();
  await expect(card.locator('.card-member-bar')).toHaveCount(0);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(card.locator('.card-member-bar')).toHaveCount(1);
  // Redo leaves again, and the saved membership agrees with the colour bar.
  const source = () =>
    snapshot().data.memberships.find(
      (m) => m.card_id === outsider.id && m.region_id === region.id,
    )?.source;
  expect(source()).toBe('manual_include');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(card.locator('.card-member-bar')).toHaveCount(0);
  expect(source()).toBe('manual_exclude');
  // A change from another process moves the region on; the menu still works
  // from the newest revision instead of overwriting or failing silently.
  const latest = snapshot().data.regions.find((r) => r.id === region.id)!;
  domain({
    kind: 'style_region',
    id: latest.id,
    expected_revision: latest.revision,
    name: '外部改过名字的区域',
    description: latest.description,
    color: latest.color,
    fill_visible: latest.fill_visible,
    fill_opacity: latest.fill_opacity,
    border_visible: latest.border_visible,
    label_visible: latest.label_visible,
    label_font_size: latest.label_font_size,
  });
  await card.hover();
  await card.getByRole('button', { name: '卡片操作', exact: true }).click();
  await page
    .getByRole('menuitemcheckbox', { name: '外部改过名字的区域', exact: true })
    .click();
  await expect(card.locator('.card-member-bar')).toHaveCount(1);
  expect(source()).toBe('manual_include');
  expect(snapshot().data.regions.find((r) => r.id === region.id)!.name).toBe(
    '外部改过名字的区域',
  );
});

test('a region deleted elsewhere while its note is being typed does not leave the board unsaved', async ({
  page,
}) => {
  const region = snapshot().data.regions[0];
  await page.locator(`[data-region-title="${region.id}"]`).click();
  await page.getByRole('button', { name: '区域说明', exact: true }).click();
  const note = page.getByRole('dialog', { name: '区域说明' });
  // Hold the note's autosave in flight so another process can delete the
  // region first; the save then fails and the note disappears with it.
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>((done) => (release = done)),
    saving = new Promise<void>((done) => (reached = done));
  await page.route('**/__test_bridge', async (route) => {
    if (route.request().postData()?.includes('style_region')) {
      reached();
      await held;
    }
    await route.fallback();
  });
  await note.getByLabel('区域说明内容').fill('还没来得及保存的说明');
  await saving;
  domain({
    kind: 'delete_region',
    id: region.id,
    expected_revision: region.revision,
  });
  release();
  expect(snapshot().data.regions.some((r) => r.id === region.id)).toBe(false);
  await expect(note).toHaveCount(0);
  // The next successful edit clears any sync notice; nothing may stay pending.
  await page.getByRole('button', { name: '＋ 思想卡', exact: true }).click();
  await expect(page.locator('.save-status')).toHaveText('已保存');
});

test('M6 archive folders distinguish exported files from the active library', async ({
  page,
}) => {
  const folderRequests: boolean[] = [];
  const path = join(dataDir, '全部项目和文献.thoughtpack');
  await page.route('**/__test_bridge', async (route) => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'choose_pack_file') {
      expect(args.save).toBe(true);
      return route.fulfill({ json: path });
    }
    if (command !== 'open_storage_folder') return route.fallback();
    // Browser runs never open the user's Finder/Explorer. Native Rust tests
    // independently exercise the verified export and the directory preference.
    expect(Object.keys(args)).toEqual(['library']);
    folderRequests.push(args.library);
    if (folderRequests.length === 1) {
      return route.fulfill({
        status: 400,
        json: { error: { message: '上次存档文件夹已移动或无法访问。' } },
      });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await more(page, '打开存档文件夹');
  await expect(page.getByRole('alert')).toContainText('已移动或无法访问');
  await page.getByRole('button', { name: '关闭提示' }).click();
  await more(page, '导出项目文件');
  const dialog = page.getByRole('dialog');
  const archive = dialog.getByRole('button', {
    name: '打开存档文件夹',
    exact: true,
  });
  await dialog.getByLabel('备份全部项目和全局文献库').check();
  await expect(archive).toBeEnabled();
  await dialog.getByRole('button', { name: '选择保存位置' }).click();
  await expect(dialog).toContainText('已导出并通过校验');
  expect(JSON.parse(bridge('preview_pack', { path }).body).counts.cards).toBe(
    2,
  );
  await archive.click();
  await expect.poll(() => folderRequests).toEqual([false, false]);
  await dialog.getByRole('button', { name: '完成' }).click();
  await more(page, '使用帮助');
  await dialog.getByRole('button', { name: '备份与隐私' }).click();
  await archive.click();
  await expect.poll(() => folderRequests.length).toBe(3);
  await dialog.getByRole('button', { name: '打开本机资料库文件夹' }).click();
  await expect.poll(() => folderRequests).toEqual([false, false, false, true]);
  await dialog.screenshot({
    path: join(evidenceDir, 'm6-storage-folders.png'),
  });
  await dialog.getByRole('button', { name: '关闭对话框' }).click();
  await page.getByRole('button', { name: '项目首页', exact: true }).click();
  await page
    .getByRole('button', { name: '打开存档文件夹', exact: true })
    .click();
  await expect
    .poll(() => folderRequests)
    .toEqual([false, false, false, true, false]);
});

test('M5 project sharing opens a verified file on a clean recipient and restores the canvas', async ({
  page,
}) => {
  const origin = dataDir;
  const recipient = await mkdtemp(join(tmpdir(), 'thoughtboard-recipient-'));
  const path = join(origin, '分享 测试.thoughtpack');
  try {
    await page.route('**/__test_bridge', async (route) => {
      if (route.request().postDataJSON().command !== 'choose_pack_file')
        return route.fallback();
      await route.fulfill({ json: path });
    });
    await more(page, '导出项目文件');
    let dialog = page.getByRole('dialog', { name: '导出项目文件' });
    await expect(dialog.getByLabel('单个项目')).toBeChecked();
    await expect(dialog).toContainText('2 张思想卡');
    await dialog.getByRole('button', { name: '选择保存位置' }).click();
    await expect(dialog).toContainText('已导出并通过校验');
    await dialog.getByRole('button', { name: '完成' }).click();
    // Finish requests from the old document before switching the test library.
    await page.goto('about:blank');
    dataDir = recipient;
    await page.goto('/');
    await page.getByRole('button', { name: '打开项目文件' }).click();
    dialog = page.getByRole('dialog', { name: '打开项目文件' });
    await dialog.getByRole('button', { name: '选择项目文件' }).click();
    await expect(dialog).toContainText('只读预览 · 校验通过');
    await dialog.locator('.pack-preview summary').first().click();
    await expect(dialog).toContainText('温度场的差异');
    expect(snapshot().data.workspaces).toHaveLength(0);
    await page.screenshot({ path: join(evidenceDir, 'm5-pack-preview.png') });
    await dialog.getByRole('button', { name: '恢复并打开' }).click();
    await expect(
      page.getByRole('heading', { name: '温度场的差异' }),
    ).toBeVisible();
    await expect(page.locator('[data-card-id]')).toHaveCount(2);
    expect(snapshot().data.edges).toHaveLength(1);
    await page.reload();
    await expect(page.locator('[data-card-id]')).toHaveCount(2);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '预览示例项目' }),
    ).toBeVisible();
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(page.locator('[data-card-id]')).toHaveCount(2);
  } finally {
    if (!page.isClosed()) await page.goto('about:blank');
    dataDir = origin;
    await rm(recipient, { recursive: true, force: true });
  }
});

test('M5 other-client guide launches its generated stdio command and reads the granted projects', async ({
  page,
}) => {
  await more(page, '连接智能体');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('智能体客户端').selectOption('other');
  await dialog.getByLabel('使用的客户端').selectOption('workbuddy');
  await dialog.getByRole('button', { name: '查看说明与配置' }).click();
  const area = dialog.getByRole('textbox', { name: '给智能体的连接说明' });
  const instructions = await area.inputValue();
  const cfg = JSON.parse(
    instructions.split('\n\n').find((s) => s.startsWith('{'))!,
  ).mcpServers.thoughtboard;
  expect(cfg.args).not.toContain('--allow-write');
  const client = configuredClient(cfg.command, cfg.args);
  try {
    await client.initialize();
    const tools = await client.request('tools/list');
    expect(tools.tools.map((t: { name: string }) => t.name)).toContain(
      'tb_list_workspaces',
    );
    const list = async () =>
      (
        await client.request('tools/call', {
          name: 'tb_list_workspaces',
          arguments: {},
        })
      ).structuredContent;
    expect((await list()).data).toHaveLength(0);
    await dialog
      .getByLabel(/智能体授权/)
      .first()
      .selectOption('read');
    await dialog.getByRole('button', { name: '保存项目授权' }).click();
    await expect.poll(async () => (await list()).data.length).toBe(1);
    await dialog.getByRole('button', { name: '检查本地连接' }).click();
    await expect(dialog.getByLabel('连接状态')).toContainText('workbuddy');
    await page.screenshot({ path: join(evidenceDir, 'm5-other-agent.png') });
    await dialog.getByLabel('使用的客户端').selectOption('deepseek');
    await expect(area).toHaveValue(/@deepseek-ai\/dsh-mcp-client/);
    await dialog.getByLabel('使用的客户端').selectOption('doubao');
    await expect(area).toHaveValue(/远程服务地址/);
  } finally {
    await client.close();
  }
});

test('M5 appearance scales controls and reading weight independently and persists across restart', async ({
  page,
}) => {
  const old = snapshot().data.cards;
  await page.setViewportSize({ width: 1050, height: 720 });
  const initial = await page
    .getByRole('button', { name: '项目首页', exact: true })
    .boundingBox();
  await more(page, '显示设置');
  const dialog = page.getByRole('dialog', { name: '显示设置' });
  await dialog.getByRole('button', { name: '125%' }).click();
  await dialog.getByRole('button', { name: '适中', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '125%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dialog.locator('.reading-sample p')).toHaveCSS(
    'font-weight',
    '500',
  );
  await page.screenshot({ path: join(evidenceDir, 'm5-appearance.png') });
  await dialog.getByRole('button', { name: '完成' }).click();
  const bigger = await page
    .getByRole('button', { name: '项目首页', exact: true })
    .boundingBox();
  expect(bigger!.width).toBeGreaterThan(initial!.width * 1.18);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-weight', 'medium');
  await expect(page.locator('html')).toHaveAttribute('data-ui-scale', '125');
  await more(page, '显示设置');
  await dialog.getByRole('button', { name: '150%' }).click();
  await dialog.getByRole('button', { name: '加粗', exact: true }).click();
  await expect(dialog.locator('.reading-sample p')).toHaveCSS(
    'font-weight',
    '600',
  );
  await dialog.getByRole('button', { name: '恢复默认' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-ui-scale', '100');
  await expect(dialog.locator('.reading-sample p')).toHaveCSS(
    'font-weight',
    '400',
  );
  expect(snapshot().data.cards).toEqual(old);
});

test('Reading 01 · toolbar placement, immediate typing and input-local undo for both keyboard paths', async ({
  page,
}) => {
  const add = page.getByRole('button', { name: '＋ 思想卡', exact: true });
  const count = snapshot().data.cards.length;
  await add.click();
  const focused = page.locator('.editor-content:focus');
  await expect(focused).toHaveCount(1);
  await page.keyboard.insertText('第一句直接输入');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect
    .poll(() =>
      snapshot().data.cards.some((c) =>
        c.plain_text.includes('第一句直接输入'),
      ),
    )
    .toBe(true);
  for (let i = 1; i < 8; i++) {
    await add.click();
    await expect(page.locator('[data-card-id]')).toHaveCount(count + i + 1);
    await expect(focused).toHaveCount(1);
  }
  const before = snapshot().data;
  const fresh = before.cards.filter((c) => c.title === '新的想法');
  expect(fresh).toHaveLength(8);
  for (const c of fresh)
    expect(
      before.cards.some(
        (b) =>
          b.id !== c.id &&
          b.x < c.x + c.width &&
          c.x < b.x + b.width &&
          b.y < c.y + c.height &&
          c.y < b.y + b.height,
      ),
    ).toBe(false);
  const box = page.getByLabel('搜索文献', { exact: true });
  for (const chord of ['Meta+z', 'Control+z', 'Control+y', 'Meta+Shift+z']) {
    await box.fill('');
    await box.pressSequentially('Heat3');
    await box.press(chord);
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('thoughtboard-history', { detail: { redo: false } }),
      ),
    );
    await page.waitForTimeout(80);
    expect(snapshot().data.history.version).toBe(before.history.version);
    expect(snapshot().data.cards.length).toBe(count + 8);
  }
  await box.clear();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(count + 7);
});
test('Reading 02 · view and last board survive home, switch and reload', async ({
  page,
}) => {
  const initial = snapshot().data.boards[0].id;
  const zoom = page.getByLabel('缩放比例', { exact: true });
  await zoomTo(page, '50%');
  await expect(zoom).toHaveText('50%');
  await page.getByRole('button', { name: '新建画板', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByLabel('名称', { exact: true })
    .fill('我的反证');
  await page.getByRole('button', { name: '保存名称' }).click();
  const boards = page.getByLabel('画板', { exact: true });
  await expect(boards).not.toHaveValue(initial);
  const next = await boards.inputValue();
  await zoomTo(page, '116%');
  await expect(zoom).toHaveText('116%');
  await page.getByRole('button', { name: '项目首页' }).click();
  await page.locator('.workspace-tile').first().click();
  await expect(boards).toHaveValue(next);
  await expect(zoom).toHaveText('116%');
  await boards.selectOption(initial);
  await expect(boards).toHaveValue(initial);
  await expect(zoom).toHaveText('50%');
  await expect
    .poll(() => snapshot().data.preferences.value.active_board)
    .toBe(initial);
  await page.reload();
  await expect(zoom).toHaveText('50%');
});

test('Reading · distant cards stay visible on first visit, preset zoom and return', async ({
  page,
}) => {
  const data = snapshot().data;
  const first = data.boards[0].id;
  const board_id = domain({
    kind: 'create_board',
    workspace_id: data.workspaces[0].id,
    name: '远处的笔记',
  }).data.id;
  const card = domain({
    kind: 'create_rich_card',
    board_id,
    title: '远处唯一的卡',
    reference_ids: [],
    x: 4200,
    y: -1900,
  }).data;
  const boards = page.getByLabel('画板', { exact: true });
  const target = page.locator(`[data-card-id="${card.id}"]`);
  await boards.selectOption(board_id);
  await expect(target).toBeInViewport({ ratio: 0.95 });
  await page.screenshot({ path: join(evidenceDir, 'distant-card.png') });
  await zoomTo(page, '116%');
  await expect(target).toBeInViewport({ ratio: 0.95 });
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 24, canvas.y + 120);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 95, canvas.y + 152, { steps: 4 });
  await page.mouse.up();
  const place = (await target.boundingBox())!;
  await boards.selectOption(first);
  await expect(target).toHaveCount(0);
  await boards.selectOption(board_id);
  await expect(target).toBeInViewport({ ratio: 0.95 });
  await expect(page.getByLabel('缩放比例', { exact: true })).toHaveText('116%');
  const after = (await target.boundingBox())!;
  expect(after.x).toBeCloseTo(place.x, 0);
  expect(after.y).toBeCloseTo(place.y, 0);
  await expect
    .poll(() => snapshot().data.preferences.value.active_board)
    .toBe(board_id);
  await page.reload();
  await expect(target).toBeInViewport({ ratio: 0.95 });
  expect((await target.boundingBox())!.x).toBeCloseTo(place.x, 0);
  expect(snapshot().data.cards.find((c) => c.id === card.id)).toMatchObject({
    x: 4200,
    y: -1900,
    revision: card.revision,
  });
});

test('Reading 03 · one-click notes, independent evidence fields, reverse lookup and keyboard return', async ({
  page,
}) => {
  const ref = page.locator('.reference').first();
  const rid = await ref.getAttribute('data-reference-id');
  await ref.locator('.capture').click();
  await expect(page.locator('.editor-content:focus')).toHaveCount(1);
  await page.keyboard.insertText('这个结论只适用于小样品');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect
    .poll(() =>
      snapshot().data.cards.some((c) => c.plain_text.includes('小样品')),
    )
    .toBe(true);
  const c = snapshot().data.cards.find((c) => c.plain_text.includes('小样品'))!;
  const card = page.locator(`[data-card-id="${c.id}"]`);
  await card.locator('.card-citations').click();
  await card.getByText('管理关联文献').click();
  const dlg = page.locator('dialog');
  await dlg.getByLabel('引用用途 1').selectOption('opposes');
  await dlg.getByLabel('出处与备注 1').fill('第 17 页 · 图 3b');
  await page.screenshot({ path: join(evidenceDir, 'reading-link.png') });
  await dlg.getByRole('button', { name: '保存关联' }).click();
  await expect(dlg).toHaveCount(0);
  expect(snapshot().data.links.find((l) => l.card_id === c.id)).toMatchObject({
    reference_id: rid,
    role: 'opposes',
    note: '第 17 页 · 图 3b',
  });
  await card.locator('.card-citations').click();
  await expect(card.locator('.source-note')).toContainText('反证 · 第 17 页');
  await page.screenshot({ path: join(evidenceDir, 'reading-note.png') });
  const filter = page.getByLabel('搜索文献', { exact: true });
  await filter.fill('图 3b');
  await expect(page.locator('.reference')).toHaveCount(1);
  await ref.locator('.heat').click();
  await expect(dlg).toContainText('反证 · 第 17 页');
  await page.screenshot({ path: join(evidenceDir, 'reading-search.png') });
  await page.keyboard.press('Escape');
  await filter.clear();
  for (const key of ['Control+f', 'Meta+f']) {
    await page.keyboard.press(key);
    const field = dlg.getByLabel('搜索思想卡', { exact: true });
    await expect(field).toBeFocused();
    await field.fill('找不到的句子');
    await expect(dlg).toContainText('没有找到');
    await field.fill('图 3b');
    await expect(dlg.locator('.search-results button')).toHaveCount(1);
    await field.press('Enter');
    await expect(card).toBeInViewport();
    await page.locator('.back-place').click();
    await expect(page.locator('.back-place')).toHaveCount(0);
  }
});
test('Reading 04 · DOI duplicates require an explicit choice, reuse leaves the original intact', async ({
  page,
}) => {
  const start = snapshot().data.references.length;
  const dlg = page.locator('dialog');
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: '添加文献', exact: true }).click();
    await dlg.getByLabel('标题', { exact: true }).fill('虚构样本 ' + i);
    await dlg
      .getByLabel('DOI', { exact: true })
      .fill(i ? 'https://doi.org/10.1234/DEMO' : '10.1234/demo');
    if (i) {
      await expect(dlg.getByText('已有相同 DOI 的文献')).toBeInViewport();
      await dlg
        .getByRole('button', { name: '复用已有文献' })
        .scrollIntoViewIfNeeded();
    }
    if (i === 1)
      await page.screenshot({
        path: join(evidenceDir, 'reading-duplicate.png'),
      });
    await dlg
      .getByRole('button', {
        name: ['保存文献', '复用已有文献', '仍另存一条'][i],
      })
      .click();
    await expect(dlg).toHaveCount(0);
    expect(snapshot().data.references.length).toBe(start + (i === 2 ? 2 : 1));
  }
  expect(snapshot().data.references.some((r) => r.title === '虚构样本 1')).toBe(
    false,
  );
});
test('Reading 05 · restored copies have distinct names and remapped reading anchors', async ({
  page,
}) => {
  const path = join(dataDir, '续读验证.thoughtpack');
  await page.route('**/__test_bridge', async (route) => {
    if (route.request().postDataJSON().command !== 'choose_pack_file')
      return route.fallback();
    await route.fulfill({ json: path });
  });
  const dlg = page.locator('dialog');
  await page.getByRole('button', { name: '新建画板', exact: true }).click();
  await dlg.getByLabel('名称', { exact: true }).fill('跨设备图表核对');
  await dlg.getByRole('button', { name: '保存名称' }).click();
  await page.getByRole('button', { name: '＋ 思想卡', exact: true }).click();
  await expect(page.locator('.editor-content:focus')).toHaveCount(1);
  await page.keyboard.insertText('续读图表位置');
  await more(page, '导出项目文件');
  await expect(dlg).toContainText('跨设备图表核对');
  await dlg.getByText('选择保存位置').click();
  await expect(dlg).toContainText('已导出并通过校验');
  await dlg.getByText('完成').click();
  const ids = new Set([
    await page.getByLabel('画板', { exact: true }).inputValue(),
  ]);
  for (let i = 1; i <= 2; i++) {
    await more(page, '打开项目文件');
    await dlg.getByText('选择项目文件', { exact: true }).click();
    await expect(dlg).toContainText('续读位置 · 跨设备图表核对');
    await expect(dlg.locator('.restore-name input')).toHaveValue(
      new RegExp('副本 ' + i + '$'),
    );
    if (i === 2) {
      await expect(dlg).toContainText('此文件已恢复过');
      await page.screenshot({ path: join(evidenceDir, 'reading-restore.png') });
    }
    await dlg.getByText('恢复并打开').click();
    await expect(dlg).toHaveCount(0);
    const next = await page.getByLabel('画板', { exact: true }).inputValue();
    expect(ids.has(next)).toBe(false);
    ids.add(next);
    await expect(page.locator('[data-card-id]')).toHaveCount(1);
    await expect(page.locator('[data-card-id]')).toBeInViewport();
    await expect(page.locator('[data-card-id]')).toContainText('续读图表位置');
  }
  await more(page, '连接智能体');
  await expect(dlg.locator('.agent-scopes select')).toHaveCount(3);
  for (const n of [1, 2])
    await expect(
      dlg.getByLabel(new RegExp('副本 ' + n + ' 智能体授权')),
    ).toHaveValue('none');
});
test('Reading 06 · image reuse and a simultaneous writer during incremental refresh', async ({
  page,
}) => {
  const card = snapshot().data.cards.find((c) =>
    JSON.stringify(c.content_json).includes('thought-image'),
  )!;
  for (let i = 0; i < 6; i++)
    domain({
      kind: 'create_rich_card',
      board_id: card.board_id,
      title: '复用图 ' + i,
      content_json: card.content_json,
      x: 80 + 340 * (i % 3),
      y: 450 + 300 * Math.floor(i / 3),
    });
  await expect
    .poll(() =>
      page
        .locator('.card-image img')
        .first()
        .evaluate((im) => (im as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  let requests = 0,
    forced = false;
  await page.route('**/__test_bridge', async (route) => {
    const { command } = route.request().postDataJSON();
    if (command === 'asset_bytes') requests++;
    if (command === 'card_history' && !forced) {
      forced = true;
      domain({
        kind: 'create_card',
        board_id: card.board_id,
        title: '另一笔同时提交',
        x: 2800,
        y: 1600,
      });
    }
    return route.fallback();
  });
  await page.reload();
  await expect
    .poll(() =>
      page
        .locator('.card-image img')
        .evaluateAll(
          (imgs) =>
            imgs.filter((im) => (im as HTMLImageElement).naturalWidth > 0)
              .length,
        ),
    )
    .toBeGreaterThan(2);
  expect(requests).toBe(1);
  await page.getByRole('button', { name: '＋ 思想卡', exact: true }).click();
  await expect(page.locator('[data-card-id]')).toHaveCount(10);
  expect(forced).toBe(true);
  expect(snapshot().data.cards.length).toBe(10);
});

test('Reading 07 · restore on a new device centers an off-screen card, keeps the source and revokes access', async ({
  page,
}) => {
  const origin = dataDir;
  const clean = await mkdtemp(join(tmpdir(), 'thoughtboard-new-device-'));
  const path = join(origin, '距离很远的卡.thoughtpack');
  try {
    const initial = snapshot().data;
    const board_id = domain({
      kind: 'create_board',
      workspace_id: initial.workspaces[0].id,
      name: '异地接续',
    }).data.id;
    const ref = initial.references[0].id;
    const c = domain({
      kind: 'create_rich_card',
      title: '远处的反证',
      x: 5200,
      y: -2600,
      board_id,
      reference_ids: [ref],
    }).data;
    domain({
      kind: 'set_card_references',
      card_id: c.id,
      expected_revision: c.revision,
      reference_ids: [ref],
      annotations: [
        { reference_id: ref, role: 'contrast', note: '第 17 页 · 图 3b' },
      ],
    });
    expect(
      bridge('export_pack', {
        path,
        workspaceId: initial.workspaces[0].id,
        anchor: { board_id, card_id: c.id },
      }).status,
    ).toBe(200);
    await page.route('**/__test_bridge', (route) =>
      route.request().postDataJSON().command === 'choose_pack_file'
        ? route.fulfill({ json: path })
        : route.fallback(),
    );
    // Finish requests from the old document before switching the test library.
    await page.goto('about:blank');
    dataDir = clean;
    await page.goto('/');
    await page.getByRole('button', { name: '打开项目文件' }).click();
    await page.getByText('选择项目文件', { exact: true }).click();
    await page.getByLabel('恢复后的项目名').fill('换机阅读');
    await page.getByText('恢复并打开').click();
    const card = page.locator('[data-card-id]', { hasText: '远处的反证' });
    await expect(card).toBeInViewport({ ratio: 0.9 });
    await expect
      .poll(() => snapshot().data.preferences.value.active_board)
      .toBe(snapshot().data.boards.find((b) => b.name === '异地接续')!.id);
    expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe(
      'none',
    );
    expect(
      snapshot().data.history.entries.find((e) => e.label === '恢复项目文件')
        ?.workspace_ids,
    ).toEqual([snapshot().data.workspaces[0].id]);
    await page.reload();
    await expect(card).toBeInViewport({ ratio: 0.9 });
    await card.locator('.card-citations').click();
    await expect(card).toContainText('方法对照 · 第 17 页 · 图 3b');
    await page.screenshot({ path: join(evidenceDir, 'reading-continue.png') });
  } finally {
    if (!page.isClosed()) await page.goto('about:blank');
    dataDir = origin;
    await rm(clean, { recursive: true, force: true });
  }
});
test('Reading 08 · double click, metadata search, cross-board back and local undo in forms', async ({
  page,
}) => {
  const { data } = snapshot();
  const ref = data.references[0];
  const { id, revision, ...fields } = ref;
  domain({
    kind: 'put_reference',
    id,
    expected_revision: revision,
    reference: {
      ...fields,
      notes: '界面温度证据',
      tags: ['排除偏差'],
      doi: '10.1234/local-check',
    },
  });
  const first = data.boards[0].id;
  const other = domain({
    kind: 'create_board',
    workspace_id: data.workspaces[0].id,
    name: '继续推导',
  }).data.id;
  await page.reload();
  const box = page.getByLabel('搜索文献', { exact: true });
  for (const q of [
    '界面温度证据',
    '排除偏差',
    'https://doi.org/10.1234/LOCAL-CHECK',
  ]) {
    await box.fill(q);
    await expect(page.locator('.reference')).toHaveCount(1);
  }
  await box.clear();
  await page.getByLabel('画板', { exact: true }).selectOption(other);
  await expect(page.locator('[data-card-id]')).toHaveCount(0);
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.dblclick(canvas.x + 140, canvas.y + 180);
  await expect(page.locator('.editor-content:focus')).toHaveCount(1);
  await page.keyboard.insertText('换板前的草稿');
  await page.keyboard.press('Control+f');
  const dlg = page.locator('dialog');
  await dlg.getByLabel('搜索思想卡', { exact: true }).fill('界面温度证据');
  await dlg.getByText('查找整个项目').click();
  await expect(dlg.locator('.search-results button').first()).toContainText(
    '界面温度证据',
  );
  await dlg.locator('.search-results button').first().click();
  await expect(page.getByLabel('画板', { exact: true })).toHaveValue(first);
  await page.locator('.back-place').click();
  await expect(page.getByLabel('画板', { exact: true })).toHaveValue(other);
  await expect(page.locator('[data-card-id]')).toContainText('换板前的草稿');
  await page.getByRole('button', { name: '添加文献', exact: true }).click();
  const history = snapshot().data.history.version;
  const title = dlg.getByLabel('标题', { exact: true });
  await title.pressSequentially('local-form');
  await title.press('ControlOrMeta+z');
  await expect(title).toHaveValue('');
  expect(snapshot().data.history.version).toBe(history);
});

test('Windows · browser-only reload, print and canvas menu are blocked; text menus stay', async ({
  page,
}) => {
  const outcome = await page.evaluate(() => {
    const fire = (target: Element, event: Event) => {
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const menu = () =>
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const key = (init: KeyboardEventInit) =>
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
    const pane = document.querySelector('.react-flow__pane')!;
    const search = document.querySelector('input')!;
    const editor = document.querySelector('[contenteditable="true"]')!;
    return {
      paneMenu: fire(pane, menu()),
      inputMenu: fire(search, menu()),
      editorMenu: fire(editor, menu()),
      f5: fire(pane, key({ key: 'F5' })),
      reload: fire(pane, key({ key: 'r', ctrlKey: true })),
      print: fire(pane, key({ key: 'p', ctrlKey: true })),
      macReload: fire(editor, key({ key: 'r', metaKey: true })),
      macPrint: fire(editor, key({ key: 'p', metaKey: true })),
      macCopy: fire(editor, key({ key: 'c', metaKey: true })),
      typedR: fire(search, key({ key: 'r' })),
    };
  });
  expect(outcome).toEqual({
    paneMenu: true,
    inputMenu: false,
    editorMenu: false,
    f5: true,
    reload: true,
    print: true,
    macReload: true,
    macPrint: true,
    macCopy: false,
    typedR: false,
  });
});

test('focusing a card outside the view never slides the canvas frame', async ({
  page,
}) => {
  const editor = page
    .locator('.card-position [data-card-id] .editor-content')
    .first();
  await expect(editor).toBeVisible();
  // Move the card far right and up, as on a board whose only card sits
  // away from the origin, then focus it the way Tab or a jump would.
  const shifted = await editor.evaluate((el: HTMLElement) => {
    const node = el.closest<HTMLElement>('.card-position')!;
    node.style.left = '4200px';
    node.style.top = '-1900px';
    el.focus();
    return [...document.querySelectorAll('*')]
      .filter((x) => x.scrollLeft || x.scrollTop)
      .map((x) => x.className);
  });
  expect(shifted).toEqual([]);
});

test('typing again right after an autosave never reports a version conflict', async ({
  page,
}) => {
  const card = page.locator('.card-position [data-card-id]', {
    hasText: '相界会放大',
  });
  const editor = card.locator('.editor-content');
  const id = await card.getAttribute('data-card-id');
  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  // Pause just past the 650 ms autosave, then keep typing while that save
  // and the board refresh that follows it are still in flight.
  for (const pause of [660, 680, 700, 720, 740, 760, 800, 850, 900, 1000]) {
    await page.keyboard.insertText('字');
    await page.waitForTimeout(pause);
  }
  await page.keyboard.insertText('尾');
  await expect(page.getByText('已保存', { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await expect(page.locator('.card-error')).toHaveCount(0);
  await expect(editor).toContainText('字字字字字字字字字字尾');
  expect(snapshot().data.cards.find((c) => c.id === id)?.plain_text).toContain(
    '字字字字字字字字字字尾',
  );
  await page.reload();
  await expect(editor).toContainText('字字字字字字字字字字尾');
});

test('title and body edits survive a delayed refresh after a committed save', async ({
  page,
}) => {
  // Hold the first post-commit read so the next keystrokes reliably land
  // between SQLite committing and React receiving the updated card.
  const committed = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let hold = true;
  await page.route('**/__test_bridge', async (route) => {
    if (hold && route.request().postDataJSON().command === 'card_history') {
      hold = false;
      committed.resolve();
      await resume.promise;
    }
    await route.fallback();
  });
  const card = page.locator('[data-card-id]').first();
  const title = card.getByRole('textbox', { name: '思想卡标题' });
  const editor = card.getByRole('textbox', { name: '思想卡正文' });
  const id = await card.getAttribute('data-card-id');
  const stored = () => snapshot().data.cards.find((c) => c.id === id)!;
  try {
    await title.fill('第一次保存');
    await committed.promise;
    expect(stored().title).toBe('第一次保存');
    await title.fill('第一次保存之后继续写');
    // The floating title toolbar can cover the first line on Windows.
    await editor.locator('p').nth(1).click();
    await expect(editor).toBeFocused();
    await page.keyboard.insertText('同时补充正文');
  } finally {
    resume.resolve();
  }
  await expect.poll(() => stored().title).toBe('第一次保存之后继续写');
  await expect.poll(() => stored().plain_text).toContain('同时补充正文');
  await expect(page.locator('.card-error')).toHaveCount(0);
  await page.reload();
  await expect(title).toHaveText('第一次保存之后继续写');
  await expect(editor).toContainText('同时补充正文');
  await expect(card.locator('.card-image img')).toHaveCount(1);
});

test('Guide · keyboard commands inside the guide keep the outer authorization intact', async ({
  page,
}) => {
  await more(page, '连接智能体');
  const access = page.getByLabel(/智能体授权/);
  await access.selectOption('read');
  await page.getByRole('button', { name: '看图解步骤' }).click();
  const guide = page.frameLocator('.guide-frame');
  const toc = guide.locator('.toc a[href="#other"]');
  await expect(guide.locator('.quick img')).toHaveCount(3);
  await expect
    .poll(() =>
      guide
        .locator('.quick img')
        .evaluateAll((imgs) =>
          imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBe(true);
  await page.screenshot({ path: join(evidenceDir, 'guide.png') });
  await toc.click();
  const blocked = await toc.evaluate((link) =>
    ['r', 'p'].map(
      (key) =>
        !link.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
    ),
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('.guide-frame')).toHaveCount(0);
  await expect(access).toHaveValue('read');
  expect(blocked).toEqual([true, true]);
});

test(
  `${process.platform === 'darwin' ? 'Simulated Windows' : 'Windows'} · touchpad pinch and Ctrl+wheel zoom at a usable speed`,
  { tag: '@windows-wheel' },
  async ({ page }) => {
    const scale = () =>
      page
        .locator('.react-flow__viewport')
        .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    // Empty canvas near the lower left; over a card the wheel scrolls the card.
    await page.mouse.move(pane.x + 30, pane.y + pane.height - 30);
    await page.keyboard.down('Control');
    // A small, fractional delta is how a Windows touchpad reports a pinch.
    const before = await scale();
    await page.mouse.wheel(0, -4.5);
    await expect.poll(scale).toBeGreaterThan(before * 1.05);
    // One mouse notch is a clear step but not a jump.
    const mid = await scale();
    await page.mouse.wheel(0, 100);
    await expect.poll(scale).toBeLessThan(mid * 0.8);
    expect(await scale()).toBeGreaterThan(mid * 0.4);
    await page.keyboard.up('Control');
  },
);

test(
  'M6 · preview, import, reopen, undo and restore the bundled demo',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await expect(button('预览示例项目')).toBeVisible();
    const before = snapshot();
    expect(before.data.workspaces).toHaveLength(0);
    await page.screenshot({ path: join(evidenceDir, 'm6-welcome.png') });
    await button('预览示例项目').click();
    await expect(dialog).toContainText('7 张思想卡');
    await expect(dialog).toContainText('2 张画板');
    await dialog.locator('.pack-preview summary').first().click();
    await expect(dialog.getByText('温度场的差异')).toBeVisible();
    await button('仅查看，关闭预览').click();
    expect(snapshot()).toEqual(before);
    await button('使用帮助').click();
    await expect(dialog).toContainText('收集文献');
    await button('快捷键').click();
    await expect(dialog).toContainText('立即保存');
    await button('关于').click();
    await dialog.locator('summary').click();
    await expect(dialog).toContainText(
      'Copyright (c) 2026 Literature Thoughtboard contributors',
    );
    await button('备份与隐私').click();
    await expect(dialog).toContainText('未加密');
    await button('显示本机资料库路径').click();
    await expect(dialog.locator('code')).toContainText(dataDir);
    await button('开始使用').click();
    await dialog.getByRole('button', { name: '预览示例项目' }).click();
    await expect(
      dialog.getByRole('button', { name: '导入并打开' }),
    ).toBeEnabled();
    await page.screenshot({ path: join(evidenceDir, 'm6-preview.png') });
    await button('导入并打开').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await button('关闭提示').click();
    await expect(page.locator('.card-image img[src]').first()).toBeVisible();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    const first = snapshot().data;
    expect(first.references).toHaveLength(3);
    expect(first.cards).toHaveLength(7);
    expect(first.edges).toHaveLength(5);
    expect(first.regions).toHaveLength(2);
    expect(JSON.parse(bridge('get_agent_access').body).data[0].mode).toBe(
      'none',
    );
    await page.mouse.move(12, 12);
    await page.screenshot({ path: join(evidenceDir, 'm6-board.png') });
    await page.reload();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await button('撤销').click();
    await expect(button('预览示例项目')).toBeVisible();
    expect(snapshot().data.cards).toHaveLength(0);
    await page.reload();
    await button('重做').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await page.reload();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await expect(page.getByLabel('画板', { exact: true })).toHaveValue(
      first.boards.find((b) => b.name === '差异吸波与裂纹')!.id,
    );
    await more(page, '使用帮助');
    await button('备份与隐私').click();
    await button('导出项目文件').click();
    await expect(dialog).toContainText('7 张思想卡');
    await button('关闭对话框').click();
    await button('项目首页').click();
    await button('使用帮助').click();
    await button('预览示例项目').click();
    await expect(dialog).toContainText('此文件已恢复过');
    await expect(dialog.getByRole('textbox')).toHaveValue(/副本 1/);
    await button('导入并打开').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    const updated = snapshot().data;
    expect(updated.workspaces).toHaveLength(2);
    expect(updated.references).toHaveLength(3);
    expect(updated.cards).toHaveLength(14);
    expect(new Set(updated.cards.map((c) => c.id)).size).toBe(14);
  },
);

test(
  'M6 · follow the illustrated quick start across two sample boards',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('预览示例项目').click();
    await button('导入并打开').click();
    await button('关闭提示').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await button('设计对照').click();
    await expect(page.locator('.edge-detail')).toContainText('测点分布');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+f');
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('思想卡搜索范围').selectOption('workspace');
    await dlg.getByLabel('搜索思想卡').fill('图 3b');
    await expect(dlg.locator('.search-results button')).toHaveCount(2);
    await dlg.getByRole('button', { name: /复核图 3b 的实验条件/ }).click();
    await expect(page.locator('[data-card-id]')).toHaveCount(1);
    await page.locator('.card-citations').click();
    await expect(page.locator('.source-note')).toContainText('反证 · 第 17 页');
    await page.screenshot({ path: join(evidenceDir, 'm6-counterexample.png') });
    await page.locator('.back-place').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
  },
);

test(
  'M6 · first run on a compact high-DPI screen',
  { tag: '@first-run' },
  async ({ page }) => {
    await page.setViewportSize({ width: 1050, height: 720 });
    await page.evaluate(() =>
      localStorage.setItem(
        'thoughtboard.appearance.v1',
        JSON.stringify({ scale: 150, weight: 'medium' }),
      ),
    );
    await page.reload();
    const demo = page.getByRole('button', { name: '预览示例项目' });
    await expect(demo).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({ path: join(evidenceDir, 'm6-compact.png') });
    await demo.click();
    await page.getByRole('button', { name: '导入并打开' }).click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await page.getByRole('button', { name: '关闭提示' }).click();
    await expect(page.locator('.card-image img[src]').first()).toBeVisible();
    await page.screenshot({ path: join(evidenceDir, 'm6-compact-board.png') });
  },
);

test(
  'M6 · language switch, English sample and native commands @locale',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const choose = async (name: string) => {
      await button('More').click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    };
    const englishOnly = async (target: Locator) => {
      const untranslated = await target.evaluate((el) => {
        const content = [
          (el as HTMLElement).innerText,
          ...[
            ...el.querySelectorAll('[aria-label],[placeholder],[title]'),
          ].flatMap((n) =>
            ['aria-label', 'placeholder', 'title'].map(
              (a) => n.getAttribute(a) ?? '',
            ),
          ),
        ];
        return content
          .join('\n')
          .split('\n')
          .filter((t) => /[一-鿿]/.test(t.replaceAll('简体中文', '')));
      });
      expect(untranslated).toEqual([]);
    };
    await button('English').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('Literature Thoughtboard');
    await page.reload();
    await expect(button('Preview sample')).toBeVisible();
    await englishOnly(page.locator('body'));
    await page.screenshot({ path: join(evidenceDir, 'language-welcome.png') });
    await button('Display settings').click();
    await dialog.getByRole('button', { name: '简体中文' }).click();
    await expect(dialog).toContainText('界面语言');
    await dialog.getByRole('button', { name: 'English' }).click();
    await expect(dialog).toContainText('Interface size');
    await dialog.screenshot({
      path: join(evidenceDir, 'language-settings.png'),
    });
    await button('Done').click();
    await button('Preview sample').click();
    await expect(dialog).toContainText('7 cards');
    await englishOnly(dialog);
    await button('Import and open').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await expect(page.locator('.save-status')).toHaveText('Saved');
    await expect(
      page.getByRole('heading', { name: 'Temperature differences' }),
    ).toBeVisible();
    await button('Dismiss').click();
    await englishOnly(page.locator('.app-shell'));
    await page.screenshot({ path: join(evidenceDir, 'language-board.png') });
    await choose('History');
    const history = page.getByRole('region', { name: 'History list' });
    await expect(history).toContainText('Restore project');
    await englishOnly(history);
    await page.keyboard.press('Escape');
    await page.getByLabel('Search references', { exact: true }).fill('反证');
    await expect(page.locator('.reference-summary')).toHaveCount(0);
    await choose('简体中文');
    await expect(page.locator('.reference-summary')).toHaveCount(1);
    await page.getByLabel('搜索文献', { exact: true }).fill('');
    await more(page, 'English');
    await expect(page.locator('.reference-summary')).toHaveCount(3);
    await choose('Help');
    await button('Backups and privacy').click();
    await expect(button('Open library folder')).toBeVisible();
    await englishOnly(dialog);
    await page.keyboard.press('Escape');
    await choose('Connect an agent');
    await expect(dialog).toContainText('Save access');
    await englishOnly(dialog);
    await dialog.screenshot({ path: join(evidenceDir, 'language-agent.png') });
    await button('View setup guide').click();
    await expect(
      page.frameLocator('.guide-frame').getByRole('heading', { level: 1 }),
    ).toContainText('Connect');
    await page.screenshot({ path: join(evidenceDir, 'language-guide.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await choose('Export project');
    await expect(dialog).toContainText(
      'Back up all projects and the entire library',
    );
    await englishOnly(dialog);
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+f');
    await dialog.getByLabel('Search scope').selectOption('workspace');
    await dialog.getByLabel('Search cards').fill('3b');
    await expect(dialog.locator('.search-results button')).toHaveCount(2);
    await englishOnly(dialog);
    await dialog
      .getByRole('button', { name: /Check conditions in Fig. 3b/ })
      .click();
    await expect(page.locator('[data-card-id]')).toHaveCount(1);
    await page.locator('.card-citations').click();
    await expect(page.locator('.source-note')).toContainText(
      'Counterevidence · p. 17',
    );
    await englishOnly(page.locator('.app-shell'));
    await page.screenshot({
      path: join(evidenceDir, 'language-counterexample.png'),
    });
    await page.locator('.back-place').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await page.setViewportSize({ width: 1050, height: 720 });
    await expect(button('More')).toBeInViewport();
    await page.screenshot({ path: join(evidenceDir, 'language-compact.png') });
    await button('Project home').click();
    await englishOnly(page.locator('.workspace-home'));
    await button('简体中文').click();
    await expect(button('返回画板')).toBeVisible();
    await button('返回画板').click();
    await expect(page.locator('.save-status')).toHaveText('已保存');
    await expect(
      page.getByRole('heading', { name: 'Temperature differences' }),
    ).toBeVisible();
  },
);

test('M6 · switch language without translating a real card or changing its revision @locale', async ({
  page,
}) => {
  const before = snapshot().data.cards;
  await more(page, 'English');
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await expect(
    page.getByRole('heading', { name: '温度场的差异' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'New board' })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'More', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: '简体中文', exact: true }).click();
  await expect(page.locator('.save-status')).toHaveText('已保存');
  expect(snapshot().data.cards).toEqual(before);
});

test(
  'M6 · English project creation and saved titles @locale',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('English').click();
    await button('New project').click();
    await page
      .getByRole('dialog')
      .getByLabel('Name', { exact: true })
      .fill('文献 {0} — draft');
    await button('Save name').click();
    await expect(page.locator('.empty-board')).toContainText('Add reference');
    await expect(page.locator('.save-status')).toHaveText('Saved');
    const initial = snapshot().data;
    expect(initial.boards[0].name).toBe('My board');
    expect(initial.workspaces[0].name).toBe('文献 {0} — draft');
    await button('More').click();
    await page.getByRole('menuitem', { name: '简体中文', exact: true }).click();
    await page.reload();
    await expect(button('更多操作')).toBeVisible();
    expect(snapshot().data.boards).toEqual(initial.boards);
    expect(snapshot().data.workspaces).toEqual(initial.workspaces);
    expect(snapshot().data.history.version).toBe(initial.history.version);
  },
);

test(
  'M6 · practice uses real cards, undo, progress and independent copies @practice',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const shot = (name: string) =>
      page.screenshot({ path: join(evidenceDir, name + '.png') });
    const guide = page.locator('.practice-guide');
    await expect(button('打开新手画板')).toBeVisible();
    expect(snapshot().data.workspaces).toHaveLength(0);
    await shot('practice-welcome');
    await button('打开新手画板').click();
    await expect(guide).toContainText('0 / 5');
    const data = snapshot().data;
    const cards = [...data.cards].sort((a, b) => a.x - b.x);
    expect(cards).toHaveLength(6);
    const card = (n: number) =>
      page.locator(
        '[data-card-id="' +
          cards.find((c) => c.title.startsWith('0' + n))!.id +
          '"]',
      );
    await expect(card(4).locator('.card-image img')).toHaveJSProperty(
      'naturalWidth',
      720,
    );
    await expect(page.locator('.react-flow__node')).toHaveCount(6);
    await expect(button('为什么')).toBeVisible();
    await expect(page.locator('.card-more')).toHaveCount(0);
    await expect(card(3)).toBeInViewport({ ratio: 0.99 });
    await shot('practice-zh');
    await button('为什么').click();
    await expect(page.getByText(/柱高只说明/)).toBeVisible();
    await page.keyboard.press('Escape');
    await card(4).locator('.card-citations').click();
    await expect(page.getByText(/第 2 页 · 图 1/).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await card(1).hover();
    const grip = (await card(1).locator('.card-drag-grip').boundingBox())!;
    const x = grip.x + grip.width / 2,
      y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 27, y + 17, { steps: 6 });
    await page.mouse.up();
    await expect(guide).toContainText('1 / 5');
    const body = card(2).getByRole('textbox', { name: '思想卡正文' });
    await body.locator('p').nth(1).click();
    await page.keyboard.insertText('哪组变化最大');
    await button('保存').click();
    await expect(guide).toContainText('2 / 5');
    await button('＋ 思想卡').click();
    await expect(guide).toContainText('3 / 5');
    await expect.poll(() => snapshot().data.cards.length).toBe(7);
    await button('定位到 03').click();
    await card(3).hover();
    await cardMenu(card(3), '删除思想卡');
    await button('确认删除').click();
    await expect(guide).toContainText('4 / 5');
    expect(snapshot().data.edges).toHaveLength(2);
    expect(snapshot().data.memberships).toHaveLength(5);
    await button('撤销').click();
    await expect(guide).toContainText('练习完成');
    await expect(guide).toContainText('5 / 5');
    expect(snapshot().data.edges).toHaveLength(3);
    expect(snapshot().data.memberships).toHaveLength(6);
    await button('查看全板').click();
    await page.reload();
    await expect(guide).toContainText('5 / 5');
    await expect(card(2)).toContainText('哪组变化最大');
    await shot('practice-complete');
    await more(page, '使用帮助');
    await button('继续新手练习').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(snapshot().data.workspaces).toHaveLength(1);
    await more(page, '使用帮助');
    await button('另开一份练习').click();
    await expect(guide).toContainText('0 / 5');
    const after = snapshot().data;
    expect(after.workspaces.map((w) => w.name).sort()).toEqual([
      '新手练习',
      '新手练习 2',
    ]);
    expect(after.cards).toHaveLength(13);
    expect(after.cards.some((c) => c.plain_text.includes('哪组变化最大'))).toBe(
      true,
    );
  },
);

test(
  'M6 · English practice board fits a small desktop and resumes from Help @practice',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('English').click();
    await expect(button('Open practice board')).toBeVisible();
    await page.screenshot({
      path: join(evidenceDir, 'practice-welcome-en.png'),
    });
    await button('Open practice board').click();
    await expect(page.locator('.practice-guide')).toContainText(
      'Try it yourself',
    );
    await expect(page.locator('.react-flow__node')).toHaveCount(6);
    await expect(button('Why?')).toBeVisible();
    await expect(page.locator('.card-image img')).toHaveJSProperty(
      'naturalWidth',
      720,
    );
    await expect(page.locator('.card-more')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/[一-鿿]/);
    await page.screenshot({ path: join(evidenceDir, 'practice-en.png') });
    await page.setViewportSize({ width: 1050, height: 720 });
    await button('Show full board').click();
    await expect(page.locator('.react-flow__node').last()).toBeInViewport({
      ratio: 0.97,
    });
    await page.screenshot({ path: join(evidenceDir, 'practice-small.png') });
    await button('More').click();
    await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
    await button('Resume practice').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(snapshot().data.workspaces).toHaveLength(1);
  },
);

test(
  'M6 · a matching project name never identifies a tutorial, and the reader keeps their sidebar setting @practice',
  { tag: '@first-run' },
  async ({ page }) => {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    await button('新建项目').click();
    await page
      .getByRole('dialog')
      .getByLabel('名称', { exact: true })
      .fill('新手练习');
    await button('保存名称').click();
    await button('收起文献库').click();
    await expect(button('展开文献库')).toBeVisible();
    await button('＋ 思想卡').click();
    await expect(page.locator('[data-card-id]')).toHaveCount(1);
    const initial = snapshot().data;
    await button('项目首页').click();
    await expect(button('打开新手画板')).toBeVisible();
    await button('打开新手画板').dblclick();
    await expect(page.locator('.practice-guide')).toContainText('0 / 5');
    await expect(page.locator('.card-image img')).toHaveJSProperty(
      'naturalWidth',
      720,
    );
    await expect(page.locator('[data-card-id]')).toHaveCount(6);
    await expect(page.locator('.reference-summary')).toHaveCount(1);
    const after = snapshot().data;
    expect(after.workspaces.map((w) => w.name).sort()).toEqual([
      '新手练习',
      '新手练习 2',
    ]);
    expect(
      after.cards.filter((c) => c.board_id === initial.boards[0].id),
    ).toEqual(initial.cards);
    await button('项目首页').click();
    await page.screenshot({ path: join(evidenceDir, 'practice-projects.png') });
    await page
      .locator('.workspace-tile')
      .filter({ has: page.getByText('新手练习', { exact: true }) })
      .click();
    await expect(button('展开文献库')).toBeVisible();
    await expect(page.locator('.practice-guide')).toHaveCount(0);
    await more(page, '使用帮助');
    await button('继续新手练习').click();
    await expect(page.locator('.practice-guide')).toContainText('0 / 5');
    expect(snapshot().data.workspaces).toHaveLength(2);
  },
);
