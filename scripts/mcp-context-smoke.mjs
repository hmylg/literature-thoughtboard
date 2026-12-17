// Real stdio acceptance using a disposable, entirely synthetic library.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { mcpClient } from './mcp-client.mjs';

const root = await mkdtemp(join(tmpdir(), 'thoughtboard-context-'));
const binary = resolve(
  `target/debug/thoughtboard-cli${process.platform === 'win32' ? '.exe' : ''}`,
);
function cli(command, args = {}) {
  return JSON.parse(
    execFileSync(binary, ['--data-dir', root, 'bridge'], {
      encoding: 'utf8',
      input: JSON.stringify({ command, args }),
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
}
function run(action) {
  return cli('execute', { command: { command_id: randomUUID(), action } });
}
function grant(workspace) {
  return cli('set_agent_access', {
    expectedRevision: cli('get_agent_access').revision,
    grants: workspace ? [{ workspace_id: workspace, mode: 'read' }] : [],
  });
}
const checks = [];
const client = mcpClient(root, false, process.argv[2]);
let stats;
async function call(name, args = {}) {
  const result = await client.request('tools/call', { name, arguments: args });
  const value = result.structuredContent ?? JSON.parse(result.content[0].text);
  if (stats) {
    stats.calls++;
    stats.structured_bytes += Buffer.byteLength(JSON.stringify(value));
    stats.tool_result_bytes += Buffer.byteLength(JSON.stringify(result));
  }
  assert.equal(value.ok, true, JSON.stringify(value));
  return value;
}
function sort(values) {
  return values.toSorted((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)),
  );
}
async function measure(fn) {
  stats = { calls: 0, structured_bytes: 0, tool_result_bytes: 0 };
  const start = performance.now();
  const value = await fn();
  const result = {
    ...stats,
    elapsed_ms: +(performance.now() - start).toFixed(3),
  };
  stats = undefined;
  return { value, result };
}
try {
  const seed = cli('seed_demo');
  const workspace = seed.data.workspaces[0].id;
  const board = run({
    kind: 'create_board',
    workspace_id: workspace,
    name: '上下文验收画板',
  }).data.id;
  const references = Array.from(
    { length: 5 },
    (_, i) =>
      run({
        kind: 'put_reference',
        include_board_id: board,
        reference: {
          title: `虚构文献 ${i}`,
          raw_citation: `虚构作者. 验收材料 ${i}. 非真实论文.`,
          metadata_source: 'synthetic-context-test',
          notes: `待核对 ${i}`,
        },
      }).data.id,
  );
  const cards = Array.from(
    { length: 22 },
    (_, i) =>
      run({
        kind: 'create_rich_card',
        board_id: board,
        title: `思想卡 ${i}`,
        plain_text: `这是第 ${i} 张虚构笔记。\n${'先区分已知材料与研究假设。'.repeat(12)}`,
        reference_ids: i < 19 ? [references[i % 5]] : [],
        x: i * 320,
        y: 0,
      }).data.id,
  );
  // Preserve nontrivial role/note data, including a card with no bibliography.
  run({
    kind: 'link_card_reference',
    card_id: cards[0],
    reference_id: references[0],
    expected_revision: cli('get_snapshot').data.cards.find(
      (c) => c.id === cards[0],
    ).revision,
    linked: true,
    role: 'hypothesis',
    note: '仍需核对：引用不等于证明',
  });
  const region = run({
    kind: 'create_region',
    board_id: board,
    name: '热应力验收',
    path: 'M0 0H500V400H0Z',
  }).data.id;
  run({
    kind: 'style_region',
    id: region,
    expected_revision: 1,
    name: '热应力验收',
    description: '温差与裂纹的研究问题',
    color: '#245b50',
    fill_visible: true,
    fill_opacity: 0.08,
    border_visible: true,
    label_visible: true,
  });
  run({
    kind: 'set_region_members',
    id: region,
    expected_revision: 2,
    include_ids: cards.slice(0, 20),
    exclude_ids: [cards[21]],
  });
  for (let i = 0; i < 22; i++) {
    const source =
      i < 19
        ? cards[i]
        : i === 19
          ? cards[20]
          : i === 20
            ? cards[19]
            : cards[20];
    const target =
      i < 19
        ? cards[i + 1]
        : i === 19
          ? cards[0]
          : i === 20
            ? cards[20]
            : cards[21];
    run({
      kind: 'put_edge',
      board_id: board,
      source_id: source,
      target_id: target,
      bullets: [`关系 ${i}`],
      detail: `详细研究理由 ${i}`,
      directed: i % 2 === 0,
      source_arrow: i % 3 === 0,
      label_visible: true,
    });
  }
  const secret = run({ kind: 'create_workspace', name: 'SECRET_PROJECT' });
  const hidden = run({
    kind: 'create_region',
    board_id: secret.data.board_id,
    name: '热应力验收 SECRET_REGION',
    path: 'M0 0H500V400H0Z',
  }).data.id;
  await client.initialize();
  const tools = (await client.request('tools/list')).tools;
  const tool = tools.find((t) => t.name === 'tb_get_region_context');
  assert.ok(tool);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema.required, ['region_id']);
  checks.push(
    'new read-only tool is discoverable with default bounded parameters',
  );
  assert.equal(
    (await client.call('tb_get_region_context', { region_id: region })).error
      .code,
    'NOT_AUTHORIZED',
  );
  grant(workspace);
  const search = await call('tb_search', {
    query: '热应力验收',
    scope: 'regions',
    workspace_id: workspace,
  });
  assert.equal(search.data.length, 1);
  assert.equal(search.data[0].id, region);
  assert.equal(search.data[0].board_name, '上下文验收画板');
  assert.ok(search.data[0].workspace_name);
  assert.ok(!JSON.stringify(search).includes('SECRET'));
  assert.equal(
    (
      await call('tb_search', {
        query: '温差与裂纹',
        scope: 'regions',
        board_id: board,
      })
    ).data[0].id,
    region,
  );
  assert.deepEqual(
    (await call('tb_search', { query: '完全不存在', scope: 'regions' })).data,
    [],
  );
  checks.push(
    'Chinese name/description search returns an authorized, unambiguous path',
  );

  async function legacy() {
    const area = (await call('tb_get_region', { region_id: region })).data;
    const fullCards = [];
    for (const member of area.members)
      fullCards.push((await call('tb_get_card', { card_id: member.id })).data);
    const ids = [
      ...new Set(
        fullCards.flatMap((c) => c.references.map((r) => r.reference_id)),
      ),
    ].sort();
    const fullRefs = [];
    for (const id of ids)
      fullRefs.push(
        (await call('tb_get_reference', { reference_id: id })).data,
      );
    const edges = (await call('tb_get_edges', { board_id: board })).data.filter(
      (e) =>
        area.members.some((m) => [e.source_id, e.target_id].includes(m.id)),
    );
    // Fetch external endpoint summaries too; comparison covers the same research material.
    const externalIds = [
      ...new Set(edges.flatMap((e) => [e.source_id, e.target_id])),
    ].filter((id) => !area.members.some((m) => m.id === id));
    const external = [];
    for (const id of externalIds)
      external.push(
        (await call('tb_get_card', { card_id: id, include_content: false }))
          .data,
      );
    return { area, cards: fullCards, references: fullRefs, edges, external };
  }
  const readContext = () =>
    call('tb_get_region_context', { region_id: region });
  // Warm both read paths. Timings exclude process startup, model inference and discovery.
  const old = await legacy();
  const combined = await readContext();
  assert.equal(combined.coverage.all_text_in_this_response, true);
  assert.equal(combined.data.cards.length, 20);
  assert.equal(combined.data.references.length, 5);
  assert.equal(combined.data.card_references.length, 19);
  assert.equal(combined.data.external_cards.length, 1);
  assert.equal(combined.data.edges.length, 21);
  assert.equal(combined.data.region.description, old.area.description);
  for (const c of combined.data.cards) {
    const original = old.cards.find((o) => o.id === c.id);
    for (const key of ['id', 'title', 'plain_text', 'revision'])
      assert.deepEqual(c[key], original[key]);
    assert.equal(
      c.membership_source,
      old.area.members.find((m) => m.id === c.id).source,
    );
  }
  for (const link of combined.data.card_references) {
    const original = old.cards
      .find((c) => c.id === link.card_id)
      .references.find((r) => r.reference_id === link.reference_id);
    for (const key of ['reference_id', 'role', 'note', 'source_locator_id'])
      assert.deepEqual(link[key], original[key]);
  }
  for (const ref of combined.data.references) {
    const original = old.references.find((r) => r.id === ref.id);
    for (const key of Object.keys(ref))
      assert.deepEqual(ref[key], original[key]);
  }
  for (const edge of combined.data.edges) {
    const original = old.edges.find((e) => e.id === edge.id);
    for (const key of Object.keys(original))
      assert.deepEqual(edge[key], original[key]);
  }
  assert.equal(combined.data.external_cards[0].title, old.external[0].title);
  checks.push(
    '20 member bodies, 5 deduplicated references, citation notes, 21 edges and external endpoint match individual reads',
  );

  const merged = Object.fromEntries(
    Object.keys(combined.coverage.sections).map((key) => [key, []]),
  );
  let cursor;
  let pages = 0;
  do {
    const page = await call('tb_get_region_context', {
      region_id: region,
      limit: 3,
      max_bytes: 16384,
      ...(cursor ? { cursor } : {}),
    });
    const bytes = Buffer.byteLength(JSON.stringify(page));
    assert.equal(bytes, page.budget.serialized_bytes);
    assert.ok(bytes <= 16384);
    assert.equal(page.coverage.records_with_omissions, 0);
    for (const key of Object.keys(merged)) merged[key].push(...page.data[key]);
    cursor = page.next_cursor;
    pages++;
    assert.ok(pages < 50);
  } while (cursor);
  for (const key of Object.keys(merged))
    assert.deepEqual(sort(merged[key]), sort(combined.data[key]));
  checks.push(
    'bounded multipage results reconstruct every section without duplicates or omissions',
  );

  const samples = { individual: [], combined: [] };
  for (let i = 0; i < 5; i++) {
    for (const mode of i % 2
      ? ['combined', 'individual']
      : ['individual', 'combined']) {
      samples[mode].push(
        (await measure(mode === 'individual' ? legacy : readContext)).result,
      );
    }
  }
  const first = await call('tb_get_region_context', {
    region_id: region,
    limit: 1,
  });
  run({
    kind: 'update_card',
    id: cards[1],
    expected_revision: old.cards.find((c) => c.id === cards[1]).revision,
    patch: { title: '更新后的思想卡' },
  });
  assert.equal(
    (
      await client.call('tb_get_region_context', {
        region_id: region,
        limit: 1,
        cursor: first.next_cursor,
      })
    ).error.code,
    'STALE_CURSOR',
  );
  assert.equal(
    (await client.call('tb_get_region_context', { region_id: hidden })).error
      .code,
    'NOT_AUTHORIZED',
  );
  grant();
  assert.equal(
    (
      await client.call('tb_get_region_context', {
        region_id: region,
        limit: 1,
        cursor: first.next_cursor,
      })
    ).error.code,
    'NOT_AUTHORIZED',
  );
  checks.push(
    'edits invalidate cursors; hidden projects and revoked grants are denied on every call',
  );
  const median = (items) =>
    items.map((i) => i.elapsed_ms).sort((a, b) => a - b)[
      Math.floor(items.length / 2)
    ];
  console.log(
    JSON.stringify(
      {
        ok: true,
        executed_at: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        synthetic_only: true,
        tool_count: tools.length,
        checks,
        pagination_pages: pages,
        benchmark: {
          scope:
            'Same saved member text, citation metadata/roles/notes, touching edge details and external endpoint summary; legacy also returns rich formatting and other unused fields.',
          method:
            '5 alternating warm sequential stdio runs, one process; excludes discovery/startup/model latency; not a client-model or cross-platform benchmark.',
          individual: {
            ...samples.individual[0],
            median_ms: median(samples.individual),
            samples: samples.individual,
          },
          combined: {
            ...samples.combined[0],
            median_ms: median(samples.combined),
            samples: samples.combined,
          },
        },
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
