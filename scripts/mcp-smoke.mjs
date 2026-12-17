import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mcpClient } from './mcp-client.mjs';
const root = await mkdtemp(join(tmpdir(), 'thoughtboard-mcp-'));
const binary = resolve(
  `target/debug/thoughtboard-cli${process.platform === 'win32' ? '.exe' : ''}`,
);
function cli(command, args = {}) {
  return JSON.parse(
    execFileSync(binary, ['--data-dir', root, 'bridge'], {
      encoding: 'utf8',
      input: JSON.stringify({ command, args }),
    }),
  );
}
function snapshot() {
  return cli('get_snapshot');
}
function grant(mode) {
  const a = cli('get_agent_access');
  return cli('set_agent_access', {
    expectedRevision: a.revision,
    grants: a.data.map((w) => ({ workspace_id: w.workspace_id, mode })),
  });
}
const seed = cli('seed_demo'),
  workspace = seed.data.workspaces[0].id,
  board = seed.data.boards[0].id;
const client = mcpClient(root, true),
  readonly = mcpClient(root);
const checks = [];
async function ok(name, args = {}) {
  const value = await client.call(name, args);
  assert.equal(value.ok, true, JSON.stringify(value));
  return value;
}
try {
  const info = await client.initialize();
  assert.equal(info.serverInfo.name, 'thoughtboard-mcp');
  checks.push('real stdio initialize');
  const list = await client.request('tools/list');
  assert.ok(list.tools.length >= 27);
  assert.equal(new Set(list.tools.map((t) => t.name)).size, list.tools.length);
  checks.push('tools/list and schemas');
  const batchSchema = list.tools.find(
    (t) => t.name === 'tb_apply_batch',
  ).inputSchema;
  const schemaActions = batchSchema.$defs.BatchStep.properties.action.oneOf;
  assert.ok(
    schemaActions.some((a) => a.properties.kind.const === 'create_rich_card'),
  );
  assert.ok(
    !schemaActions.some((a) =>
      [
        'delete_card',
        'delete_reference',
        'delete_region',
        'undo',
        'set_preferences',
      ].includes(a.properties.kind.const),
    ),
  );
  assert.ok(
    schemaActions
      .find((a) => a.properties.kind.const === 'update_card')
      .properties.expected_revision.anyOf.some(
        (type) => type.type === 'string',
      ),
  );
  assert.equal(
    list.tools.find((t) => t.name === 'tb_get_card').annotations.readOnlyHint,
    true,
  );
  assert.equal(
    list.tools.find((t) => t.name === 'tb_update_card').annotations
      .readOnlyHint,
    false,
  );
  checks.push('accurate read and write tool annotations');
  assert.deepEqual((await ok('tb_list_workspaces')).data, []);
  assert.equal(
    (await client.call('tb_get_card', { card_id: seed.data.cards[0].id })).error
      .code,
    'NOT_AUTHORIZED',
  );
  checks.push('default deny');
  grant('write');
  assert.equal((await ok('tb_list_workspaces')).data.length, 1);
  assert.equal(
    (await ok('tb_list_boards', { workspace_id: workspace })).data.length,
    1,
  );
  checks.push('live desktop grants');
  const outline = await ok('tb_get_board_outline', {
    board_id: board,
    limit: 1,
  });
  assert.equal(outline.data.cards.length, 1);
  assert.equal(outline.data.cards[0].content_json, undefined);
  assert.ok(outline.data.regions[0].member_ids.length);
  assert.ok(outline.next_cursor);
  assert.equal(
    (
      await ok('tb_get_board_outline', {
        board_id: board,
        limit: 1,
        cursor: outline.next_cursor,
      })
    ).data.cards.length,
    1,
  );
  checks.push('bounded outline and pagination');
  const card = (await ok('tb_get_card', { card_id: seed.data.cards[0].id }))
    .data;
  const reference = await ok('tb_get_reference', {
    reference_id: card.references[0].reference_id,
  });
  assert.ok(reference.data.raw_citation !== undefined);
  checks.push('card and citation provenance');
  const asset = card.content_json.root.children.find(
    (n) => n.type === 'thought-image',
  ).assetId;
  const image = await client.request('tools/call', {
    name: 'tb_get_asset',
    arguments: { asset_id: asset, include_content: true },
  });
  assert.equal(
    image.content.find((c) => c.type === 'image').mimeType,
    'image/png',
  );
  checks.push('authorized image bytes');
  const args = {
    card_id: card.id,
    expected_revision: card.revision,
    title: 'MCP 实际写入验证',
    command_id: randomUUID(),
  };
  const edited = await ok('tb_update_card_title', args);
  assert.deepEqual(await ok('tb_update_card_title', args), edited);
  assert.equal(
    (
      await client.call('tb_update_card_title', {
        ...args,
        command_id: randomUUID(),
      })
    ).error.code,
    'CONFLICT',
  );
  checks.push('write idempotency and stale revision rejection');
  assert.equal(
    (
      await client.call('tb_get_board_outline', {
        board_id: board,
        cursor: outline.next_cursor,
      })
    ).error.code,
    'STALE_CURSOR',
  );
  checks.push('stale pagination rejected');
  await readonly.initialize();
  assert.equal(
    (
      await readonly.call('tb_update_card_title', {
        ...args,
        expected_revision: edited.revision,
        command_id: randomUUID(),
      })
    ).error.code,
    'READ_ONLY_SCOPE',
  );
  checks.push('read-only process ceiling');
  const createdRef = (
    await ok('tb_create_reference', {
      board_id: board,
      command_id: randomUUID(),
      reference: {
        title: 'Synthetic source',
        raw_citation: 'Invented for acceptance; not a research claim.',
      },
    })
  ).data;
  await ok('tb_update_reference', {
    reference_id: createdRef.id,
    expected_revision: 1,
    command_id: randomUUID(),
    patch: { notes: 'Evidence still needs verification' },
  });
  checks.push('create and patch bibliography');
  const actions = [
    {
      key: 'a',
      action: {
        kind: 'create_rich_card',
        board_id: board,
        title: 'Batch hypothesis',
        plain_text: 'Unverified idea',
        reference_ids: [createdRef.id],
      },
    },
    {
      key: 'b',
      action: {
        kind: 'create_rich_card',
        board_id: board,
        title: 'Batch check',
        plain_text: 'What evidence would refute it?',
      },
    },
    {
      key: 'edge',
      action: {
        kind: 'put_edge',
        board_id: board,
        source_id: '$a.id',
        target_id: '$b.id',
        bullets: ['Test the idea'],
        detail: 'Synthetic acceptance',
        directed: true,
        source_arrow: true,
        source_side: 'bottom',
        target_side: 'top',
        label_visible: true,
      },
    },
  ];
  const before = snapshot();
  const batch = { command_id: randomUUID(), commands: actions, dry_run: true };
  await ok('tb_apply_batch', batch);
  assert.deepEqual(snapshot(), before);
  checks.push('dry run writes nothing');
  const bad = globalThis.structuredClone(actions);
  bad[2].action.target_id = 'unauthorized-id';
  assert.equal(
    (
      await client.call('tb_apply_batch', {
        command_id: randomUUID(),
        commands: bad,
      })
    ).ok,
    false,
  );
  assert.deepEqual(snapshot(), before);
  checks.push('batch rollback including audit and history');
  batch.dry_run = false;
  const result = await ok('tb_apply_batch', batch);
  assert.deepEqual(await ok('tb_apply_batch', batch), result);
  assert.equal(
    snapshot().data.history.undo_count,
    before.data.history.undo_count + 1,
  );
  checks.push('atomic batch and one history step');
  const a = result.data.results[0].result.data,
    b = result.data.results[1].result.data;
  await ok('tb_update_card', {
    card_id: b.id,
    expected_revision: b.revision,
    command_id: randomUUID(),
    patch: { title: 'New check', x: 750 },
  });
  const linked = await ok('tb_link_card_reference', {
    card_id: b.id,
    reference_id: createdRef.id,
    expected_revision: b.revision + 1,
    command_id: randomUUID(),
    role: 'counterevidence',
    note: 'Inspect the source',
  });
  await ok('tb_unlink_card_reference', {
    card_id: b.id,
    reference_id: createdRef.id,
    expected_revision: linked.revision,
    command_id: randomUUID(),
  });
  checks.push('rich card patch and citation links');
  const r = await ok('tb_create_region', {
    board_id: board,
    name: 'MCP scope',
    description: 'Hypothesis and tests',
    path: 'M0 0H800V600H0Z',
    style: { color: '#334455' },
    command_id: randomUUID(),
  });
  const regionId = r.data.results[0].result.data.id;
  let reg = (await ok('tb_get_region', { region_id: regionId })).data;
  assert.equal(reg.color, '#334455');
  assert.equal(reg.description, 'Hypothesis and tests');
  assert.equal(reg.path, undefined);
  await ok('tb_add_region_members', {
    region_id: regionId,
    expected_revision: reg.revision,
    card_ids: [a.id, b.id],
    command_id: randomUUID(),
  });
  reg = (
    await ok('tb_get_region', { region_id: regionId, include_geometry: true })
  ).data;
  await ok('tb_move_region_with_members', {
    region_id: regionId,
    expected_revision: reg.revision,
    dx: 30,
    dy: 20,
    member_snapshot: reg.members.map((m) => ({
      id: m.id,
      revision: m.revision,
    })),
    command_id: randomUUID(),
  });
  reg = (await ok('tb_get_region', { region_id: regionId })).data;
  await ok('tb_edit_region_geometry', {
    region_id: regionId,
    expected_revision: reg.revision,
    path: 'M30 20H900V650H30Z',
    command_id: randomUUID(),
  });
  checks.push('region creation style members geometry and atomic member move');
  const target = cli('execute', {
    command: {
      command_id: randomUUID(),
      action: { kind: 'create_workspace', name: 'Copy destination' },
    },
  }).data;
  grant('write');
  const preview = await ok('tb_preview_region_copy', { region_id: regionId });
  const copied = await ok('tb_copy_region', {
    region_id: regionId,
    expected_revision: preview.data.revision ?? preview.revision,
    expected_change_seq: preview.data.change_seq ?? preview.change_seq,
    destination_board_id: target.board_id,
    dx: 100,
    dy: 100,
    command_id: randomUUID(),
  });
  assert.notEqual(copied.data.card_id_map[a.id], a.id);
  checks.push('cross-project independent copy');
  const independent = (
    await ok('tb_create_card', {
      command_id: randomUUID(),
      board_id: board,
      title: 'Standalone MCP card',
      plain_text: 'Synthetic source check',
      reference_ids: [createdRef.id],
    })
  ).data;
  const edgeArgs = {
    command_id: randomUUID(),
    board_id: board,
    source_id: independent.id,
    target_id: a.id,
    bullets: ['Initial'],
    detail: '',
    target_arrow: false,
    source_arrow: true,
  };
  const tempEdge = await ok('tb_put_edge', edgeArgs);
  const changedEdge = await ok('tb_put_edge', {
    ...edgeArgs,
    command_id: randomUUID(),
    edge_id: tempEdge.data.id,
    expected_revision: tempEdge.revision,
    bullets: ['Edited'],
  });
  await ok('tb_delete_edge', {
    command_id: randomUUID(),
    edge_id: tempEdge.data.id,
    expected_revision: changedEdge.revision,
  });
  const currentRegion = (await ok('tb_get_region', { region_id: regionId }))
    .data;
  await ok('tb_remove_region_members', {
    command_id: randomUUID(),
    region_id: regionId,
    expected_revision: currentRegion.revision,
    card_ids: [b.id],
  });
  assert.equal(
    (await ok('tb_get_region', { region_id: regionId })).data.members.length,
    1,
  );
  checks.push(
    'standalone create card and edge create edit delete and member removal',
  );

  const edges = await ok('tb_get_edges', { board_id: board });
  assert.ok(edges.data.some((e) => e.source_id === a.id));
  assert.ok((await ok('tb_search', { query: 'New check' })).data.length);
  const changes = await ok('tb_get_changes', { after_seq: before.change_seq });
  assert.ok(changes.data.some((c) => c.actor.startsWith('mcp:')));
  checks.push('search edges and committed external changes');
  await ok('tb_create_board', {
    workspace_id: workspace,
    name: 'Second canvas',
    command_id: randomUUID(),
  });
  checks.push('new canvas shares project collection');
  assert.equal(cli('probe_agent_connection').ok, true);
  checks.push('desktop stdio handshake check');
  grant('none');
  assert.equal(
    (await client.call('tb_get_card', { card_id: card.id })).error.code,
    'NOT_AUTHORIZED',
  );
  assert.equal((await client.call('tb_apply_batch', batch)).ok, false);
  checks.push('revocation blocks cached batch result');
  console.log(
    JSON.stringify(
      {
        ok: true,
        transport: 'real stdio JSON-RPC',
        server: info.serverInfo,
        tools: list.tools.map((t) => t.name),
        checks,
      },
      null,
      2,
    ),
  );
} finally {
  await Promise.all([client.close(), readonly.close()]);
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
