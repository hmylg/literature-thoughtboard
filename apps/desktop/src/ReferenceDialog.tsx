import { coreMessage } from './coreMessages';
import { tr } from './i18n';
import { doiKey } from './citation';
import type { Snapshot } from './types';
import { useState } from 'react';
import { Dialog } from './Dialog';
import { call, errorMessage } from './bridge';
import type { Mutate, Reference, ReferenceInput } from './types';
import { Icon } from './Icon';
const blank = (): ReferenceInput => ({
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
  metadata_source: 'manual',
  parse_confidence: null,
});
type Entry = { reference: ReferenceInput; warnings: string[] };
export function ReferenceDialog({
  data,
  reference,
  onClose,
  mutate,
  includeBoardId,
}: {
  data: Snapshot['data'];
  reference?: Reference;
  onClose: () => void;
  mutate: Mutate;
  includeBoardId?: string;
}) {
  const [form, setForm] = useState<ReferenceInput>(() =>
    reference
      ? (Object.fromEntries(
          Object.keys(blank()).map((k) => [
            k,
            reference[k as keyof Reference] ??
              blank()[k as keyof ReferenceInput],
          ]),
        ) as ReferenceInput)
      : blank(),
  );
  const [raw, setRaw] = useState(''),
    [entries, setEntries] = useState<Entry[]>([]),
    [index, setIndex] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [touched, setTouched] = useState(false);
  const edit = <K extends keyof ReferenceInput>(
    key: K,
    value: ReferenceInput[K],
  ) => {
    setTouched(true);
    setForm((old) => ({ ...old, [key]: value }));
  };
  const close = () => {
    if (!touched || window.confirm(tr('放弃当前尚未保存的文献字段？')))
      onClose();
  };
  async function parse() {
    setBusy(true);
    setError('');
    try {
      const r = await call<{ data: Entry[] }>('preview_references', {
        text: raw,
      });
      setEntries(r.data);
      setIndex(0);
      setForm(r.data[0].reference);
      setTouched(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const key = doiKey(form.doi);
  const duplicates = key
    ? data.references.filter(
        (r) => r.id !== reference?.id && doiKey(r.doi) === key,
      )
    : [];
  const matchesLater = key
    ? entries.slice(index + 1).filter((e) => doiKey(e.reference.doi) === key)
        .length
    : 0;
  function next() {
    setError('');
    if (index + 1 < entries.length) {
      setIndex(index + 1);
      setForm(entries[index + 1].reference);
      setTouched(true);
    } else {
      setTouched(false);
      onClose();
    }
  }
  async function reuse(existing: Reference) {
    setBusy(true);
    setError('');
    try {
      const board = data.boards.find((b) => b.id === includeBoardId);
      const project = data.workspaces.find((w) => w.id === board?.workspace_id);
      if (
        project &&
        !data.workspace_references.some(
          (l) =>
            l.workspace_id === project.id && l.reference_id === existing.id,
        )
      ) {
        await mutate({
          kind: 'set_workspace_reference',
          workspace_id: project.id,
          expected_revision: project.revision,
          reference_id: existing.id,
          included: true,
        });
      }
      next();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function save(explicit = false) {
    if (duplicates.length && !explicit) {
      setError(tr('请核对相同 DOI 的记录，再选择要保留的版本。'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await mutate({
        kind: 'put_reference',
        id: reference?.id ?? null,
        expected_revision: reference?.revision ?? null,
        reference: form,
        include_board_id: includeBoardId ?? null,
      });
      next();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={reference ? tr('编辑文献') : tr('添加文献')} onClose={close}>
      {!reference && (
        <details className="import-panel" open={!entries.length}>
          <summary>{tr('粘贴普通引用 / BibTeX / RIS')}</summary>
          <textarea
            aria-label={tr('引用原文')}
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              setTouched(true);
            }}
            rows={4}
            placeholder={tr('粘贴后先解析、再逐条核对。不会自动联网。')}
          />
          <button disabled={busy || !raw.trim()} onClick={() => void parse()}>
            {tr('解析并预览')}
          </button>
        </details>
      )}
      {entries.length > 0 && (
        <div className="import-status">
          {tr('第 {0} / {1} 条', index + 1, entries.length)}
          {entries[index].warnings.map((w, i) => (
            <p key={i}>{coreMessage(w)}</p>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          {tr('标题')}
          <input
            autoFocus
            required
            value={form.title}
            onChange={(e) => edit('title', e.target.value)}
          />
        </label>
        <fieldset>
          <legend>{tr('作者（按署名顺序）')}</legend>
          {form.authors.map((a, i) => (
            <div className="author-row" key={i}>
              <input
                aria-label={tr('作者 {0} 姓或全名', i + 1)}
                placeholder={tr('姓 / 机构 / 中文全名')}
                value={a.family}
                onChange={(e) =>
                  edit(
                    'authors',
                    form.authors.map((v, j) =>
                      j === i ? { ...v, family: e.target.value } : v,
                    ),
                  )
                }
              />
              <input
                aria-label={tr('作者 {0} 名', i + 1)}
                placeholder={tr('名（可留空）')}
                value={a.given}
                onChange={(e) =>
                  edit(
                    'authors',
                    form.authors.map((v, j) =>
                      j === i ? { ...v, given: e.target.value } : v,
                    ),
                  )
                }
              />
              <button
                type="button"
                aria-label={tr('上移作者 {0}', i + 1)}
                disabled={!i}
                onClick={() => {
                  const a = [...form.authors];
                  [a[i - 1], a[i]] = [a[i], a[i - 1]];
                  edit('authors', a);
                }}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={tr('移除作者 {0}', i + 1)}
                onClick={() =>
                  edit(
                    'authors',
                    form.authors.filter((_a, j) => i !== j),
                  )
                }
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              edit('authors', [...form.authors, { family: '', given: '' }])
            }
          >
            {tr('＋ 作者')}
          </button>
        </fieldset>
        <div className="form-grid">
          <label>
            {tr('年份')}
            <input
              type="number"
              min="1"
              max="9999"
              value={form.year ?? ''}
              onChange={(e) =>
                edit('year', e.target.value ? Number(e.target.value) : null)
              }
            />
          </label>
          <label>
            {tr('发表日期')}
            <input
              value={form.publication_date}
              placeholder={tr('例如 2026-11-05')}
              onChange={(e) => edit('publication_date', e.target.value)}
            />
          </label>
        </div>
        <label>
          {tr('期刊 / 会议')}
          <input
            value={form.venue}
            onChange={(e) => edit('venue', e.target.value)}
          />
        </label>
        <div className="form-grid">
          <label>
            DOI
            <input
              value={form.doi}
              onChange={(e) => edit('doi', e.target.value)}
            />
          </label>
          <label>
            {tr('网址')}
            <input
              type="url"
              value={form.url}
              onChange={(e) => edit('url', e.target.value)}
            />
          </label>
        </div>
        {matchesLater > 0 && (
          <p role="status" className="duplicate-note">
            {tr(
              '本批后面还有 {0} 条相同 DOI，保存后可逐条复用。',
              matchesLater,
            )}
          </p>
        )}
        {!!duplicates.length && (
          <section className="duplicate-note" role="status">
            <strong>{tr('已有相同 DOI 的文献')}</strong>
            <p>
              {tr('当前填写 · ')}
              {form.title} {form.year}
            </p>
            {duplicates.map((r) => (
              <div key={r.id}>
                <p>
                  {tr('库中已有 · ')}
                  {r.title} {r.year} · {r.doi}
                </p>
                {r.notes && <p>{r.notes.slice(0, 120)}</p>}
                {!reference && (
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => void reuse(r)}
                  >
                    {tr('复用已有文献')}
                  </button>
                )}
              </div>
            ))}
            <small>
              {reference
                ? tr('保存将保留两条记录。')
                : tr('复用会保留已有内容，跳过当前填写的字段。')}
            </small>
          </section>
        )}
        <label>
          {tr('标签（用逗号分隔）')}
          <input
            value={form.tags.join(', ')}
            onChange={(e) =>
              edit(
                'tags',
                e.target.value.split(/[,，]/).map((v) => v.trim()),
              )
            }
          />
        </label>
        <label>
          {tr('备注')}
          <textarea
            rows={3}
            value={form.notes}
            onChange={(e) => edit('notes', e.target.value)}
          />
        </label>
        <details>
          <summary>{tr('原始引用与解析来源')}</summary>
          <textarea
            aria-label={tr('保存的原始引用')}
            rows={4}
            value={form.raw_citation}
            onChange={(e) => edit('raw_citation', e.target.value)}
          />
          <p className="muted">
            {tr('来源：')}
            {form.metadata_source} ·{' '}
            {form.parse_confidence === null
              ? tr('手工录入')
              : tr(
                  '解析置信参考 {0}%',
                  Math.round(form.parse_confidence * 100),
                )}
          </p>
        </details>
        <label className="check">
          <input
            type="checkbox"
            checked={form.metadata_status === 'verified'}
            onChange={(e) =>
              edit(
                'metadata_status',
                e.target.checked ? 'verified' : 'unverified',
              )
            }
          />
          {tr('我已对照来源核对这些字段')}
        </label>
        {error && (
          <p role="alert" className="failure">
            {error}
          </p>
        )}
        <footer>
          <button type="button" onClick={close}>
            {tr('取消')}
          </button>
          {entries.length > 1 && (
            <button type="button" disabled={busy} onClick={next}>
              {tr('跳过此条')}
            </button>
          )}
          {duplicates.length ? (
            <button
              type="button"
              disabled={busy}
              onClick={(e) => {
                if (e.currentTarget.form?.reportValidity()) void save(true);
              }}
            >
              {reference ? tr('确认保留相同 DOI') : tr('仍另存一条')}
            </button>
          ) : (
            <button className="primary" disabled={busy} type="submit">
              {busy
                ? tr('保存中…')
                : index + 1 < entries.length
                  ? tr('保存并核对下一条')
                  : tr('保存文献')}
            </button>
          )}
        </footer>
      </form>
    </Dialog>
  );
}
