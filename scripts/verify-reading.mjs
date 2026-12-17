// Cross-platform transport test. Only isolated disposable libraries are used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, copyFileSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const exe = resolve(
  'target/debug/thoughtboard-cli' +
    (process.platform === 'win32' ? '.exe' : ''),
);
const [flag, file, option, output, ...extra] = process.argv.slice(2);
if (
  (flag !== undefined &&
    (!['--write-fixture', '--from'].includes(flag) || !file)) ||
  (option !== undefined &&
    (flag !== '--from' || option !== '--write-return' || !output)) ||
  extra.length
)
  throw Error(
    'Use --from FIXTURE [--write-return NEW_FILE] or --write-fixture NEW_FILE',
  );
const root = mkdtempSync(join(tmpdir(), 'thoughtboard-read-'));
const title = '复核图 3b 的实验条件';
const note = '第 17 页 · 图 3b · 虚构示例，不能作为论文证据';
const boardName = '待复核的反证';
function library(name) {
  const dir = join(root, name);
  const call = (command, args = {}) =>
    JSON.parse(
      execFileSync(exe, ['--data-dir', dir, 'bridge'], {
        input: JSON.stringify({ command, args }),
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, THOUGHTBOARD_SETUP_HOME: join(root, 'home') },
      }),
    );
  return {
    call,
    read: () => call('get_snapshot').data,
    run: (action) =>
      call('execute', { command: { command_id: randomUUID(), action } }),
  };
}
function send(from, anchor, path) {
  const data = from.read();
  const project = data.boards.find(
    (b) => b.id === anchor.board_id,
  ).workspace_id;
  const out = from.call('export_pack', { path, workspaceId: project, anchor });
  assert.equal(out.verified, true);
  return path;
}
function receive(to, path, name) {
  const before = to.read();
  const preview = to.call('preview_pack', { path });
  assert.deepEqual(preview.resume, { board: boardName, card: title });
  assert.equal(preview.counts.cards, 7);
  assert.equal(preview.counts.assets, 1);
  assert.equal(preview.counts.references, 3);
  assert.equal(preview.counts.regions, 2);
  assert.equal(preview.counts.edges, 5);
  assert.equal(preview.counts.region_memberships, 8);
  assert.deepEqual(to.read(), before);
  const restored = to.call('restore_pack', {
    path,
    sha256: preview.sha256,
    names: [name],
    commandId: randomUUID(),
  }).data;
  const d = to.read();
  const board = d.boards.find((b) => b.id === restored.board_id);
  const card = d.cards.find((c) => c.id === restored.card_id);
  assert.equal(card.title, title);
  assert.equal(board.name, boardName);
  assert.equal(card.board_id, board.id);
  assert.equal(
    d.workspaces.find((w) => w.id === board.workspace_id).name,
    name,
  );
  assert.equal(
    to
      .call('get_agent_access')
      .data.find((g) => g.workspace_id === board.workspace_id).mode,
    'none',
  );
  const link = d.links.find((l) => l.card_id === card.id);
  assert.equal(link.note, note);
  assert.equal(link.role, 'opposes');
  assert.ok(!before.cards.some((c) => c.id === card.id));
  return { card_id: card.id, board_id: board.id };
}
try {
  const a = library('原设备'),
    b = library('接收设备');
  execFileSync(exe, ['--data-dir', join(root, '原设备'), 'init-reading-demo']);
  const data = a.read();
  const workspace_id = data.workspaces[0].id;
  const board_id = a.run({
    kind: 'create_board',
    workspace_id,
    name: boardName,
  }).data.id;
  const reference_id = data.references[0].id;
  const card = a.run({
    kind: 'create_rich_card',
    board_id,
    title,
    x: 4200,
    y: -1900,
    plain_text: '这是待核的个人判断。换机后应回到此卡。',
    reference_ids: [reference_id],
  }).data;
  a.run({
    kind: 'set_card_references',
    card_id: card.id,
    expected_revision: card.revision,
    reference_ids: [reference_id],
    annotations: [{ reference_id, role: 'opposes', note }],
  });
  a.call('set_agent_access', {
    expectedRevision: a.call('get_agent_access').revision,
    grants: [{ workspace_id, mode: 'read' }],
  });
  const path =
    flag === '--from'
      ? resolve(file)
      : send(
          a,
          { card_id: card.id, board_id },
          join(root, '虚构续读测试.thoughtpack'),
        );
  const second = receive(b, path, '接收设备 · 虚构示例');
  assert.notEqual(second.card_id, card.id);
  const returned = send(b, second, join(root, '回传.thoughtpack'));
  const back = receive(a, returned, '往返副本 · 虚构示例');
  assert.notEqual(second.card_id, back.card_id);
  assert.equal(a.read().workspaces.length, 2);
  assert.equal(a.read().references.length, data.references.length);
  assert.equal(
    a.call('get_agent_access').data.find((g) => g.workspace_id === workspace_id)
      .mode,
    'read',
  );
  if (flag === '--write-fixture')
    copyFileSync(path, resolve(file), constants.COPYFILE_EXCL);
  if (output) copyFileSync(returned, resolve(output), constants.COPYFILE_EXCL);
  console.log(
    JSON.stringify({
      ok: true,
      platform: process.platform,
      fixture: flag === '--from' ? 'provided' : 'generated',
      transfers: 2,
      cards: 7,
      assets: 1,
      readingAnchorRemapped: true,
      linkPreserved: true,
      separateGrants: true,
    }),
  );
} finally {
  rmSync(root, {
    recursive: true,
    force: true,
    maxRetries: 4,
    retryDelay: 120,
  });
}
