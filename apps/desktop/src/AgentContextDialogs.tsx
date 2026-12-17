import { coreMessage } from './coreMessages';
import { tr, systemLabel, locale, separator } from './i18n';
import { useEffect, useState } from 'react';
import { call, errorMessage } from './bridge';
import { Dialog } from './Dialog';

export type ObjectKind = 'card' | 'region' | 'edge';
export type ObjectReference = {
  reference: string;
  path: string;
  revision: number;
};
export type ResolvedReference = {
  kind: ObjectKind;
  id: string;
  board_id: string;
  workspace_id: string;
  title: string;
  revision: number;
  referenced_revision: number;
  stale: boolean;
};
type ReceiptObject = {
  kind: string;
  id: string;
  title: string;
  board_id?: string;
  card_id?: string;
  change: 'created' | 'updated' | 'deleted';
  fields?: string[];
  before?: string;
  after?: string;
};
type Receipt = {
  id: number;
  label: string;
  actor: string;
  created_at: string;
  applied: boolean;
  objects: ReceiptObject[];
  counts: { created: number; updated: number; deleted: number };
};
const kindNames: Record<string, string> = {
  card: '思想卡',
  region: '区域',
  edge: '关系',
  reference: '文献',
  workspace: '项目',
  board: '画板',
  link: '文献关联',
  membership: '区域成员',
};
const fieldNames: Record<string, string> = {
  title: '标题',
  name: '名称',
  plain_text: '正文',
  content_json: '图文内容',
  title_content_json: '标题格式',
  description: '说明',
  detail: '详细说明',
  bullets: '关系摘要',
  bullets_json: '关系摘要',
  role: '引用用途',
  note: '引用备注',
  notes: '备注',
  x: '水平位置',
  y: '垂直位置',
  width: '宽度',
  height: '高度',
  path: '区域轮廓',
  source: '加入方式',
  source_id: '起点卡片',
  target_id: '终点卡片',
  reference_id: '文献标识',
  card_id: '卡片标识',
  region_id: '区域标识',
  color: '颜色',
  fill_visible: '显示填充',
  fill_opacity: '填充透明度',
  border_visible: '显示边框',
  label_visible: '显示标题',
  label_font_size: '标题字号',
  title_font_size: '标题字号',
  directed: '终点箭头',
  source_arrow: '起点箭头',
  source_side: '起点位置',
  target_side: '终点位置',
};
function readableSummary(value?: string) {
  return (
    value?.replace(
      /^([a-z_]+):/gm,
      (label, field: string) =>
        `${systemLabel(fieldNames[field] ?? label.slice(0, -1))}${locale() === 'en' ? ': ' : '：'}`,
    ) || tr('（无）')
  );
}
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const referencePattern = new RegExp(
  `thoughtboard:v1/${uuid}/${uuid}/${uuid}/(?:card|region|edge)/${uuid}/[1-9][0-9]*(?![0-9a-zA-Z_/])`,
);
export function actorName(actor: string) {
  return actor === 'user' ? tr('你在 App 中的操作') : actor;
}
export function LocateReferenceDialog({
  onClose,
  onLocate,
}: {
  onClose: () => void;
  onLocate: (reference: string) => Promise<void>;
}) {
  const [value, setValue] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={tr('按引用定位')}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <p>
        {tr(
          '粘贴区域引用或智能体返回的对象引用，回到对应区域、思想卡或关系。只定位当前资料库中的对象。',
        )}
      </p>
      <label>
        {tr('对象引用')}
        <textarea
          rows={5}
          autoFocus
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button disabled={busy} onClick={onClose}>
          {tr('取消')}
        </button>
        <button
          className="primary"
          disabled={busy || !value.trim()}
          onClick={() => {
            setBusy(true);
            setError('');
            const reference =
              value.match(referencePattern)?.[0] ?? value.trim();
            void onLocate(reference)
              .catch((failure) => setError(errorMessage(failure)))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? tr('正在定位…') : tr('定位对象')}
        </button>
      </footer>
    </Dialog>
  );
}
export function HistoryReceiptDialog({
  historyId,
  onClose,
  onLocate,
}: {
  historyId: number;
  onClose: () => void;
  onLocate: (kind: ObjectKind, id: string) => Promise<void>;
}) {
  const [receipt, setReceipt] = useState<Receipt | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void call<{ data: Receipt }>('get_history_receipt', { historyId })
      .then((value) => {
        if (!cancelled) setReceipt(value.data);
      })
      .catch((failure) => {
        if (!cancelled) setError(errorMessage(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [historyId]);
  return (
    <Dialog
      title={tr('查看改动')}
      className="receipt-dialog"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      {!receipt && !error && <p>{tr('正在读取已保存的操作记录…')}</p>}
      {receipt && (
        <>
          <p>
            <strong>{coreMessage(systemLabel(receipt.label))}</strong> ·{' '}
            {actorName(receipt.actor)} ·{' '}
            {new Date(
              receipt.created_at.replace(' ', 'T') + 'Z',
            ).toLocaleString(locale())}
          </p>
          <p>
            {receipt.applied ? tr('已应用') : tr('已撤销')}
            {tr(' · 新增')} {receipt.counts.created}
            {tr(' · 修改 ')}
            {receipt.counts.updated}
            {tr(' · 删除')} {receipt.counts.deleted}
          </p>
          <p className="muted">
            {tr(
              '以下为该次提交的内容摘要；定位后显示对象的最新版本。撤销按操作历史顺序进行。',
            )}
          </p>
          <ol className="receipt-objects">
            {receipt.objects.map((item, index) => {
              const kind = (
                ['card', 'region', 'edge'].includes(item.kind)
                  ? item.kind
                  : item.card_id
                    ? 'card'
                    : null
              ) as ObjectKind | null;
              return (
                <li key={`${item.kind}:${item.id}:${index}`}>
                  <header>
                    <strong>
                      {item.title ||
                        systemLabel(kindNames[item.kind] || item.kind)}
                    </strong>
                    <span>
                      {systemLabel(kindNames[item.kind] || item.kind)} ·{' '}
                      {
                        {
                          created: tr('新增'),
                          updated: tr('修改'),
                          deleted: tr('删除'),
                        }[item.change]
                      }
                    </span>
                  </header>
                  {item.fields?.length ? (
                    <p className="muted">
                      {tr('涉及：')}
                      {item.fields
                        .map((field) => systemLabel(fieldNames[field] ?? field))
                        .join(separator())}
                    </p>
                  ) : null}
                  {(item.before || item.after) && (
                    <details>
                      <summary>{tr('查看内容变化摘要')}</summary>
                      <div className="receipt-comparison">
                        <section>
                          <h3>{tr('修改前')}</h3>
                          <pre>{readableSummary(item.before)}</pre>
                        </section>
                        <section>
                          <h3>{tr('修改后')}</h3>
                          <pre>{readableSummary(item.after)}</pre>
                        </section>
                      </div>
                    </details>
                  )}
                  {kind && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        setError('');
                        void onLocate(kind, item.card_id ?? item.id)
                          .catch((failure) => setError(errorMessage(failure)))
                          .finally(() => setBusy(false));
                      }}
                    >
                      {tr('定位')}
                      {systemLabel(kindNames[kind])}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button disabled={busy} onClick={onClose}>
          {tr('关闭')}
        </button>
      </footer>
    </Dialog>
  );
}
