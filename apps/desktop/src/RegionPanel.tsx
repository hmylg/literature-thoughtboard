import { tr, counted } from './i18n';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { drafts } from './drafts';
import { call, errorMessage } from './bridge';
import type { Mutate, Region, ToolMode, RegionDetails } from './types';
import { Icon } from './Icon';
type Style = Pick<
  Region,
  | 'name'
  | 'description'
  | 'color'
  | 'fill_visible'
  | 'fill_opacity'
  | 'border_visible'
  | 'label_visible'
  | 'label_font_size'
>;
const styleOf = (r: Region): Style => ({
  name: r.name,
  description: r.description,
  color: r.color,
  fill_visible: r.fill_visible,
  fill_opacity: r.fill_opacity,
  border_visible: r.border_visible,
  label_visible: r.label_visible,
  label_font_size: r.label_font_size,
});
export function RegionPanel({
  region,
  regions,
  mode,
  radius,
  onMode,
  onRadius,
  onSelect,
  onCreate,
  onClose,
  mutate,
  onDirty,
  changeSeq,
  onMembers,
  onDelete,
  onCopy,
  onCopyReference,
  copyingReference,
  noteSize,
  onNoteSize,
}: {
  noteSize: number;
  onNoteSize: (size: number) => void;
  region?: Region;
  regions: Region[];
  mode: ToolMode;
  radius: number;
  onMode: (v: ToolMode) => void;
  onRadius: (v: number) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onClose: () => void;
  mutate: Mutate;
  onDirty: (id: string, value: boolean) => void;
  changeSeq: number;
  onMembers: (include: string[], exclude: string[]) => Promise<void>;
  onDelete: () => void;
  onCopy: () => void;
  onCopyReference: () => void;
  copyingReference: boolean;
}) {
  // One group at a time keeps the panel calm: appearance is what people open
  // it for; members and shape tools unfold when asked for or when needed.
  const [open, setOpen] = useState({
    style: true,
    members: false,
    shape: mode !== 'select',
  });
  const toggle = (key: keyof typeof open) =>
    setOpen((o) => ({ ...o, [key]: !o[key] }));
  useEffect(() => {
    if (mode !== 'select') setOpen((o) => ({ ...o, shape: true }));
  }, [mode]);
  const [memberCount, setMemberCount] = useState(0),
    [candidateCount, setCandidateCount] = useState(0);
  // Cards waiting inside a contour are the one thing worth unfolding for,
  // once per region so a deliberate collapse is respected.
  const prompted = useRef('');
  const regionId = region?.id ?? '';
  const onSummary = useCallback(
    (members: number, candidates: number) => {
      setMemberCount(members);
      setCandidateCount(candidates);
      if (candidates > 0 && prompted.current !== regionId) {
        prompted.current = regionId;
        setOpen((o) => ({ ...o, members: true }));
      }
    },
    [regionId],
  );
  return (
    <aside className="region-panel" aria-label={tr('区域管理')}>
      <header>
        <strong>{tr('区域')}</strong>
        <button aria-label={tr('关闭区域管理')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="region-list">
        {regions.map((r) => (
          <button
            key={r.id}
            aria-pressed={r.id === region?.id}
            onClick={() => onSelect(r.id)}
          >
            <i style={{ background: r.color }} />
            {r.name}
            {!r.path && <small>{tr('待绘制')}</small>}
          </button>
        ))}
      </div>
      <div className="region-actions">
        <button onClick={onCreate}>{tr('＋ 新建区域')}</button>
      </div>
      {region && (
        <>
          <Group
            title={tr('外观')}
            open={open.style}
            onToggle={() => toggle('style')}
          >
            <RegionStyle
              key={region.id}
              region={region}
              mutate={mutate}
              onDirty={onDirty}
              disabled={mode !== 'select'}
              noteSize={noteSize}
              onNoteSize={onNoteSize}
            />
          </Group>
          <Group
            title={tr('成员')}
            meta={
              candidateCount
                ? tr('{0} · {1} 张待加入', memberCount, candidateCount)
                : String(memberCount)
            }
            open={open.members}
            onToggle={() => toggle('members')}
          >
            <RegionMembers
              key={region.id}
              region={region}
              changeSeq={changeSeq}
              onMembers={onMembers}
              onSummary={onSummary}
            />
          </Group>
          <Group
            title={tr('修改形状')}
            open={open.shape}
            onToggle={() => toggle('shape')}
          >
            <fieldset className="shape-tools" aria-label={tr('修改形状')}>
              <div>
                {(
                  [
                    'select',
                    'rectangle',
                    'ellipse',
                    'round',
                    'square',
                    'erase',
                  ] as ToolMode[]
                ).map((m, i) => (
                  <button
                    key={m}
                    aria-pressed={mode === m}
                    onClick={() => onMode(m)}
                  >
                    {
                      [
                        tr('选择'),
                        tr('矩形'),
                        tr('椭圆'),
                        tr('圆刷'),
                        tr('方刷'),
                        tr('擦除'),
                      ][i]
                    }
                  </button>
                ))}
              </div>
              <label>
                {tr('笔刷直径 ')}
                <output>{Math.round(radius * 2)}</output>
                <input
                  aria-label={tr('笔刷大小')}
                  type="range"
                  min="4"
                  max="200"
                  value={radius}
                  onChange={(e) => onRadius(Number(e.target.value))}
                />
              </label>
            </fieldset>
            <p className="muted panel-hint">
              {tr(
                '修改形状不会移动卡片；按 Esc 取消。要连同卡片一起移动，拖动区域标题或旁边的 ⠿。',
              )}
            </p>
          </Group>
          <div className="region-actions region-actions-end">
            <button onClick={onCopy}>{tr('复制区域和卡片')}</button>
            <button onClick={onCopyReference} disabled={copyingReference}>
              {copyingReference
                ? tr('正在保存并复制…')
                : tr('复制引用给智能体')}
            </button>
            <button className="danger" onClick={onDelete}>
              {tr('删除区域（保留卡片）')}
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
// Collapsed groups stay mounted (only hidden) so drafts, autosave timers and
// loaded member lists survive folding.
function Group({
  title,
  meta,
  open,
  onToggle,
  children,
}: {
  title: string;
  meta?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className={`panel-group ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="panel-group-head"
        aria-expanded={open}
        onClick={onToggle}
      >
        <Icon name="chevronRight" size={12} />
        <span>{title}</span>
        {meta && <small>{meta}</small>}
      </button>
      <div className="panel-group-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
function RegionStyle({
  region,
  mutate,
  onDirty,
  disabled,
  noteSize,
  onNoteSize,
}: {
  noteSize: number;
  onNoteSize: (size: number) => void;
  region: Region;
  mutate: Mutate;
  onDirty: (id: string, value: boolean) => void;
  disabled: boolean;
}) {
  const [form, setForm] = useState(() => styleOf(region)),
    [error, setError] = useState('');
  const pending = useRef<{
      value: Style;
      changed: (keyof Style)[];
      revision: number;
      serial: number;
    } | null>(null),
    running = useRef<Promise<boolean> | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    current = useRef(region),
    serial = useRef(0);
  current.current = region;
  const save = useCallback(() => {
    clearTimeout(timer.current);
    if (running.current) return running.current;
    running.current = (async () => {
      while (pending.current) {
        const p = pending.current;
        try {
          const r = await mutate({
            kind: 'style_region',
            id: region.id,
            expected_revision: p.revision,
            ...p.value,
          });
          if (pending.current?.serial === p.serial) {
            pending.current = null;
            onDirty(`region:${region.id}`, false);
          } else if (pending.current) {
            pending.current.revision = r.revision;
          }
          setError('');
        } catch (e) {
          setError(errorMessage(e));
          return false;
        }
      }
      return true;
    })().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [region.id, mutate, onDirty]);
  useEffect(() => {
    drafts.set(`region:${region.id}`, { flush: save });
    return () => {
      clearTimeout(timer.current);
      drafts.delete(`region:${region.id}`);
    };
  }, [region.id, save]);
  useEffect(() => {
    if (!pending.current) setForm(styleOf(region));
  }, [region]);
  function edit(patch: Partial<Style>) {
    const value = { ...form, ...patch };
    setForm(value);
    pending.current = {
      value,
      changed: [
        ...new Set([
          ...(pending.current?.changed ?? []),
          ...(Object.keys(patch) as (keyof Style)[]),
        ]),
      ],
      revision: pending.current?.revision ?? current.current.revision,
      serial: ++serial.current,
    };
    onDirty(`region:${region.id}`, true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 450);
  }
  return (
    <fieldset
      className="region-style"
      aria-label={tr('外观')}
      disabled={disabled}
    >
      <label>
        {tr('区域名称')}
        <input
          aria-label={tr('区域名称')}
          value={form.name}
          onChange={(e) => edit({ name: e.target.value })}
        />
      </label>
      <label>
        {tr('区域说明')}
        <textarea
          rows={2}
          value={form.description}
          onChange={(e) => edit({ description: e.target.value })}
        />
      </label>
      <label>
        {tr('标题字号')}
        <select
          aria-label={tr('区域标题字号')}
          value={form.label_font_size}
          onChange={(e) => edit({ label_font_size: Number(e.target.value) })}
        >
          {[12, 14, 16, 18, 20, 24, 28, 32, 40].map((size) => (
            <option key={size} value={size}>
              {size}px
            </option>
          ))}
        </select>
      </label>
      <label>
        {tr('说明字号')}
        <select
          aria-label={tr('区域说明字号')}
          value={noteSize}
          onChange={(e) => onNoteSize(Number(e.target.value))}
        >
          {[12, 13, 14, 15, 16, 18, 20].map((size) => (
            <option key={size} value={size}>
              {size}px
            </option>
          ))}
        </select>
      </label>
      <label className="color-row">
        {tr('颜色')}
        <input
          aria-label={tr('区域颜色')}
          type="color"
          value={form.color}
          onChange={(e) => edit({ color: e.target.value })}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={form.fill_visible}
          onChange={(e) => edit({ fill_visible: e.target.checked })}
        />
        {tr('显示填充')}
      </label>
      <label>
        {tr('填充不透明度 ')}
        <output>{Math.round(form.fill_opacity * 100)}%</output>
        <input
          aria-label={tr('填充不透明度')}
          type="range"
          min="0"
          max="100"
          value={Math.round(form.fill_opacity * 100)}
          onChange={(e) => edit({ fill_opacity: Number(e.target.value) / 100 })}
        />
      </label>
      <div className="check-row">
        <label className="check">
          <input
            type="checkbox"
            checked={form.border_visible}
            onChange={(e) => edit({ border_visible: e.target.checked })}
          />
          {tr('显示边线')}
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={form.label_visible}
            onChange={(e) => edit({ label_visible: e.target.checked })}
          />
          {tr('显示名称')}
        </label>
      </div>
      {error && (
        <div role="alert" className="failure">
          {error}
          <p>
            {tr('最新名称：')}
            {region.name}
            {tr('；最新说明：')}
            {region.description || tr('未填写')}
          </p>
          <button
            onClick={() => {
              if (!pending.current) return;
              const p = pending.current;
              const base = styleOf(current.current);
              for (const key of p.changed)
                Object.assign(base, { [key]: p.value[key] });
              p.value = base;
              p.revision = current.current.revision;
              setForm(base);
              void save();
            }}
          >
            {tr('在最新外观上应用我的修改')}
          </button>
          <button
            onClick={() =>
              void navigator.clipboard.writeText(
                JSON.stringify(pending.current?.value),
              )
            }
          >
            {tr('复制外观草稿')}
          </button>
          <button onClick={() => void save()}>{tr('重试')}</button>
          <button
            onClick={() => {
              pending.current = null;
              setForm(styleOf(current.current));
              onDirty(`region:${region.id}`, false);
              setError('');
            }}
          >
            {tr('放弃外观草稿')}
          </button>
        </div>
      )}
    </fieldset>
  );
}

function RegionMembers({
  region,
  changeSeq,
  onMembers,
  onSummary,
}: {
  region: Region;
  changeSeq: number;
  onMembers: (include: string[], exclude: string[]) => Promise<void>;
  onSummary: (members: number, candidates: number) => void;
}) {
  const [details, setDetails] = useState<RegionDetails | null>(null),
    [search, setSearch] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void call<RegionDetails>('get_region_details', { id: region.id })
      .then((value) => {
        if (active) {
          setDetails(value);
          setError('');
        }
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [region.id, region.revision, changeSeq]);
  const candidates =
    details?.cards.filter(
      (c) => c.inside && !c.member && c.source !== 'manual_exclude',
    ) ?? [];
  const memberTotal = details?.cards.filter((c) => c.member).length ?? 0;
  useEffect(() => {
    if (details) onSummary(memberTotal, candidates.length);
  }, [details, memberTotal, candidates.length, onSummary]);
  async function change(include: string[], exclude: string[]) {
    setBusy(true);
    const previous = details;
    setDetails((old) =>
      old
        ? {
            ...old,
            cards: old.cards.map((c) =>
              include.includes(c.id)
                ? { ...c, member: true, source: 'manual_include' }
                : exclude.includes(c.id)
                  ? { ...c, member: false, source: 'manual_exclude' }
                  : c,
            ),
          }
        : old,
    );
    try {
      await onMembers(include, exclude);
      setError('');
    } catch (e) {
      setDetails(previous);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset
      className="region-members"
      aria-label={tr('成员')}
      disabled={busy}
    >
      <input
        aria-label={tr('筛选区域成员')}
        placeholder={tr('搜索本板思想卡')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {candidates.length > 0 && (
        <button
          onClick={() =>
            void change(
              candidates.map((c) => c.id),
              [],
            )
          }
        >
          {tr('加入范围内的 {0}', counted(candidates.length, ' 张卡'))}
        </button>
      )}
      <div className="member-list">
        {details?.cards
          .filter((c) => c.title.includes(search))
          .map((c) => (
            <label className="check" key={c.id}>
              <input
                type="checkbox"
                aria-label={tr('区域成员：{0}', c.title)}
                checked={c.member}
                onChange={(e) =>
                  void change(
                    e.target.checked ? [c.id] : [],
                    e.target.checked ? [] : [c.id],
                  )
                }
              />
              <span>
                {c.title}
                <small>
                  {c.member
                    ? c.inside
                      ? tr('已加入')
                      : tr('已加入 · 轮廓外')
                    : c.source === 'manual_exclude'
                      ? tr('已排除')
                      : c.inside
                        ? tr('范围内 · 待加入')
                        : tr('未加入')}
                </small>
              </span>
            </label>
          ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
