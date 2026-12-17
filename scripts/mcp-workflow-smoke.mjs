// Real stdio boundary checks. All libraries and research material are disposable fiction.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { mcpClient } from './mcp-client.mjs';

const root = await mkdtemp(join(tmpdir(), 'thoughtboard-workflow-'));
const cliBinary = resolve(
  `target/debug/thoughtboard-cli${process.platform === 'win32' ? '.exe' : ''}`,
);
const executable = process.argv[2];
const client = mcpClient(root, true, executable, ['--export-dir', root]);
const readonly = mcpClient(root, false, executable);
const checks = [];
const metrics = {
  calls: 0,
  output_schema_samples: 0,
  text_pages: 0,
  maximum_text_response_bytes: 0,
};
const ajv = new Ajv2020({ strict: false, validateFormats: false });
let tools;
const schemas = new Map();
const observed = new Set();
function cli(command, args = {}) {
  const value = JSON.parse(
    execFileSync(cliBinary, ['--data-dir', root, 'bridge'], {
      encoding: 'utf8',
      input: JSON.stringify({ command, args }),
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
  assert.equal(value.ok, true, JSON.stringify(value));
  return value;
}
function run(action) {
  return cli('execute', { command: { command_id: randomUUID(), action } });
}
function snapshot() {
  return cli('get_snapshot');
}
function grants(entries) {
  cli('set_agent_access', {
    expectedRevision: cli('get_agent_access').revision,
    grants: entries.map(([workspace_id, mode]) => ({ workspace_id, mode })),
  });
}
async function call(name, args = {}, peer = client) {
  const response = await peer.request('tools/call', { name, arguments: args });
  const value =
    response.structuredContent ?? JSON.parse(response.content[0].text);
  const validator = schemas.get(name);
  assert.ok(
    validator(value),
    `${name} output schema: ${JSON.stringify(validator.errors)}`,
  );
  metrics.calls++;
  metrics.output_schema_samples++;
  observed.add(name);
  return value;
}
async function ok(name, args = {}) {
  const value = await call(name, args);
  assert.equal(value.ok, true, `${name}: ${JSON.stringify(value)}`);
  return value;
}
async function error(name, args, code) {
  const value = await call(name, args);
  assert.equal(value.ok, false, JSON.stringify(value));
  assert.equal(value.error.code, code, JSON.stringify(value));
  return value;
}
function sample(schema, rootSchema = schema, key = '') {
  if (schema === true) return {};
  if (schema.$ref) {
    const target = schema.$ref
      .replace(/^#\//, '')
      .split('/')
      .reduce((v, k) => v[k], rootSchema);
    return sample(target, rootSchema, key);
  }
  if ('const' in schema) return schema.const;
  if (schema.enum) return schema.enum.find((v) => v !== null);
  if (schema.anyOf || schema.oneOf)
    return sample(
      (schema.anyOf ?? schema.oneOf).find((s) => s.type !== 'null'),
      rootSchema,
      key,
    );
  const type = Array.isArray(schema.type)
    ? schema.type.find((t) => t !== 'null')
    : schema.type;
  if (type === 'object' || schema.properties)
    return Object.fromEntries(
      (schema.required ?? []).map((k) => [
        k,
        sample(schema.properties[k], rootSchema, k),
      ]),
    );
  if (type === 'array')
    return Array.from({ length: schema.minItems ?? 0 }, () =>
      sample(schema.items, rootSchema),
    );
  if (type === 'integer' || type === 'number')
    return Math.max(schema.minimum ?? 1, 1);
  if (type === 'boolean') return false;
  if (type === 'string')
    return key === 'command_id' ? randomUUID() : 'synthetic';
  return {};
}
const card = (id) => ok('tb_get_card', { card_id: id });
try {
  const seed = cli('seed_demo');
  const workspace = seed.data.workspaces[0].id;
  const board = seed.data.boards[0].id;
  const cardId = seed.data.cards[0].id;
  const regionId = seed.data.regions[0].id;
  await client.initialize();
  await readonly.initialize();
  tools = (await client.request('tools/list')).tools;
  for (const name of [
    'tb_edit_card_text',
    'tb_get_text',
    'tb_resolve_reference',
  ])
    assert.ok(tools.some((t) => t.name === name));
  for (const tool of tools) {
    assert.ok(tool.outputSchema, `${tool.name} missing output schema`);
    schemas.set(tool.name, ajv.compile(tool.outputSchema));
    const validateInput = ajv.compile(tool.inputSchema);
    const args = sample(tool.inputSchema);
    assert.ok(
      validateInput(args),
      `${tool.name} generated input: ${JSON.stringify(validateInput.errors)}`,
    );
    // Zero grants + a read-only process: actual success/error envelopes for every tool,
    // without giving the generic schema sampler permission to modify content.
    await call(tool.name, args, readonly);
  }
  assert.equal(observed.size, tools.length);
  const searchInput = ajv.compile(
    tools.find((t) => t.name === 'tb_search').inputSchema,
  );
  assert.ok(searchInput({ query: '热', scope: 'regions', limit: 100 }));
  for (const bad of [
    { query: '热', scope: 'unknown' },
    { query: '热', limit: 0 },
    { query: '热', limit: 101 },
  ])
    assert.equal(searchInput(bad), false);
  const invalidScope = await client.request('tools/call', {
    name: 'tb_search',
    arguments: { query: '热', scope: 'unknown' },
  });
  assert.equal(invalidScope.isError, true);
  await error('tb_search', { query: '热', limit: 101 }, 'VALIDATION_ERROR');
  checks.push(
    'Every advertised tool output schema compiled with Ajv2020 and validated against a real response; scope enum and paging bounds agree with runtime',
  );

  grants([[workspace, 'write']]);
  const packPath = join(root, '测试分享.thoughtpack');
  const pack = (
    await ok('tb_export_pack', {
      scope: 'workspace',
      workspace_id: workspace,
      path: packPath,
    })
  ).data;
  assert.equal(pack.verified, true);
  assert.match(pack.sha256, /^[a-f0-9]{64}$/);
  assert.equal(
    (
      await call(
        'tb_export_pack',
        { scope: 'workspace', workspace_id: workspace, path: packPath },
        readonly,
      )
    ).ok,
    false,
  );
  const initial = (await card(cardId)).data;
  const referenceId = initial.references[0].reference_id;
  async function link(extra = {}) {
    const current = await card(cardId);
    return ok('tb_link_card_reference', {
      command_id: randomUUID(),
      card_id: cardId,
      reference_id: referenceId,
      expected_revision: current.revision,
      ...extra,
    });
  }
  const citation = async () =>
    (await card(cardId)).data.references.find(
      (r) => r.reference_id === referenceId,
    );
  await link({ role: 'evidence', note: 'Original evidence explanation' });
  await link();
  assert.equal((await citation()).role, 'evidence');
  assert.equal((await citation()).note, 'Original evidence explanation');
  const filtered = await ok('tb_get_reference', {
    reference_id: referenceId,
    board_id: board,
    role: 'evidence',
  });
  assert.ok(
    filtered.data.cards.some(
      (c) => c.id === cardId && c.note === 'Original evidence explanation',
    ),
  );
  assert.ok(
    filtered.data.cards.every(
      (c) => c.role === 'evidence' && c.board_id === board,
    ),
  );
  assert.deepEqual(
    (
      await ok('tb_get_reference', {
        reference_id: referenceId,
        role: 'unassigned-role',
      })
    ).data.cards,
    [],
  );
  assert.ok(
    (
      await ok('tb_search', {
        scope: 'cards',
        query: 'Original evidence explanation',
      })
    ).data.some((c) => c.id === cardId),
  );
  checks.push(
    'Find evidence by its linked note and filter reverse citations by board and role',
  );
  await link({ role: null });
  assert.equal((await citation()).role, null);
  assert.equal((await citation()).note, 'Original evidence explanation');
  await link({ note: null });
  assert.equal((await citation()).note, '');
  const rev = (await card(cardId)).revision;
  await ok('tb_apply_batch', {
    command_id: randomUUID(),
    commands: [
      {
        key: 'set_note',
        action: {
          kind: 'link_card_reference',
          card_id: cardId,
          reference_id: referenceId,
          expected_revision: rev,
          linked: true,
          role: 'contrast',
          note: 'Batch explanation',
        },
      },
      {
        key: 'ensure_link',
        action: {
          kind: 'link_card_reference',
          card_id: cardId,
          reference_id: referenceId,
          expected_revision: '$set_note.revision',
          linked: true,
        },
      },
    ],
  });
  assert.equal((await citation()).note, 'Batch explanation');
  assert.equal((await citation()).role, 'contrast');
  checks.push(
    'Single and batch citation updates preserve omitted role/note, apply values, and explicitly clear null',
  );

  const other = run({
    kind: 'create_workspace',
    name: 'Hidden synthetic project',
  }).data;
  run({
    kind: 'set_workspace_reference',
    workspace_id: other.id,
    expected_revision: 1,
    reference_id: referenceId,
    included: true,
  });
  const beforeSeq = snapshot().change_seq;
  const sharedRequest = {
    command_id: randomUUID(),
    commands: [
      {
        key: 'local_citation',
        action: {
          kind: 'link_card_reference',
          card_id: cardId,
          reference_id: referenceId,
          expected_revision: (await card(cardId)).revision,
          linked: true,
          note: 'Local operation with shared bibliography',
        },
      },
    ],
  };
  const saved = await ok('tb_apply_batch', sharedRequest);
  assert.deepEqual(await ok('tb_apply_batch', sharedRequest), saved);
  const visible = await ok('tb_get_changes', { after_seq: beforeSeq });
  assert.ok(visible.data.length > 0);
  assert.ok(!JSON.stringify(visible).includes(other.id));
  const sharedRef = await ok('tb_get_reference', { reference_id: referenceId });
  run({
    kind: 'patch_reference',
    id: referenceId,
    expected_revision: sharedRef.revision,
    patch: { notes: 'Trusted shared metadata change' },
  });
  const changes = await ok('tb_get_changes', { after_seq: saved.change_seq });
  const invalidated = changes.data.find((x) => x.kind === 'scope_invalidated');
  assert.ok(invalidated);
  assert.deepEqual(Object.keys(invalidated).sort(), [
    'kind',
    'requires_refresh',
    'seq',
  ]);
  assert.ok(!JSON.stringify(changes).includes(other.id));
  grants([]);
  await error('tb_apply_batch', sharedRequest, 'NOT_AUTHORIZED');
  grants([[workspace, 'write']]);
  checks.push(
    'Shared bibliography local batch retries and notifies; global cross-project changes emit a redacted refresh signal; real revocation denies cached replay',
  );

  const old = (await card(cardId)).data;
  const image = old.content_json.root.children.find(
    (n) => n.type === 'thought-image',
  );
  const baseText = {
    type: 'text',
    version: 1,
    text: '热',
    format: 0,
    style: '',
    mode: 'normal',
    detail: 0,
  };
  const suffix = {
    ...baseText,
    text: '保留格式',
    format: 2,
    style: 'color: #aa2233;',
  };
  const content = {
    root: {
      type: 'root',
      version: 1,
      children: [
        {
          type: 'paragraph',
          version: 1,
          children: [
            baseText,
            { ...baseText, text: '应力', format: 1 },
            suffix,
          ],
        },
        image,
      ],
    },
  };
  await ok('tb_update_card', {
    command_id: randomUUID(),
    card_id: cardId,
    expected_revision: old.revision,
    patch: { content_json: content },
  });
  const prepared = await card(cardId);
  const objectReference = prepared.data.object_reference;
  assert.equal(
    (await ok('tb_resolve_reference', { reference: objectReference })).data
      .stale,
    false,
  );
  const edited = await ok('tb_edit_card_text', {
    command_id: randomUUID(),
    card_id: cardId,
    expected_revision: prepared.revision,
    edits: [
      { op: 'replace_unique', find: '热应力', replace: '残余应力' },
      { op: 'append_paragraph', text: '追加一段证据说明' },
    ],
  });
  const afterEdit = (await card(cardId)).data;
  assert.deepEqual(afterEdit.content_json.root.children[1], image);
  assert.deepEqual(afterEdit.content_json.root.children[0].children[2], suffix);
  assert.deepEqual(afterEdit.references, prepared.data.references);
  assert.ok(afterEdit.plain_text.includes('残余应力保留格式'));
  const resolved = await ok('tb_resolve_reference', {
    reference: objectReference,
  });
  assert.equal(resolved.data.id, cardId);
  assert.equal(resolved.data.stale, true);
  const wrongLibrary = objectReference.replace(
    /^(thoughtboard:v1\/)[^/]+/,
    `$1${randomUUID()}`,
  );
  await error(
    'tb_resolve_reference',
    { reference: wrongLibrary },
    'VALIDATION_ERROR',
  );
  grants([]);
  await error(
    'tb_resolve_reference',
    { reference: objectReference },
    'NOT_AUTHORIZED',
  );
  grants([[workspace, 'write']]);
  const beforeFailure = snapshot();
  const failed = await error(
    'tb_apply_batch',
    {
      command_id: randomUUID(),
      commands: [
        {
          key: 'append',
          action: {
            kind: 'edit_card_text',
            id: cardId,
            expected_revision: edited.revision,
            edits: [{ op: 'append_paragraph', text: 'Must roll back' }],
          },
        },
        {
          key: 'stale_edit',
          action: {
            kind: 'edit_card_text',
            id: cardId,
            expected_revision: edited.revision,
            edits: [{ op: 'append_paragraph', text: 'Conflict' }],
          },
        },
      ],
    },
    'CONFLICT',
  );
  assert.equal(failed.error.step_key, 'stale_edit');
  assert.equal(failed.error.step_index, 1);
  assert.equal(failed.committed, false);
  assert.deepEqual(snapshot(), beforeFailure);
  await error(
    'tb_edit_card_text',
    {
      command_id: randomUUID(),
      card_id: cardId,
      expected_revision: edited.revision,
      edits: [
        { op: 'append_paragraph', text: 'aaa' },
        { op: 'replace_unique', find: 'aa', replace: 'b' },
      ],
    },
    'VALIDATION_ERROR',
  );
  assert.deepEqual(snapshot(), beforeFailure);
  await ok('tb_apply_batch', {
    command_id: randomUUID(),
    commands: [
      {
        key: 'append',
        action: {
          kind: 'edit_card_text',
          id: cardId,
          expected_revision: edited.revision,
          edits: [{ op: 'append_paragraph', text: 'Batch text edit' }],
        },
      },
    ],
  });
  checks.push(
    'Partial text tools and batches preserve image/style/citations; ambiguous matches and stale revisions roll back with the failing step; object references resolve version/library/current grants',
  );

  const beforeLayout = snapshot();
  const currentRegion = (await ok('tb_get_region', { region_id: regionId }))
    .data;
  const layout = {
    command_id: randomUUID(),
    dry_run: true,
    commands: [
      ...Array.from({ length: 6 }, (_, i) => ({
        key: `new_${i}`,
        action: {
          kind: 'create_rich_card',
          board_id: board,
          title: `Synthetic layout ${i}`,
          ...(i % 2 ? { near_region_id: regionId } : {}),
          width: 250 + i * 20,
          height: 180 + i * 10,
        },
      })),
      {
        key: 'citation',
        action: {
          kind: 'link_card_reference',
          card_id: '$new_0.id',
          expected_revision: '$new_0.revision',
          reference_id: referenceId,
          linked: true,
        },
      },
      {
        key: 'edge',
        action: {
          kind: 'put_edge',
          board_id: board,
          source_id: '$new_0.id',
          target_id: '$new_1.id',
          bullets: ['Synthetic relation'],
          detail: '',
          directed: true,
          label_visible: true,
        },
      },
      {
        key: 'members',
        action: {
          kind: 'set_region_members',
          id: regionId,
          expected_revision: currentRegion.revision,
          include_ids: ['$new_0.id', '$new_1.id'],
          exclude_ids: [],
        },
      },
    ],
  };
  assert.equal((await ok('tb_apply_batch', layout)).committed, false);
  assert.deepEqual(snapshot(), beforeLayout);
  layout.dry_run = false;
  await ok('tb_apply_batch', layout);
  const afterLayout = snapshot();
  const oldIds = new Set(beforeLayout.data.cards.map((c) => c.id));
  for (const oldCard of beforeLayout.data.cards)
    assert.deepEqual(
      afterLayout.data.cards.find((c) => c.id === oldCard.id),
      oldCard,
    );
  for (const added of afterLayout.data.cards.filter((c) => !oldIds.has(c.id)))
    for (const otherCard of afterLayout.data.cards.filter(
      (c) => c.id !== added.id,
    )) {
      assert.ok(
        added.x + added.width + 32 <= otherCard.x ||
          otherCard.x + otherCard.width + 32 <= added.x ||
          added.y + added.height + 32 <= otherCard.y ||
          otherCard.y + otherCard.height + 32 <= added.y,
      );
    }
  assert.equal(
    afterLayout.data.history.undo_count,
    beforeLayout.data.history.undo_count + 1,
  );
  run({
    kind: 'undo',
    expected_history_version: afterLayout.data.history.version,
  });
  const restored = snapshot();
  assert.equal(restored.data.cards.length, beforeLayout.data.cards.length);
  assert.deepEqual(restored.data.links, beforeLayout.data.links);
  assert.deepEqual(restored.data.memberships, beforeLayout.data.memberships);
  assert.equal(restored.data.edges.length, beforeLayout.data.edges.length);
  checks.push(
    'Automatic new-card placement avoids old/new cards; dry run changes no content; cards/citations/edge/membership undo together without moving old cards',
  );

  const longText = '🔬热应力 "quoted" \\路径\n'.repeat(3500) + 'END';
  const longCard = await ok('tb_create_card', {
    command_id: randomUUID(),
    board_id: board,
    title: 'Synthetic long text',
    plain_text: longText,
  });
  const textArgs = {
    entity_type: 'card',
    entity_id: longCard.data.id,
    field: 'plain_text',
    expected_revision: longCard.revision,
    max_bytes: 4096,
  };
  let chunk = await ok('tb_get_text', textArgs);
  const firstCursor = chunk.next_cursor;
  let recovered = '';
  while (chunk) {
    const bytes = Buffer.byteLength(JSON.stringify(chunk));
    assert.ok(bytes <= textArgs.max_bytes);
    assert.equal(bytes, chunk.budget.serialized_bytes);
    metrics.maximum_text_response_bytes = Math.max(
      metrics.maximum_text_response_bytes,
      bytes,
    );
    metrics.text_pages++;
    recovered += chunk.data.text;
    if (!chunk.next_cursor) break;
    assert.ok(metrics.text_pages < 1000);
    chunk = await ok('tb_get_text', { ...textArgs, cursor: chunk.next_cursor });
  }
  assert.equal(recovered, longText);
  assert.ok(metrics.text_pages > 1);
  await ok('tb_edit_card_text', {
    command_id: randomUUID(),
    card_id: longCard.data.id,
    expected_revision: longCard.revision,
    edits: [{ op: 'append_paragraph', text: 'A new revision' }],
  });
  await error(
    'tb_get_text',
    { ...textArgs, cursor: firstCursor },
    'STALE_CURSOR',
  );
  grants([]);
  await error(
    'tb_get_text',
    { ...textArgs, cursor: firstCursor },
    'NOT_AUTHORIZED',
  );
  checks.push(
    'Bounded UTF-8 long-text chunks reconstruct exact Chinese/emoji/escapes; every serialized response respects budget; changed data and revoked grants reject continuation',
  );
  console.log(
    JSON.stringify(
      {
        ok: true,
        executed_at: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        synthetic_only: true,
        tool_count: tools.length,
        tools_with_real_schema_samples: observed.size,
        checks,
        metrics,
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
