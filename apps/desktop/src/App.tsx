import { coreMessage } from './coreMessages';
import {
  tr,
  locale,
  useLanguage,
  alternateLanguage,
  switchLanguage,
  systemLabel,
} from './i18n';
import { flushSync } from 'react-dom';
import {
  seedReadingPlace,
  useReadingPlace,
  recentBoard,
  workspaceLabel,
} from './reading';
import { AgentDialog } from './AgentDialog';
import {
  HistoryReceiptDialog,
  LocateReferenceDialog,
  actorName,
  type ObjectKind,
  type ObjectReference,
  type ResolvedReference,
} from './AgentContextDialogs';
import { AppearanceDialog } from './AppearanceDialog';
import { PackDialog, type PackMode } from './PackDialog';
import { HelpDialog, Welcome } from './Welcome';
import { PracticeGuide, usePractice } from './Practice';
import { WorkspaceHome } from './WorkspaceHome';
import { MoreMenu } from './MoreMenu';
import { RegionResize } from './RegionResize';
import { RegionTray } from './RegionTray';
import { RegionNote } from './RegionNote';
import { CanvasOverlay } from './CanvasOverlay';
import {
  BrushCursor,
  CanvasViewport,
  MAX_BOARD_ZOOM,
  ZoomPresets,
} from './CanvasViewport';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  MiniMap,
  applyNodeChanges,
  useReactFlow,
  MarkerType,
  ConnectionMode,
  type NodeChange,
} from '@xyflow/react';
import { isTauri } from '@tauri-apps/api/core';
import { ThoughtNode, type ThoughtFlowNode } from './ThoughtNode';
import { displaySides } from './edgeSides';
import { Library } from './Library';
import { ReferenceDialog } from './ReferenceDialog';
import { RegionPanel } from './RegionPanel';
import { EdgeDialog } from './EdgeDialog';
import { CopyRegionDialog } from './CopyRegionDialog';
import { RelationEdge, type ThoughtEdge } from './RelationEdge';
import { NameDialog, LinkDialog, DeleteDialog } from './WorkbenchDialogs';
import { CardSearch } from './CardSearch';
import { sourceIndex } from './citation';
import { call, errorMessage, isDesktop, openStorageFolder } from './bridge';
import { drafts, flushDrafts } from './drafts';
import {
  paint,
  screenToWorld,
  contains,
  regionLabel,
  translate,
  bounds,
  type Point,
} from './geometry';
import type {
  Card,
  Region,
  Reference,
  Snapshot,
  ToolMode,
  Preferences,
  Mutate,
  MutationResult,
  Relation,
} from './types';
import '@xyflow/react/dist/style.css';
import './styles.css';
import { Icon } from './Icon';
const nodeTypes = { thought: ThoughtNode };
const edgeTypes = { thought: RelationEdge };
type Modal =
  | { type: 'reference'; reference?: Reference; includeBoardId?: string }
  | { type: 'copy-region'; region: Region }
  | {
      type: 'edge';
      edge?: Relation;
      sourceId?: string;
      targetId?: string;
      sourceSide?: string;
      targetSide?: string;
    }
  | { type: 'links'; card: Card }
  | {
      type: 'delete';
      entity: Card | Reference;
      entityType: 'card' | 'reference';
      snapshot: Snapshot;
    }
  | {
      type: 'name';
      title: string;
      initial: string;
      submit: (name: string) => Promise<void>;
    }
  | { type: 'search'; reference?: Reference }
  | { type: 'locate-reference' }
  | { type: 'receipt'; historyId: number }
  | { type: 'pack'; mode: PackMode }
  | { type: 'help' }
  | { type: 'appearance' }
  | { type: 'agent' };
/** Share of each pointer step the brush follows (1 = no steadying). */
const BRUSH_FOLLOW = 0.45;
const defaults: Preferences = {
  sidebar_width: 280,
  sidebar_open: true,
  active_board: null,
  brush_radius: 26,
  library_columns: 'auto',
};
// Ordinary text inputs have a local edit stack. A Lexical editor on the
// canvas deliberately uses the persistent, revision-checked board history.
function localInput(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest('input,textarea,select,dialog[open]')
  );
}
function Workbench() {
  useLanguage();
  const [home, setHome] = useState(false);
  const [resizePreview, setResizePreview] = useState<{
    id: string;
    path: string;
  } | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null),
    [nodes, setNodes] = useState<ThoughtFlowNode[]>([]),
    [activeId, setActiveId] = useState('');
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [pendingCount, setPendingCount] = useState(0),
    [dirty, setDirty] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<ToolMode>('select'),
    [preview, setPreview] = useState<string | null>(null),
    [pointer, setPointer] = useState<Point | null>(null),
    [selectedRegion, setSelectedRegion] = useState(''),
    // Region whose thought-bubble note is open beside its title.
    [noteRegion, setNoteRegion] = useState<string | null>(null),
    [regionPanel, setRegionPanel] = useState(false),
    [miniMap, setMiniMap] = useState(false),
    [creationTools, setCreationTools] = useState(false),
    [creatingRegion, setCreatingRegion] = useState(false),
    [edgePanel, setEdgePanel] = useState(false),
    [historyPending, setHistoryPending] = useState(false),
    [historyOpen, setHistoryOpen] = useState(false),
    // Per-viewer display choice; storage may be unavailable, which only means
    // the default (shown) comes back next time.
    [cardCitations, setCardCitationsState] = useState(() => {
      try {
        return localStorage.getItem('thoughtboard.cardCitations') !== 'off';
      } catch {
        return true;
      }
    }),
    [externalReceipt, setExternalReceipt] = useState<number | null>(null),
    [copyingReference, setCopyingReference] = useState(false),
    [historyToast, setHistoryToast] = useState<{
      text: string;
      id: number;
    } | null>(null),
    [movePreview, setMovePreview] = useState<{
      id: string;
      path: string;
    } | null>(null);
  const [prefs, setPrefs] = useState<Preferences>(defaults),
    [modal, setModal] = useState<Modal | null>(null),
    [back, setBack] = useState<{
      id: string;
      x: number;
      y: number;
      zoom: number;
    } | null>(null),
    [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  // One thing is selected at a time: picking a region lets go of the card,
  // so its floating format bar does not linger over the region being edited.
  useEffect(() => {
    if (selectedRegion)
      setNodes((old) =>
        old.some((n) => n.selected)
          ? old.map((n) => ({ ...n, selected: false }))
          : old,
      );
  }, [selectedRegion]);
  // Text size of each region's note (hover preview and the note card). A
  // per-viewer display preference like the card citations switch: kept in
  // localStorage by region id, not in the database.
  const [noteSizes, setNoteSizes] = useState<Record<string, number>>(() => {
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem('thoughtboard.regionNoteSize') ?? '{}',
      );
      return saved && typeof saved === 'object'
        ? (saved as Record<string, number>)
        : {};
    } catch {
      return {};
    }
  });
  const noteSize = (id: string) => {
    const size = Number(noteSizes[id]);
    return size >= 12 && size <= 24 ? size : 14;
  };
  const setNoteSize = (id: string, size: number) =>
    setNoteSizes((old) => {
      const next = { ...old, [id]: size };
      try {
        localStorage.setItem(
          'thoughtboard.regionNoteSize',
          JSON.stringify(next),
        );
      } catch {
        /* display preference only */
      }
      return next;
    });
  const setCardCitations = (on: boolean) => {
    setCardCitationsState(on);
    try {
      localStorage.setItem('thoughtboard.cardCitations', on ? 'on' : 'off');
    } catch {
      /* display preference only */
    }
  };
  const current = useRef<Snapshot | null>(null),
    observedChangeSeq = useRef<number | null>(null),
    busy = useRef(0),
    dirtyRef = useRef(new Set<string>()),
    prefRef = useRef(defaults),
    // Library width before the two-column toggle widened it, so turning the
    // toggle off gives the canvas its space back.
    widthBeforeTwo = useRef<number | null>(null),
    hydrated = useRef(false),
    prefQueue = useRef<Promise<unknown>>(Promise.resolve()),
    modalRef = useRef(modal);
  modalRef.current = modal;
  const drawing = useRef<{
      start: Point;
      last: Point;
      /** Latest unsmoothed pointer position; the stroke catches up on release. */
      raw: Point;
      initial: string;
      path: string;
      region: Region | null;
    } | null>(null),
    canvas = useRef<HTMLDivElement>(null);
  const regionDrag = useRef<{
    start: Point;
    region: Region;
    cards: Card[];
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const preparingDrag = useRef(false),
    ignoreRegionClick = useRef(false),
    historyBusy = useRef(false);
  const nudges = useRef<{
    id: string;
    steps: Point[];
    done: Promise<boolean>;
  } | null>(null);
  const regionGroup = useRef<SVGGElement>(null);
  const changesFrame = useRef<number | undefined>(undefined),
    queuedChanges = useRef<NodeChange<ThoughtFlowNode>[]>([]);
  const handleNodeChanges = useCallback(
    (changes: NodeChange<ThoughtFlowNode>[]) => {
      queuedChanges.current.push(...changes);
      // Measurements must update React after ResizeObserver's delivery phase.
      // This also coalesces continuous resize events without swallowing warnings.
      if (changesFrame.current !== undefined) return;
      changesFrame.current = requestAnimationFrame(() => {
        const batch = queuedChanges.current;
        queuedChanges.current = [];
        changesFrame.current = undefined;
        setNodes((old) => applyNodeChanges(batch, old));
        for (const change of batch)
          if (
            change.type === 'position' &&
            change.position &&
            change.dragging !== true
          )
            drafts.get(change.id)?.patch?.(change.position);
      });
    },
    [],
  );
  useEffect(
    () => () => {
      if (changesFrame.current !== undefined)
        cancelAnimationFrame(changesFrame.current);
    },
    [],
  );
  const flow = useReactFlow();
  const refresh = useCallback(async () => {
    const value = await call<Snapshot>('get_snapshot');
    // A slower poll must never replace a newer committed command response.
    if (current.current && value.change_seq < current.current.change_seq)
      return;
    current.current = value;
    observedChangeSeq.current ??= value.change_seq;
    setSnapshot(value);
    if (!hydrated.current) {
      hydrated.current = true;
      prefRef.current = value.data.preferences.value;
      setPrefs(prefRef.current);
      setActiveId(
        value.data.boards.find((b) => b.id === prefRef.current.active_board)
          ?.id ??
          value.data.boards[0]?.id ??
          '',
      );
    }
  }, []);
  const refreshCard = useCallback(
    async (result?: MutationResult<Card>) => {
      const base = current.current;
      if (base && result && base.change_seq + 1 === result.change_seq) {
        const history = await call<Snapshot['data']['history'] | null>(
          'card_history',
          { expectedSeq: result.change_seq },
        ).catch(() => null);
        if (history && current.current === base) {
          const card = result.data;
          const cards = base.data.cards.slice();
          const at = cards.findIndex((c) => c.id === card.id);
          cards[at < 0 ? cards.length : at] = card;
          const next = {
            ...base,
            change_seq: result.change_seq,
            data: { ...base.data, cards, history },
          };
          current.current = next;
          setSnapshot(next);
          return;
        }
      }
      await refresh();
    },
    [refresh],
  );
  const markDirty = useCallback((id: string, value: boolean) => {
    if (value) dirtyRef.current.add(id);
    else dirtyRef.current.delete(id);
    setDirty(new Set(dirtyRef.current));
  }, []);
  const mutate: Mutate = useCallback(
    async <T,>(action: Record<string, unknown>) => {
      busy.current++;
      setPendingCount(busy.current);
      setError('');
      try {
        const result = await call<MutationResult<T>>('execute', {
          command: { command_id: crypto.randomUUID(), action },
        });
        if (
          action.kind === 'create_rich_card' &&
          Array.isArray(action.reference_ids) &&
          !action.reference_ids.length
        )
          await refreshCard(result as MutationResult<Card>);
        else await refresh();
        return result;
      } catch (e) {
        setError(errorMessage(e));
        throw e;
      } finally {
        busy.current--;
        setPendingCount(busy.current);
      }
    },
    [refresh, refreshCard],
  );
  const preferences = useCallback(
    (patch: Partial<Preferences>) => {
      prefRef.current = { ...prefRef.current, ...patch };
      setPrefs(prefRef.current);
      prefQueue.current = prefQueue.current
        .catch(() => {})
        .then(async () => {
          if (!current.current) return;
          await mutate({
            kind: 'set_preferences',
            expected_revision: current.current.data.preferences.revision,
            preferences: prefRef.current,
          });
        });
      void prefQueue.current.catch(() => {});
    },
    [mutate],
  );
  const flushEdits = useCallback(async () => {
    await prefQueue.current.catch(() => {});
    const saved = await flushDrafts();
    if (!saved) {
      setError(tr('还有未保存的修改，请先处理卡片或区域中的提示。'));
      return false;
    }
    return true;
  }, []);
  const safe = useCallback(async () => {
    if (nudges.current && !(await nudges.current.done)) return false;
    return flushEdits();
  }, [flushEdits]);
  const activeBoard =
    snapshot?.data.boards.find((b) => b.id === activeId) ??
    snapshot?.data.boards[0];
  const practice = usePractice(snapshot?.data, activeBoard?.id);
  const [practiceSidebar, setPracticeSidebar] = useState(true);
  const sidebarOpen = practice.active ? practiceSidebar : prefs.sidebar_open;
  function showSidebar(open: boolean) {
    if (practice.active) setPracticeSidebar(open);
    else preferences({ sidebar_open: open });
  }
  const {
    flush: saveReadingPlace,
    restore: restoreReadingPlace,
    fit: fitPractice,
  } = useReadingPlace(
    home ? undefined : activeBoard,
    current,
    canvas,
    !!practice.active,
  );
  const openingPractice = useRef(false);
  const navigate = useCallback(
    async (id: string) => {
      if (!(await safe())) return false;
      saveReadingPlace();
      setBack(null);
      setHome(false);
      setMode('select');
      setRegionPanel(false);
      setCreationTools(false);
      setCreatingRegion(false);
      setEdgePanel(false);
      setSelectedRegion('');
      setPreview(null);
      drawing.current = null;
      flushSync(() => setActiveId(id));
      if (prefRef.current.active_board !== id)
        preferences({ active_board: id });
      return true;
    },
    [safe, preferences, saveReadingPlace],
  );
  const cardAction = useCallback(
    async (card: Card, action: 'references' | 'delete') => {
      if (!(await safe()) || !current.current) return;
      const latest = current.current.data.cards.find((c) => c.id === card.id);
      if (!latest) return;
      if (action === 'references') setModal({ type: 'links', card: latest });
      else if (action === 'delete')
        setModal({
          type: 'delete',
          entity: latest,
          entityType: 'card',
          snapshot: current.current,
        });
    },
    [safe],
  );
  useEffect(() => {
    if (isDesktop()) void refresh().catch((e) => setError(errorMessage(e)));
  }, [refresh]);
  useEffect(() => {
    let polling = false;
    const interval = setInterval(async () => {
      const afterSeq = observedChangeSeq.current;
      if (
        afterSeq === null ||
        polling ||
        busy.current ||
        drawing.current ||
        regionDrag.current ||
        preparingDrag.current
      )
        return;
      polling = true;
      try {
        const changes = await call<{
          data: { actor: string }[];
          change_seq: number;
        }>('get_changes', { afterSeq });
        if (changes.data.length) {
          if (
            !current.current ||
            current.current.change_seq < changes.change_seq
          )
            await refresh();
          if (changes.data.some((c) => c.actor !== 'user')) {
            setExternalReceipt(
              current.current?.data.history.entries.find(
                (entry) => entry.actor !== 'user' && entry.applied,
              )?.id ?? null,
            );
            setNotice(tr('已载入外部修改；未保存的草稿保持在编辑器中。'));
          }
        }
        // A snapshot can already include a newer commit that the change feed
        // has yet to report. Advance only to the last event actually read.
        observedChangeSeq.current = changes.change_seq;
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        polling = false;
      }
    }, 800);
    return () => clearInterval(interval);
  }, [refresh]);
  const board = activeBoard;
  const links = snapshot?.data.links,
    refs = snapshot?.data.references;
  const sources = useMemo(
    () => sourceIndex(refs ?? [], links ?? []),
    [refs, links],
  );
  const workspace = snapshot?.data.workspaces.find(
    (w) => w.id === board?.workspace_id,
  );
  useEffect(() => {
    if (!snapshot || !board) return;
    const boardRegions = snapshot.data.regions.filter(
      (r) => r.board_id === board.id,
    );
    const memberOf = new Map<string, Set<string>>();
    for (const m of snapshot.data.memberships)
      if (m.source !== 'manual_exclude') {
        const ids = memberOf.get(m.card_id) ?? new Set<string>();
        ids.add(m.region_id);
        memberOf.set(m.card_id, ids);
      }
    setNodes((old) => {
      const previousNodes = new Map(old.map((n) => [n.id, n]));
      return [
        ...snapshot.data.cards
          .filter((c) => c.board_id === board.id)
          .map((card) => {
            const previous = previousNodes.get(card.id);
            const regions = memberOf.get(card.id);
            const isMember = !!regions?.has(selectedRegion);
            // A card object retains its identity only on the incremental save path.
            if (
              previous &&
              previous.data.card === card &&
              !previous.data.deleted &&
              previous.data.showCitations === cardCitations &&
              previous.data.isMember === isMember
            )
              return previous;
            const dirty = dirtyRef.current.has(card.id);
            const width =
              (dirty && previous
                ? (previous.width ?? previous.initialWidth)
                : undefined) ?? card.width;
            const height =
              (dirty && previous
                ? (previous.height ?? previous.initialHeight)
                : undefined) ?? card.height;
            return {
              id: card.id,
              type: 'thought',
              position:
                dirty && previous
                  ? previous.position
                  : { x: card.x, y: card.y },
              // The portaled card uses React Flow's dimensions even during
              // remeasurement. Keep its controls in place across a save.
              initialWidth: width,
              initialHeight: height,
              style: { width, height },
              measured:
                previous?.measured?.width === width &&
                previous.measured.height === height
                  ? previous.measured
                  : undefined,
              dragHandle: '.drag-handle',
              selected: previous?.selected,
              data: {
                card,
                deleted: false,
                referenceCount: sources.byCard.get(card.id)?.length ?? 0,
                references: sources.byCard.get(card.id) ?? [],
                showCitations: cardCitations,
                onSaved: refreshCard,
                onDirty: markDirty,
                onAction: (c, a) => void cardAction(c, a),
                isMember,
                regionChoices: boardRegions.map((r) => ({
                  id: r.id,
                  name: r.name,
                  color: r.color,
                  member: !!regions?.has(r.id),
                })),
                onRegion: (cardId, regionId, join) =>
                  void cardRegion(cardId, regionId, join),
                onSelect: (id) =>
                  setNodes((old) =>
                    old.map((n) => ({ ...n, selected: n.id === id })),
                  ),
                onInteraction: (active) => {
                  busy.current += active ? 1 : -1;
                },
              },
            } satisfies ThoughtFlowNode;
          }),
        ...old
          .filter(
            (n) =>
              n.data.card.board_id === board.id &&
              dirtyRef.current.has(n.id) &&
              !snapshot.data.cards.some((c) => c.id === n.id),
          )
          .map((n) => ({ ...n, data: { ...n.data, deleted: true } })),
      ];
    });
  }, [
    snapshot,
    board,
    sources,
    refreshCard,
    markDirty,
    cardAction,
    selectedRegion,
    cardCitations,
  ]);
  const runHistory = useCallback(
    async (redo: boolean) => {
      if (historyBusy.current) return;
      if (document.querySelector('dialog[open]')) {
        setNotice(tr('请先保存或取消当前编辑窗口，再撤销或重做。'));
        return;
      }
      if (
        regionDrag.current ||
        drawing.current ||
        preparingDrag.current ||
        (busy.current && !nudges.current)
      ) {
        setNotice(tr('请先结束拖动，或按 Esc 取消。'));
        return;
      }
      historyBusy.current = true;
      setHistoryPending(true);
      try {
        if (!(await safe())) return;
        const state = current.current?.data.history;
        if (!state || (redo ? !state.redo_count : !state.undo_count)) return;
        await mutate({
          kind: redo ? 'redo' : 'undo',
          expected_history_version: state.version,
        });
        const value = current.current!;
        prefRef.current = value.data.preferences.value;
        setPrefs(prefRef.current);
        if (!value.data.boards.some((b) => b.id === activeId))
          setActiveId(
            value.data.boards.find((b) => b.id === prefRef.current.active_board)
              ?.id ??
              value.data.boards[0]?.id ??
              '',
          );
        setNotice('');
        setHistoryToast({
          text: redo
            ? tr(
                '已重做：{0}',
                coreMessage(systemLabel(state.redo_label ?? '')),
              )
            : tr(
                '已撤销：{0}',
                coreMessage(systemLabel(state.undo_label ?? '')),
              ),
          id: Date.now(),
        });
      } catch {
        /* concrete error is shown by the command bridge */
      } finally {
        historyBusy.current = false;
        setHistoryPending(false);
      }
    },
    [activeId, mutate, safe],
  );
  useEffect(() => {
    if (!historyToast) return;
    const timer = setTimeout(() => setHistoryToast(null), 1200);
    return () => clearTimeout(timer);
  }, [historyToast]);
  useEffect(() => {
    if (!historyOpen) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.history-actions'))
        setHistoryOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key);
    };
  }, [historyOpen]);
  const historyHandler = useRef(runHistory);
  historyHandler.current = runHistory;
  const cancelRegionDrag = useCallback(() => {
    const drag = regionDrag.current;
    if (drag) {
      setNodes((old) =>
        old.map((n) => {
          const c = drag.cards.find((c) => c.id === n.id);
          return c ? { ...n, position: { x: c.x, y: c.y } } : n;
        }),
      );
      ignoreRegionClick.current = true;
    }
    regionDrag.current = null;
    preparingDrag.current = false;
    setMovePreview(null);
  }, []);
  // Delete / Backspace on a selected card (not while typing) asks to delete
  // it through the same confirmation dialog as the card menu.
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const cardActionRef = useRef(cardAction);
  cardActionRef.current = cardAction;
  useEffect(() => {
    let composing = false;
    const beginComposition = () => {
      composing = true;
    };
    const endComposition = () => {
      composing = false;
    };
    const keyboard = (e: KeyboardEvent) => {
      if (e.isComposing || composing || e.keyCode === 229) return;
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'f' &&
        !e.altKey &&
        canvas.current &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        setModal({ type: 'search' });
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !modalRef.current &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const target = e.target as HTMLElement | null;
        const typing =
          !!target &&
          (target.isContentEditable ||
            /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
        const chosen = nodesRef.current.filter((n) => n.selected);
        if (!typing && chosen.length === 1) {
          e.preventDefault();
          void cardActionRef.current(chosen[0].data.card, 'delete');
          return;
        }
      }
      if (e.key === 'Escape' && !modalRef.current) {
        drawing.current = null;
        cancelRegionDrag();
        setPreview(null);
        setMode('select');
        setCreatingRegion(false);
        setCreationTools(false);
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')
      ) {
        if (localInput(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        void historyHandler.current(e.shiftKey || e.key.toLowerCase() === 'y');
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void safe();
      }
    };
    const beforeUnload = (e: BeforeUnloadEvent) => {
      saveReadingPlace();
      if (
        dirtyRef.current.size ||
        busy.current ||
        document.querySelector('dialog[open]') ||
        drawing.current ||
        regionDrag.current
      ) {
        e.preventDefault();
      }
    };
    const menuHistory = (redo: boolean) => {
      if (composing) return;
      if (localInput(document.activeElement)) {
        // The macOS application menu consumes Cmd-Z before WebKit keydown.
        // A failed native undo must never fall through to the board.
        if (document.activeElement?.matches('input,textarea'))
          document.execCommand(redo ? 'redo' : 'undo');
        return;
      }
      void historyHandler.current(redo);
    };
    const historyEvent = (e: Event) =>
      menuHistory(!!(e as CustomEvent<{ redo: boolean }>).detail?.redo);
    const beforeInput = (e: Event) => {
      if (composing || (e as InputEvent).isComposing || localInput(e.target))
        return;
      const type = (e as InputEvent).inputType;
      if (type === 'historyUndo' || type === 'historyRedo') {
        e.preventDefault();
        e.stopPropagation();
        void historyHandler.current(type === 'historyRedo');
      }
    };
    window.addEventListener('compositionstart', beginComposition, true);
    window.addEventListener('compositionend', endComposition, true);
    window.addEventListener('keydown', keyboard, true);
    window.addEventListener('thoughtboard-history', historyEvent);
    window.addEventListener('beforeinput', beforeInput, true);
    window.addEventListener('beforeunload', beforeUnload);
    let stop: (() => void) | undefined;
    let cancelled = false;
    if (isTauri())
      void import('@tauri-apps/api/window')
        .then(async ({ getCurrentWindow }) => {
          const unlisten = await getCurrentWindow().onCloseRequested(
            async (event) => {
              saveReadingPlace();
              if (
                dirtyRef.current.size ||
                busy.current ||
                document.querySelector('dialog[open]') ||
                drawing.current ||
                regionDrag.current
              ) {
                event.preventDefault();
                if (document.querySelector('dialog[open]'))
                  setNotice(tr('请先保存或关闭当前编辑窗口，再退出应用。'));
                else if (drawing.current || regionDrag.current)
                  setNotice(tr('请先结束拖动，或按 Esc 取消。'));
                else if (await safe())
                  setNotice(tr('修改已保存，可以关闭窗口。'));
              }
            },
          );
          const stopHistory = await getCurrentWindow().listen<{
            redo: boolean;
          }>('thoughtboard-history', (e) => menuHistory(e.payload.redo));
          if (cancelled) {
            unlisten();
            stopHistory();
          } else
            stop = () => {
              unlisten();
              stopHistory();
            };
        })
        .catch((e) => setError(errorMessage(e)));
    return () => {
      cancelled = true;
      stop?.();
      window.removeEventListener('compositionstart', beginComposition, true);
      window.removeEventListener('compositionend', endComposition, true);
      window.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('thoughtboard-history', historyEvent);
      window.removeEventListener('beforeinput', beforeInput, true);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [safe, cancelRegionDrag, saveReadingPlace]);
  const regions =
      snapshot?.data.regions.filter((r) => r.board_id === board?.id) ?? [],
    region = regions.find((r) => r.id === selectedRegion);
  async function copyRegionReference() {
    if (!region || copyingReference) return;
    setCopyingReference(true);
    try {
      if (!(await safe())) return;
      const result = await call<{ data: ObjectReference }>(
        'get_object_reference',
        { kind: 'region', id: region.id },
      );
      await navigator.clipboard.writeText(result.data.reference);
      setNotice(
        tr(
          '已复制区域引用：{0}（已保存版本 {1}）。可粘贴给智能体。',
          result.data.path,
          result.data.revision,
        ),
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setCopyingReference(false);
    }
  }
  // Where a region's title sits on screen (live during move/resize/paint).
  function labelBox(r: Region) {
    return regionLabel(
      resizePreview?.id === r.id
        ? resizePreview.path
        : movePreview?.id === r.id
          ? movePreview.path
          : !creatingRegion && r.id === region?.id && preview !== null
            ? preview
            : r.path,
      r.name,
      r.label_font_size,
    );
  }
  function titleHandlers(r: Region) {
    return {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) =>
        void startRegionDrag(e, r),
      onPointerMove: dragRegion,
      onPointerUp: (e: React.PointerEvent) => void finishRegionDrag(e),
      onPointerCancel: cancelRegionDrag,
    };
  }
  // Shared by the region panel and the ··· menu beside a selected region title.
  function copyRegion() {
    void safe().then((ok) => {
      if (ok && region)
        setModal({
          type: 'copy-region',
          region: current.current!.data.regions.find(
            (r) => r.id === region.id,
          )!,
        });
    });
  }
  function deleteRegion() {
    void safe().then(async (ok) => {
      if (ok && region) {
        try {
          const latest = current.current!.data.regions.find(
            (r) => r.id === region.id,
          )!;
          await mutate({
            kind: 'delete_region',
            id: latest.id,
            expected_revision: latest.revision,
          });
          setSelectedRegion('');
          setRegionPanel(false);
        } catch {
          /* visible error */
        }
      }
    });
  }
  function editRegion(tool: ToolMode = 'select') {
    void safe().then((ok) => {
      if (!ok) return;
      setRegionPanel(true);
      setMode(tool);
      setCreatingRegion(false);
      setCreationTools(false);
      setEdgePanel(false);
      setPointer(null);
    });
  }
  async function locateReference(reference: string) {
    if (!(await safe()))
      throw new Error(tr('还有未保存的修改，请先处理编辑器中的提示。'));
    const result = await call<{ data: ResolvedReference }>(
      'resolve_object_reference',
      { reference },
    );
    const target = result.data;
    await refresh();
    const latest = current.current!.data;
    if (
      !latest.boards.some(
        (item) =>
          item.id === target.board_id &&
          item.workspace_id === target.workspace_id,
      )
    )
      throw new Error(tr('引用中的画板已不存在。'));
    const card =
      target.kind === 'card'
        ? latest.cards.find(
            (item) =>
              item.id === target.id && item.board_id === target.board_id,
          )
        : undefined;
    const selected =
      target.kind === 'region'
        ? latest.regions.find(
            (item) =>
              item.id === target.id && item.board_id === target.board_id,
          )
        : undefined;
    const edge =
      target.kind === 'edge'
        ? latest.edges.find(
            (item) =>
              item.id === target.id && item.board_id === target.board_id,
          )
        : undefined;
    if (!card && !selected && !edge)
      throw new Error(tr('该对象已被删除或移动，请重新获取引用。'));
    if (!(await navigate(target.board_id)))
      throw new Error(tr('当前修改尚未保存，定位已暂停。'));
    setModal(null);
    setHistoryOpen(false);
    if (card) {
      await flow.setCenter(card.x + card.width / 2, card.y + card.height / 2, {
        zoom: 1,
      });
      setNodes((previous) =>
        previous.map((node) => ({ ...node, selected: node.id === card.id })),
      );
    } else if (selected) {
      setSelectedRegion(selected.id);
      setRegionPanel(true);
      if (selected.path)
        await flow.fitBounds(bounds(selected.path), { padding: 0.2 });
    } else if (edge) {
      const source = latest.cards.find((item) => item.id === edge.source_id),
        destination = latest.cards.find((item) => item.id === edge.target_id);
      if (source && destination)
        await flow.setCenter(
          (source.x +
            source.width / 2 +
            destination.x +
            destination.width / 2) /
            2,
          (source.y +
            source.height / 2 +
            destination.y +
            destination.height / 2) /
            2,
          { zoom: 1 },
        );
      setModal({ type: 'edge', edge });
    }
    setNotice(
      target.stale
        ? tr(
            '已定位“{0}”。引用为版本 {1}，当前为版本 {2}；显示最新内容。',
            target.title,
            target.referenced_revision,
            target.revision,
          )
        : tr('已定位“{0}”。', target.title),
    );
  }
  async function locateReceiptObject(kind: ObjectKind, id: string) {
    if (!(await safe()))
      throw new Error(tr('还有未保存的修改，请先处理编辑器中的提示。'));
    const result = await call<{ data: ObjectReference }>(
      'get_object_reference',
      { kind, id },
    );
    await locateReference(result.data.reference);
  }
  // Live card rectangles (including an in-progress drag or resize) so relation
  // lines attach to the sides that face each other.
  const rectOf = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return undefined;
    return {
      x: node.position.x,
      y: node.position.y,
      width: Number(node.width ?? node.style?.width ?? node.data.card.width),
      height: Number(
        node.height ?? node.style?.height ?? node.data.card.height,
      ),
    };
  };
  const edges: ThoughtEdge[] =
    snapshot?.data.edges
      .filter((e) => e.board_id === board?.id)
      .map((e) => ({
        id: e.id,
        source: e.source_id,
        target: e.target_id,
        ...(() => {
          const sides = displaySides(
            rectOf(e.source_id),
            rectOf(e.target_id),
            e.source_side,
            e.target_side,
          );
          return {
            sourceHandle: sides.sourceSide,
            targetHandle: sides.targetSide,
          };
        })(),
        markerStart: e.source_arrow
          ? {
              type: MarkerType.ArrowClosed,
              orient: 'auto-start-reverse',
              width: 14,
              height: 14,
              color: '#899892',
            }
          : undefined,
        type: 'thought',
        markerEnd: e.directed
          ? {
              type: MarkerType.ArrowClosed,
              width: 14,
              height: 14,
              color: '#899892',
            }
          : undefined,
        data: {
          bullets: e.bullets,
          detail: e.detail,
          label_visible: e.label_visible,
          onEdit: () =>
            void safe().then((ok) => {
              if (ok)
                setModal({
                  type: 'edge',
                  edge:
                    current.current?.data.edges.find((v) => v.id === e.id) ?? e,
                });
            }),
        },
      })) ?? [];
  function world(e: { clientX: number; clientY: number }) {
    const r = canvas.current!.getBoundingClientRect();
    return screenToWorld(
      { x: e.clientX, y: e.clientY },
      { x: r.left, y: r.top },
      flow.getViewport(),
    );
  }
  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (
      (!region && !creatingRegion) ||
      mode === 'select' ||
      busy.current ||
      dirtyRef.current.size
    )
      return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const point = world(e);
    drawing.current = {
      start: point,
      last: point,
      raw: point,
      initial: creatingRegion ? '' : region!.path,
      path: creatingRegion ? '' : region!.path,
      region: creatingRegion ? null : region!,
    };
    setPointer(point);
    if (mode !== 'ellipse' && mode !== 'rectangle') {
      drawing.current.path = paint(
        drawing.current.initial,
        mode,
        point,
        point,
        prefs.brush_radius,
      );
      setPreview(drawing.current.path);
    }
  }
  function move(e: React.PointerEvent) {
    const point = world(e);
    setPointer(point);
    const stroke = drawing.current;
    if (!stroke || mode === 'select') return;
    if (mode === 'rectangle' || mode === 'ellipse') {
      stroke.path = paint(
        stroke.initial,
        mode,
        stroke.start,
        point,
        prefs.brush_radius,
      );
      stroke.last = point;
    } else {
      // Steady the brush: follow the pointer part-way each sample, which
      // irons out hand tremor so region edges stay smooth.
      const next = {
        x: stroke.last.x + (point.x - stroke.last.x) * BRUSH_FOLLOW,
        y: stroke.last.y + (point.y - stroke.last.y) * BRUSH_FOLLOW,
      };
      stroke.path = paint(
        stroke.path,
        mode,
        stroke.last,
        next,
        prefs.brush_radius,
      );
      stroke.last = next;
      stroke.raw = point;
    }
    setPreview(stroke.path);
  }
  async function up() {
    const stroke = drawing.current;
    drawing.current = null;
    if (!stroke) return;
    if (
      (mode === 'round' || mode === 'square' || mode === 'erase') &&
      (stroke.raw.x !== stroke.last.x || stroke.raw.y !== stroke.last.y)
    )
      stroke.path = paint(
        stroke.path,
        mode,
        stroke.last,
        stroke.raw,
        prefs.brush_radius,
      );
    if (!stroke.region) {
      if (
        (mode === 'rectangle' || mode === 'ellipse') &&
        Math.hypot(
          stroke.last.x - stroke.start.x,
          stroke.last.y - stroke.start.y,
        ) *
          flow.getZoom() <
          3
      ) {
        setPreview(null);
        return;
      }
      try {
        const result = await mutate<{ id: string }>({
          kind: 'create_region',
          board_id: board!.id,
          name: tr('区域 {0}', regions.length + 1),
          path: stroke.path,
        });
        setSelectedRegion(result.data.id);
        setRegionPanel(true);
        setCreationTools(false);
        setCreatingRegion(false);
        setMode('select');
      } catch {
        /* storage error remains visible */
      } finally {
        setPreview(null);
      }
      return;
    }
    busy.current++;
    setPendingCount(busy.current);
    try {
      await call('update_region', {
        command: {
          region_id: stroke.region.id,
          expected_revision: stroke.region.revision,
          command_id: crypto.randomUUID(),
          path: stroke.path,
        },
      });
      await refresh();
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPreview(null);
      busy.current--;
      setPendingCount(busy.current);
    }
  }
  function revealCard(c: Card) {
    const box = canvas.current;
    const zoom = box
      ? Math.max(
          0.25,
          Math.min(
            1,
            box.clientWidth / (c.width + 48),
            box.clientHeight / (c.height + 84),
          ),
        )
      : 1;
    void flow.setCenter(c.x + c.width / 2, c.y + c.height / 2, { zoom });
    setNodes((old) => old.map((n) => ({ ...n, selected: n.id === c.id })));
    requestAnimationFrame(() => {
      const target = canvas.current?.querySelector<HTMLElement>(
        `[data-card-id="${CSS.escape(c.id)}"]`,
      );
      target?.animate(
        [
          { outline: '4px solid #247562' },
          { outline: '4px solid transparent' },
        ],
        { duration: 1450 },
      );
      saveReadingPlace();
    });
  }
  const [focusCard, setFocusCard] = useState('');
  useEffect(() => {
    if (!focusCard || !overlay || !nodes.some((n) => n.id === focusCard))
      return;
    const editor = overlay.querySelector<HTMLElement>(
      `[data-card-id="${CSS.escape(focusCard)}"] .editor-content`,
    );
    if (!editor) return;
    setFocusCard('');
    if (document.querySelector('dialog[open]')) return;
    setNodes((old) => old.map((n) => ({ ...n, selected: n.id === focusCard })));
    editor.focus({ preventScroll: true });
  }, [focusCard, nodes, overlay]);
  async function createCard(point?: Point, reference?: Reference) {
    if (!board || !(await safe()) || !canvas.current) return;
    const viewport = flow.getViewport();
    const { clientWidth: w, clientHeight: h } = canvas.current;
    const left = -viewport.x / viewport.zoom,
      top = -viewport.y / viewport.zoom;
    const width = w / viewport.zoom,
      height = h / viewport.zoom;
    try {
      const { data: c } = await mutate<Card>({
        kind: 'create_rich_card',
        board_id: board.id,
        title: tr('新的想法'),
        ...(point ?? { placement_view: [left, top, width, height] }),
        reference_ids: reference ? [reference.id] : [],
      });
      setSelectedRegion('');
      setMode('select');
      setEdgePanel(false);
      setCreatingRegion(false);
      setCreationTools(false);
      if (
        c.x < left ||
        c.y < top ||
        c.x + c.width > left + width ||
        c.y + c.height > top + height
      ) {
        const zoom = Math.max(
          0.25,
          Math.min(viewport.zoom, w / (c.width + 48), h / (c.height + 84)),
        );
        void flow.setCenter(c.x + c.width / 2, c.y + c.height / 2, { zoom });
      }
      setFocusCard(c.id);
    } catch {
      /* visible mutation error */
    }
  }
  // From a card's ··· menu: join or leave a region without opening its panel.
  async function cardRegion(cardId: string, regionId: string, join: boolean) {
    if (!(await safe())) return;
    const latest = current.current?.data.regions.find((r) => r.id === regionId);
    if (!latest) return;
    try {
      await mutate({
        kind: 'set_region_members',
        id: latest.id,
        expected_revision: latest.revision,
        include_ids: join ? [cardId] : [],
        exclude_ids: join ? [] : [cardId],
      });
    } catch {
      /* visible mutation error */
    }
  }
  function createWorkspace() {
    setModal({
      type: 'name',
      title: tr('新建项目'),
      initial: '',
      submit: async (name) => {
        const result = await mutate<{ board_id: string }>({
          kind: 'create_workspace',
          name,
          first_board_name: tr('我的画板'),
        });
        await navigate(result.data.board_id);
      },
    });
  }
  async function createRegion() {
    if (!board || !(await safe())) return;
    setRegionPanel(false);
    setEdgePanel(false);
    setCreationTools(true);
    setCreatingRegion(true);
    setMode('select');
    setPreview(null);
  }
  async function startRegionDrag(
    e: React.PointerEvent<HTMLElement>,
    r: Region,
  ) {
    if (e.button !== 0 || mode !== 'select' || busy.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const target = e.currentTarget,
      id = e.pointerId,
      start = world(e);
    target.focus();
    preparingDrag.current = true;
    if (!(await safe()) || !target.hasPointerCapture(id)) {
      preparingDrag.current = false;
      return;
    }
    const data = current.current!.data,
      latest = data.regions.find((v) => v.id === r.id);
    if (!latest) {
      preparingDrag.current = false;
      return;
    }
    const members = new Set(
      data.memberships
        .filter((m) => m.region_id === r.id && m.source !== 'manual_exclude')
        .map((m) => m.card_id),
    );
    regionDrag.current = {
      start,
      region: latest,
      cards: data.cards.filter((c) => members.has(c.id)),
      dx: 0,
      dy: 0,
      moved: false,
    };
    preparingDrag.current = false;
    ignoreRegionClick.current = false;
    setSelectedRegion(r.id);
    setMovePreview({ id: r.id, path: latest.path });
  }
  function dragRegion(e: React.PointerEvent) {
    const d = regionDrag.current;
    if (!d) return;
    const p = world(e);
    d.dx = p.x - d.start.x;
    d.dy = p.y - d.start.y;
    if (Math.hypot(d.dx, d.dy) * flow.getZoom() > 3) d.moved = true;
    if (!d.moved) return;
    ignoreRegionClick.current = true;
    setMovePreview({
      id: d.region.id,
      path: translate(d.region.path, d.dx, d.dy),
    });
    setNodes((old) =>
      old.map((n) => {
        const c = d.cards.find((c) => c.id === n.id);
        return c ? { ...n, position: { x: c.x + d.dx, y: c.y + d.dy } } : n;
      }),
    );
  }
  async function finishRegionDrag(e: React.PointerEvent) {
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    preparingDrag.current = false;
    const d = regionDrag.current;
    if (!d) return;
    if (!d.moved) {
      regionDrag.current = null;
      setMovePreview(null);
      return;
    }
    try {
      await mutate({
        kind: 'move_region',
        id: d.region.id,
        expected_revision: d.region.revision,
        dx: d.dx,
        dy: d.dy,
        members: d.cards.map((c) => ({ id: c.id, revision: c.revision })),
      });
    } catch {
      await refresh();
    } finally {
      regionDrag.current = null;
      setMovePreview(null);
    }
  }
  // The next key can arrive between a commit and its snapshot refresh.
  // Queue only steps for that region; each still owns one undo entry.
  function nudgeRegion(id: string, step: Point) {
    if (nudges.current) {
      if (nudges.current.id === id) nudges.current.steps.push(step);
      return;
    }
    if (busy.current) return;
    const steps = [step];
    nudges.current = { id, steps, done: applyNudges(id, steps) };
  }
  async function applyNudges(id: string, steps: Point[]) {
    try {
      if (!(await flushEdits())) return false;
      while (steps.length) {
        const { x: dx, y: dy } = steps.shift()!;
        const data = current.current!.data;
        const latest = data.regions.find((v) => v.id === id);
        if (!latest) {
          setError(tr('区域已被删除，剩余的微调已停止。'));
          return false;
        }
        const members = new Set(
          data.memberships
            .filter((m) => m.region_id === id && m.source !== 'manual_exclude')
            .map((m) => m.card_id),
        );
        await mutate({
          kind: 'move_region',
          id,
          expected_revision: latest.revision,
          dx,
          dy,
          members: data.cards
            .filter((c) => members.has(c.id))
            .map((c) => ({ id: c.id, revision: c.revision })),
        });
      }
      return true;
    } catch (failure) {
      const code = (failure as { error?: { code?: string } })?.error?.code;
      setError(
        code === 'CONFLICT'
          ? tr(
              '区域或成员已被其他进程修改，剩余的微调已停止。请核对最新位置后再操作。',
            )
          : errorMessage(failure),
      );
      return false;
    } finally {
      nudges.current = null;
    }
  }
  const historyButtons = (
    <div className="history-actions">
      <button
        aria-label={tr('撤销')}
        title={tr(
          '撤销：{0}',
          coreMessage(
            systemLabel(snapshot?.data.history.undo_label ?? '暂无操作'),
          ),
        )}
        disabled={
          historyPending ||
          !!modal ||
          (!dirty.size && !snapshot?.data.history.undo_count)
        }
        onClick={() => void runHistory(false)}
      >
        <Icon name="undo" />
      </button>
      <button
        aria-label={tr('重做')}
        title={tr(
          '重做：{0}',
          coreMessage(
            systemLabel(snapshot?.data.history.redo_label ?? '暂无操作'),
          ),
        )}
        disabled={
          historyPending || !!modal || !snapshot?.data.history.redo_count
        }
        onClick={() => void runHistory(true)}
      >
        <Icon name="redo" />
      </button>
      {historyOpen && (
        <section className="history-list" aria-label={tr('操作历史列表')}>
          <header>
            <strong>{tr('操作历史')}</strong>
            <button
              aria-label={tr('关闭操作历史')}
              onClick={() => setHistoryOpen(false)}
            >
              <Icon name="close" />
            </button>
          </header>
          <p>
            {tr(
              '已应用 {0} 步 · 可重做 {1} 步',
              snapshot?.data.history.undo_count ?? 0,
              snapshot?.data.history.redo_count ?? 0,
            )}
          </p>
          <ol>
            {snapshot?.data.history.entries.map((entry) => (
              <li key={entry.id} className={entry.applied ? '' : 'undone'}>
                <span>
                  {entry.applied ? '✓' : '↷'}{' '}
                  {coreMessage(systemLabel(entry.label))}
                  {entry.workspace_ids?.map((id) => {
                    const w = snapshot.data.workspaces.find((w) => w.id === id);
                    return w ? (
                      <small key={id}>
                        {' '}
                        · {workspaceLabel(snapshot.data.workspaces, w)}
                      </small>
                    ) : null;
                  })}
                </span>
                <small>
                  {actorName(entry.actor)} ·{' '}
                  {entry.applied ? tr('已应用') : tr('已撤销')} ·{' '}
                  {new Date(
                    entry.created_at.replace(' ', 'T') + 'Z',
                  ).toLocaleTimeString(locale(), {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </small>
                <button
                  onClick={() => {
                    setHistoryOpen(false);
                    setModal({ type: 'receipt', historyId: entry.id });
                  }}
                >
                  {tr('查看改动')}
                </button>
              </li>
            ))}
          </ol>
          {!snapshot?.data.history.entries.length && (
            <p>{tr('还没有可撤销的操作')}</p>
          )}
        </section>
      )}
    </div>
  );
  const closeModal = () => setModal(null);
  async function openPractice(fresh = false) {
    if (openingPractice.current || !current.current) return;
    openingPractice.current = true;
    try {
      if (!(await safe())) return;
      saveReadingPlace();
      closeModal();
      setNotice('');
      setPracticeSidebar(true);
      if (!fresh && practice.resume) {
        await navigate(practice.resume.board);
        return;
      }
      const language = locale();
      const title = tr('新手练习');
      const used = new Set(current.current.data.workspaces.map((w) => w.name));
      let name = title;
      for (let n = 2; used.has(name); n++) name = `${title} ${n}`;
      const result = await call<MutationResult<{ board_id: string }>>(
        'create_practice',
        {
          english: language === 'en',
          commandId: crypto.randomUUID(),
          name,
        },
      );
      const id = result.data.board_id;
      await refresh();
      practice.register(current.current.data, id, language);
      await navigate(id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      openingPractice.current = false;
    }
  }
  const openPack = (mode: PackMode) =>
    void safe().then((ok) => {
      if (ok) {
        saveReadingPlace();
        setModal({ type: 'pack', mode });
      }
    });
  const showAppearance = () => setModal({ type: 'appearance' });
  const showHelp = () => setModal({ type: 'help' });
  const openArchives = () => openStorageFolder('archives', setError);
  const canExport = !!(
    snapshot?.data.workspaces.length || snapshot?.data.references.length
  );
  const renderedModal =
    modal?.type === 'reference' && snapshot ? (
      <ReferenceDialog
        data={snapshot.data}
        reference={modal.reference}
        mutate={mutate}
        onClose={closeModal}
        includeBoardId={modal.includeBoardId}
      />
    ) : modal?.type === 'copy-region' && snapshot ? (
      <CopyRegionDialog
        region={modal.region}
        data={snapshot.data}
        mutate={mutate}
        onClose={closeModal}
        visiblePoint={screenToWorld(
          { x: 80, y: 100 },
          { x: 0, y: 0 },
          flow.getViewport(),
        )}
        onCopied={async (target, id, b) => {
          if (target !== board?.id) await navigate(target);
          setSelectedRegion(id);
          setRegionPanel(true);
          setMode('select');
          await flow.fitBounds(b, { padding: 0.15, duration: 250 });
          setNotice(tr('已复制区域和其中的卡片，副本可以独立编辑。'));
        }}
      />
    ) : modal?.type === 'edge' && board && snapshot ? (
      <EdgeDialog
        edge={modal.edge}
        sourceId={modal.sourceId}
        targetId={modal.targetId}
        sourceSide={modal.sourceSide}
        targetSide={modal.targetSide}
        boardId={board.id}
        cards={snapshot.data.cards.filter((c) => c.board_id === board.id)}
        mutate={mutate}
        onClose={closeModal}
      />
    ) : modal?.type === 'links' && snapshot ? (
      <LinkDialog
        card={modal.card}
        data={snapshot.data}
        mutate={mutate}
        onClose={closeModal}
      />
    ) : modal?.type === 'delete' ? (
      <DeleteDialog
        entity={modal.entity}
        type={modal.entityType}
        snapshot={modal.snapshot}
        mutate={mutate}
        onClose={closeModal}
      />
    ) : modal?.type === 'name' ? (
      <NameDialog
        title={modal.title}
        initial={modal.initial}
        onSubmit={modal.submit}
        onClose={closeModal}
      />
    ) : modal?.type === 'appearance' ? (
      <AppearanceDialog onClose={closeModal} />
    ) : modal?.type === 'help' ? (
      <HelpDialog
        onClose={closeModal}
        onPractice={openPractice}
        canResume={!!practice.resume}
        onPack={openPack}
        canExport={canExport}
      />
    ) : modal?.type === 'pack' && snapshot ? (
      <PackDialog
        mode={modal.mode}
        data={snapshot.data}
        workspaceId={workspace?.id}
        activeBoard={board?.id}
        onClose={closeModal}
        onRestored={async (id, cardId) => {
          await refresh();
          const data = current.current?.data;
          const anchor = data?.cards.find(
            (c) => c.id === cardId && c.board_id === id,
          );
          if (data && anchor) seedReadingPlace(data, anchor);
          if (id && !(await navigate(id))) return;
          if (anchor) revealCard(anchor);
          if (id && modal.mode === 'demo') {
            // Measure the destination canvas after mounting it from Home.
            requestAnimationFrame(() => {
              if (canvas.current)
                void flow.fitView({ padding: 0.18, maxZoom: 1 });
            });
          }
          closeModal();
          setNotice(
            modal.mode === 'demo'
              ? tr(
                  '示例已导入。点「设计对照」看推理，在当前项目中搜「图 3b」找反证。',
                )
              : id
                ? tr('项目文件已恢复到本机。')
                : tr('文献已恢复。进入任一项目的「全部文献」即可查看。'),
          );
        }}
      />
    ) : modal?.type === 'agent' ? (
      <AgentDialog onClose={closeModal} onSaved={refresh} />
    ) : modal?.type === 'locate-reference' ? (
      <LocateReferenceDialog onClose={closeModal} onLocate={locateReference} />
    ) : modal?.type === 'receipt' ? (
      <HistoryReceiptDialog
        historyId={modal.historyId}
        onClose={closeModal}
        onLocate={locateReceiptObject}
      />
    ) : null;
  if (!isDesktop())
    return (
      <div className="welcome">
        <h1>{tr('文献思想工作板')}</h1>
        {historyButtons}
        <p>{tr('请从桌面应用打开本地资料库。')}</p>
        <p>{tr('开发启动：pnpm desktop')}</p>
      </div>
    );
  if (!snapshot)
    return (
      <div className="welcome">
        <p>{error || tr('正在打开资料库…')}</p>
        {error && (
          <button
            onClick={() =>
              void refresh().catch((e) => setError(errorMessage(e)))
            }
          >
            {tr('重新打开')}
          </button>
        )}
      </div>
    );
  if (!board || !workspace)
    return (
      <>
        <Welcome
          history={historyButtons}
          onPractice={openPractice}
          onCreate={createWorkspace}
          onPack={openPack}
          onHelp={showHelp}
          onAppearance={showAppearance}
          canExport={canExport}
        >
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
        </Welcome>
        {renderedModal}
      </>
    );
  const data = snapshot.data;
  if (home)
    return (
      <>
        <WorkspaceHome
          data={data}
          onPractice={() => void openPractice()}
          canResume={!!practice.resume}
          onOpen={(id) => {
            if (id) void navigate(id);
          }}
          onCreate={createWorkspace}
          onAgent={() => setModal({ type: 'agent' })}
          onOpenPack={() => openPack('open')}
          onExport={() => openPack('export')}
          onArchives={openArchives}
          onAppearance={showAppearance}
          onHelp={showHelp}
          onBack={() => setHome(false)}
        />
        {renderedModal}
        {error && <p role="alert">{error}</p>}
      </>
    );
  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          className="home-button"
          title={tr('我的项目')}
          aria-label={tr('项目首页')}
          onClick={() =>
            void safe().then((ok) => {
              if (ok) {
                saveReadingPlace();
                setHome(true);
              }
            })
          }
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="m3 10 9-7 9 7M5 8.5V21h5v-7h4v7h5V8.5" />
          </svg>
        </button>
        {!sidebarOpen && (
          <button
            className="topbar-quiet"
            aria-label={tr('展开文献库')}
            onClick={() => showSidebar(true)}
          >
            {tr('文献库 ')}
            <Icon name="chevronRight" size={12} />
          </button>
        )}
        <nav className="crumbs" aria-label={tr('项目与画板')}>
          <select
            aria-label={tr('工作空间')}
            title={tr('切换项目')}
            value={workspace.id}
            disabled={pendingCount > 0}
            onChange={(e) => {
              const b = recentBoard(data, e.target.value);
              if (b) void navigate(b.id);
            }}
          >
            {data.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {workspaceLabel(data.workspaces, w)}
              </option>
            ))}
          </select>
          <span className="crumb-sep" aria-hidden="true">
            <Icon name="chevronRight" size={12} />
          </span>
          <select
            className="crumb-board"
            aria-label={tr('画板')}
            title={tr('切换画板')}
            value={board.id}
            disabled={pendingCount > 0}
            onChange={(e) => void navigate(e.target.value)}
          >
            {data.boards
              .filter((b) => b.workspace_id === workspace.id)
              .map((b) => (
                <option value={b.id} key={b.id}>
                  {b.name}
                </option>
              ))}
          </select>
          <button
            className="topbar-quiet"
            aria-label={tr('新建画板')}
            title={tr('新建画板')}
            onClick={() =>
              void safe().then((ok) => {
                if (ok)
                  setModal({
                    type: 'name',
                    title: tr('新建画板'),
                    initial: '',
                    submit: async (name) => {
                      const result = await mutate<{ id: string }>({
                        kind: 'create_board',
                        workspace_id: workspace.id,
                        name,
                      });
                      await navigate(result.data.id);
                    },
                  });
              })
            }
          >
            <Icon name="plus" size={15} />
          </button>
        </nav>
        <div className="board-tools">
          <button
            aria-pressed={mode === 'select' && !creationTools && !edgePanel}
            onClick={() =>
              // 选择 is the way back out of the region / edge tools, so
              // only one tool reads as active at a time.
              void safe().then((ok) => {
                if (ok) {
                  setCreationTools(false);
                  setCreatingRegion(false);
                  setEdgePanel(false);
                  setMode('select');
                }
              })
            }
          >
            {tr('选择')}
          </button>
          <button onClick={() => void createCard()}>{tr('＋ 思想卡')}</button>
          <button
            aria-pressed={creationTools}
            onClick={() => void createRegion()}
          >
            {tr('区域')}
          </button>
          <button
            aria-pressed={edgePanel}
            onClick={() =>
              void safe().then((ok) => {
                if (ok) {
                  setEdgePanel(!edgePanel);
                  setRegionPanel(false);
                  setCreationTools(false);
                  setCreatingRegion(false);
                  setMode('select');
                }
              })
            }
          >
            {tr('连线')}
          </button>
        </div>
        <div className="save-actions">
          <span
            role="status"
            className={`save-status ${error ? 'failure' : ''}`}
          >
            {error
              ? tr('保存或同步异常')
              : dirty.size || pendingCount
                ? tr('保存中…')
                : tr('已保存')}
          </span>
          <button onClick={() => void safe()} title={tr('保存（Ctrl+S）')}>
            {tr('保存')}
          </button>
          <button
            className="topbar-quiet icon-button"
            aria-label={tr('查找')}
            title={tr('查找思想卡 (⌘ / Ctrl + F)')}
            onClick={() => setModal({ type: 'search' })}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4.5 4.5" />
            </svg>
          </button>
          {historyButtons}
          <MoreMenu
            label={tr('更多操作')}
            items={[
              { label: tr('导出项目文件'), onSelect: () => openPack('export') },
              { label: tr('打开项目文件'), onSelect: () => openPack('open') },
              { label: tr('打开存档文件夹'), onSelect: openArchives },
              { label: tr('显示设置'), onSelect: showAppearance },
              { label: alternateLanguage(), onSelect: switchLanguage },
              { label: tr('使用帮助'), onSelect: showHelp },
              'separator',
              { label: tr('操作历史'), onSelect: () => setHistoryOpen(true) },
              {
                label: tr('按引用定位'),
                onSelect: () => setModal({ type: 'locate-reference' }),
              },
              {
                label: tr('连接智能体'),
                onSelect: () =>
                  void safe().then((ok) => {
                    if (ok) setModal({ type: 'agent' });
                  }),
              },
              'separator',
              {
                label: cardCitations
                  ? tr('卡片上不显示文献简称')
                  : tr('卡片上显示文献简称'),
                onSelect: () => setCardCitations(!cardCitations),
              },
              'separator',
              {
                label: tr('重命名画板'),
                onSelect: () =>
                  setModal({
                    type: 'name',
                    title: tr('重命名画板'),
                    initial: board.name,
                    submit: async (name) => {
                      await mutate({
                        kind: 'rename_board',
                        id: board.id,
                        expected_revision: board.revision,
                        name,
                      });
                    },
                  }),
              },
              {
                label: tr('重命名项目'),
                onSelect: () =>
                  setModal({
                    type: 'name',
                    title: tr('重命名项目'),
                    initial: workspace.name,
                    submit: async (name) => {
                      await mutate({
                        kind: 'rename_workspace',
                        id: workspace.id,
                        expected_revision: workspace.revision,
                        name,
                      });
                    },
                  }),
              },
              {
                label: tr('新建项目'),
                onSelect: () =>
                  void safe().then((ok) => {
                    if (ok) createWorkspace();
                  }),
              },
            ]}
          />
        </div>
      </header>
      <div className="workspace-body">
        {sidebarOpen && (
          <>
            <aside className="library" style={{ width: prefs.sidebar_width }}>
              {practice.active && (
                <PracticeGuide
                  key={'guide-' + board.id}
                  practice={practice.active}
                  cards={data.cards}
                  onFocus={revealCard}
                  onFit={fitPractice}
                />
              )}
              <Library
                key={practice.active ? 'practice-library' : 'library'}
                data={data}
                board={board}
                mutate={mutate}
                onCapture={(ref) => void createCard(undefined, ref)}
                onFind={(reference) => setModal({ type: 'search', reference })}
                onAdd={(includeBoard) =>
                  setModal({
                    type: 'reference',
                    includeBoardId: includeBoard ? board.id : undefined,
                  })
                }
                columns={prefs.library_columns}
                onColumns={(columns) => {
                  const two = 380;
                  let width = prefs.sidebar_width;
                  if (columns === 'two') {
                    widthBeforeTwo.current = width < two ? width : null;
                    width = Math.max(two, width);
                  } else if (width === two) {
                    // Only undo our own widening; a width the user dragged to
                    // since then is kept.
                    width = widthBeforeTwo.current ?? defaults.sidebar_width;
                    widthBeforeTwo.current = null;
                  }
                  preferences({
                    library_columns: columns,
                    sidebar_width: width,
                  });
                }}
                onEdit={(reference) =>
                  setModal({ type: 'reference', reference })
                }
                onDelete={(r) =>
                  void safe().then((ok) => {
                    if (ok && current.current)
                      setModal({
                        type: 'delete',
                        entity:
                          current.current.data.references.find(
                            (v) => v.id === r.id,
                          ) ?? r,
                        entityType: 'reference',
                        snapshot: current.current,
                      });
                  })
                }
                onCollapse={() => showSidebar(false)}
              />
            </aside>
            <div
              className="library-divider"
              role="separator"
              aria-label={tr('调整文献库宽度')}
              aria-orientation="vertical"
              aria-valuenow={Math.round(prefs.sidebar_width)}
              aria-valuemin={240}
              aria-valuemax={Math.min(1600, window.innerWidth - 420)}
              tabIndex={0}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  const width = Math.min(
                    Math.max(240, e.clientX),
                    window.innerWidth - 420,
                    1600,
                  );
                  prefRef.current = {
                    ...prefRef.current,
                    sidebar_width: width,
                  };
                  setPrefs(prefRef.current);
                }
              }}
              onPointerUp={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                  preferences({ sidebar_width: prefRef.current.sidebar_width });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  preferences({
                    sidebar_width: Math.max(
                      240,
                      Math.min(
                        window.innerWidth - 420,
                        prefs.sidebar_width +
                          (e.key === 'ArrowRight' ? 16 : -16),
                      ),
                    ),
                  });
                }
              }}
            />
          </>
        )}
        <main className="board-main">
          {creationTools && (
            <div
              className="region-create-toolbar"
              role="toolbar"
              aria-label={tr('新建区域工具')}
            >
              {(['rectangle', 'ellipse', 'round', 'square'] as ToolMode[]).map(
                (tool, i) => (
                  <button
                    key={tool}
                    aria-pressed={mode === tool}
                    onClick={() => {
                      setMode(tool);
                      setCreatingRegion(true);
                      setPointer(null);
                    }}
                  >
                    {[tr('矩形'), tr('椭圆'), tr('圆刷'), tr('方刷')][i]}
                  </button>
                ),
              )}
              {['round', 'square'].includes(mode) && (
                <label className="creation-brush">
                  {tr('笔刷直径 ')}
                  {Math.round(prefs.brush_radius * 2)}
                  <input
                    aria-label={tr('新建区域笔刷大小')}
                    type="range"
                    min="4"
                    max="200"
                    value={prefs.brush_radius}
                    onChange={(e) =>
                      preferences({ brush_radius: Number(e.target.value) })
                    }
                  />
                </label>
              )}
              <span>{tr('选择形状，直接在画板上绘制')}</span>
              <button
                onClick={() => {
                  setCreationTools(false);
                  setCreatingRegion(false);
                  setMode('select');
                  setSelectedRegion(region?.id ?? regions[0]?.id ?? '');
                  setRegionPanel(true);
                }}
              >
                {tr('管理已有区域 · ')}
                {regions.length}
              </button>
              <button
                aria-label={tr('取消新建区域')}
                onClick={() => {
                  setCreationTools(false);
                  setCreatingRegion(false);
                  setMode('select');
                }}
              >
                <Icon name="close" />
              </button>
            </div>
          )}
          <div
            className={`canvas ${edgePanel ? 'is-connecting' : ''} ${practice.active ? 'practice-board' : ''}`}
            ref={canvas}
          >
            <svg className="region-layer" aria-label={tr('语义区域图层')}>
              <g ref={regionGroup}>
                {/* Opaque light trays carry the shadow and are all drawn
                    first, so overlapping regions keep their colours. */}
                {regions
                  .filter((r) => r.fill_visible)
                  .map((r) => {
                    const d =
                      resizePreview?.id === r.id
                        ? resizePreview.path
                        : movePreview?.id === r.id
                          ? movePreview.path
                          : !creatingRegion &&
                              r.id === region?.id &&
                              preview !== null
                            ? preview
                            : r.path;
                    return (
                      <RegionTray key={r.id} path={r.path} displayedPath={d} />
                    );
                  })}
                {regions.map((r) => {
                  const d =
                    resizePreview?.id === r.id
                      ? resizePreview.path
                      : movePreview?.id === r.id
                        ? movePreview.path
                        : !creatingRegion &&
                            r.id === region?.id &&
                            preview !== null
                          ? preview
                          : r.path;
                  return (
                    <path
                      key={r.id}
                      data-testid="region-path"
                      data-region-id={r.id}
                      d={d}
                      fill={r.fill_visible ? r.color : 'none'}
                      fillOpacity={r.fill_opacity}
                      stroke={r.border_visible ? r.color : 'none'}
                      strokeOpacity={r.id === selectedRegion ? 0.8 : 0.38}
                      strokeWidth={r.id === selectedRegion ? 1.5 : 1}
                      vectorEffect="non-scaling-stroke"
                      fillRule="evenodd"
                    />
                  );
                })}
                {creatingRegion && preview && (
                  <path
                    data-testid="new-region-preview"
                    d={preview}
                    fill="#357b6c"
                    fillOpacity={0.08}
                    stroke="#357b6c"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                    fillRule="evenodd"
                  />
                )}
              </g>
            </svg>
            <CanvasOverlay.Provider value={overlay}>
              <ReactFlow<ThoughtFlowNode, ThoughtEdge>
                onInit={restoreReadingPlace}
                nodes={nodes}
                edges={edges}
                connectionMode={ConnectionMode.Loose}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={handleNodeChanges}
                onNodeDragStart={() => {
                  busy.current++;
                }}
                onNodeDragStop={(_e, node) => {
                  busy.current--;
                  drafts
                    .get(node.id)
                    ?.patch?.({ x: node.position.x, y: node.position.y });
                }}
                onPaneClick={(e) => {
                  if (mode === 'select') {
                    const p = world(e);
                    const r = [...regions]
                      .reverse()
                      .find((r) => contains(r.path, p));
                    void safe().then((ok) => {
                      if (ok) {
                        setSelectedRegion(r?.id ?? '');
                        if (!r) setRegionPanel(false);
                      }
                    });
                  }
                }}
                onDoubleClick={(e) => {
                  if (
                    mode === 'select' &&
                    (e.target as Element).classList.contains('react-flow__pane')
                  )
                    void createCard(world(e));
                }}
                onConnect={(connection) =>
                  void safe().then((ok) => {
                    if (ok)
                      setModal({
                        type: 'edge',
                        sourceId: connection.source,
                        targetId: connection.target,
                        sourceSide: connection.sourceHandle ?? undefined,
                        targetSide: connection.targetHandle ?? undefined,
                      });
                  })
                }
                onEdgeDoubleClick={(_event, edge) =>
                  void safe().then((ok) => {
                    if (ok)
                      setModal({
                        type: 'edge',
                        edge: current.current?.data.edges.find(
                          (v) => v.id === edge.id,
                        ),
                      });
                  })
                }
                nodesDraggable={mode === 'select' && !edgePanel}
                nodesConnectable={mode === 'select' && edgePanel}
                zoomOnScroll={false}
                panOnScroll={
                  mode === 'select' && !movePreview && !resizePreview
                }
                zoomOnPinch={!movePreview && !resizePreview}
                elementsSelectable={mode === 'select'}
                deleteKeyCode={null}
                defaultViewport={{ x: 0, y: 0, zoom: 1 }}
                minZoom={0.25}
                maxZoom={MAX_BOARD_ZOOM}
                panOnDrag={mode === 'select'}
                zoomOnDoubleClick={false}
              >
                <Background
                  variant={BackgroundVariant.Dots}
                  gap={24}
                  size={0.65}
                  color="#d6dcd8"
                />
                {miniMap && <MiniMap pannable zoomable nodeColor="#dfe7e1" />}
              </ReactFlow>
            </CanvasOverlay.Provider>
            <CanvasViewport regionGroup={regionGroup}>
              <div className="canvas-overlay" ref={setOverlay} />
              <div className="region-labels">
                {regions
                  .filter((r) => r.label_visible && r.path)
                  .map((r) => {
                    const b = labelBox(r),
                      titleProps = titleHandlers(r);
                    return (
                      <button
                        key={r.id}
                        className={r.id === selectedRegion ? 'selected' : ''}
                        style={{
                          left: b.x,
                          top: b.y,
                          fontSize: b.fontSize,
                          width: b.width,
                          height: b.height,
                        }}
                        data-region-title={r.id}
                        title={tr(
                          '{0} · 点击选中；拖动标题携卡移动；方向键微调，Shift 加速',
                          r.name,
                        )}
                        {...titleProps}
                        onKeyDown={(e) => {
                          const steps: Record<string, Point> = {
                            ArrowLeft: { x: -1, y: 0 },
                            ArrowRight: { x: 1, y: 0 },
                            ArrowUp: { x: 0, y: -1 },
                            ArrowDown: { x: 0, y: 1 },
                          };
                          const d = steps[e.key];
                          if (d) {
                            e.preventDefault();
                            e.stopPropagation();
                            const distance = e.shiftKey ? 10 : 1;
                            nudgeRegion(r.id, {
                              x: d.x * distance,
                              y: d.y * distance,
                            });
                          }
                        }}
                        onClick={() => {
                          if (ignoreRegionClick.current) {
                            ignoreRegionClick.current = false;
                            return;
                          }
                          // Select only, like a card; the ··· menu beside the
                          // title opens editing.
                          void safe().then((ok) => {
                            if (ok) {
                              setSelectedRegion(r.id);
                              setMode('select');
                              setCreatingRegion(false);
                              setCreationTools(false);
                              setEdgePanel(false);
                            }
                          });
                        }}
                      >
                        {r.name}
                      </button>
                    );
                  })}
              </div>
              {regions
                .filter((r) => r.label_visible && r.path)
                .map((r) => {
                  const selected = r.id === selectedRegion;
                  // Unselected regions show only their bubble, and only when
                  // they have a note. Tools stay mounted while moving: the grip
                  // holds the pointer capture.
                  if (!selected && !r.description && noteRegion !== r.id)
                    return null;
                  const b = labelBox(r),
                    titleProps = titleHandlers(r);
                  const bubble = (
                    <button
                      className={`region-note-toggle ${r.description ? 'has-note' : ''}`}
                      aria-label={tr('区域说明')}
                      aria-expanded={noteRegion === r.id}
                      onClick={() =>
                        void safe().then((ok) => {
                          if (!ok) return;
                          setSelectedRegion(r.id);
                          setNoteRegion(noteRegion === r.id ? null : r.id);
                        })
                      }
                    >
                      <Icon name="note" size={18} />
                      {noteRegion !== r.id && (
                        <span
                          className="region-note-tip"
                          aria-hidden="true"
                          style={{ fontSize: noteSize(r.id) }}
                        >
                          {r.description || tr('添加区域说明')}
                        </span>
                      )}
                    </button>
                  );
                  return (
                    // Like a card's header: 💭 for the note, ··· for actions,
                    // ⠿ to move.
                    <div
                      key={r.id}
                      className={`region-title-tools ${selected ? '' : 'is-quiet'}`}
                      style={{
                        left: b.x + b.width,
                        top: b.y + b.height / 2,
                      }}
                    >
                      {bubble}
                      {selected && (
                        <>
                          <MoreMenu
                            label={tr('区域操作')}
                            items={[
                              {
                                label: tr('编辑区域'),
                                onSelect: () => editRegion(),
                              },
                              {
                                label: tr('修改形状'),
                                onSelect: () => editRegion('round'),
                              },
                              'separator',
                              {
                                label: tr('复制区域和卡片'),
                                onSelect: copyRegion,
                              },
                              {
                                label: tr('复制引用给智能体'),
                                disabled: copyingReference,
                                onSelect: () => void copyRegionReference(),
                              },
                              'separator',
                              {
                                label: tr('删除区域（保留卡片）'),
                                danger: true,
                                onSelect: deleteRegion,
                              },
                            ]}
                          />
                          <span
                            className="region-drag-grip"
                            title={tr('拖动区域，携带其中的思想卡')}
                            aria-hidden="true"
                            {...titleProps}
                          >
                            <Icon name="grip" size={14} />
                          </span>
                        </>
                      )}
                      {noteRegion === r.id && (
                        <RegionNote
                          key={r.id}
                          region={r}
                          latest={() =>
                            current.current?.data.regions.find(
                              (v) => v.id === r.id,
                            )
                          }
                          mutate={mutate}
                          fontSize={noteSize(r.id)}
                          onDirty={markDirty}
                          onClose={() => setNoteRegion(null)}
                        />
                      )}
                    </div>
                  );
                })}
            </CanvasViewport>
            {region?.path &&
              mode === 'select' &&
              !movePreview &&
              !edgePanel && (
                <RegionResize
                  region={region}
                  onPreview={setResizePreview}
                  onBusy={(active) => {
                    busy.current += active ? 1 : -1;
                    setPendingCount(busy.current);
                  }}
                  onError={(e) => setError(errorMessage(e))}
                  onCommit={async (original, box) => {
                    if (!(await safe())) return;
                    const latest = current.current?.data.regions.find(
                      (r) => r.id === original.id,
                    );
                    if (!latest || latest.path !== original.path)
                      throw new Error(tr('区域已被更新，请重新拖动缩放手柄。'));
                    await mutate({
                      kind: 'resize_region',
                      id: original.id,
                      expected_revision: latest.revision,
                      ...box,
                    });
                  }}
                />
              )}
            {mode !== 'select' && (
              <div
                className="drawing-surface"
                data-testid="drawing-surface"
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={() => void up()}
                onPointerCancel={() => {
                  drawing.current = null;
                  setPreview(null);
                }}
              >
                {pointer && ['round', 'square', 'erase'].includes(mode) && (
                  <BrushCursor
                    point={pointer}
                    radius={prefs.brush_radius}
                    square={mode === 'square'}
                  />
                )}
              </div>
            )}
            {back && (
              <button
                className="back-place"
                onClick={async () => {
                  if (await navigate(back.id)) {
                    await flow.setViewport({
                      x: back.x,
                      y: back.y,
                      zoom: back.zoom,
                    });
                    setNodes((old) =>
                      old.map((n) => ({ ...n, selected: false })),
                    );
                    setBack(null);
                  }
                }}
              >
                {tr('↩ 回到刚才')}
              </button>
            )}
            <div
              className="zoom-controls"
              role="group"
              aria-label={tr('画布缩放')}
            >
              <button
                aria-label={tr('缩小')}
                title={tr('缩小')}
                onClick={() => void flow.zoomOut()}
              >
                <Icon name="minus" size={14} />
              </button>
              <ZoomPresets />
              <button
                aria-label={tr('放大')}
                title={tr('放大')}
                onClick={() => void flow.zoomIn()}
              >
                <Icon name="plus" size={14} />
              </button>
              <button
                aria-label={tr('适应画面')}
                title={tr('显示全部内容')}
                onClick={() => void flow.fitView({ padding: 0.12 })}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                </svg>
              </button>
              <span className="zoom-divider" aria-hidden="true" />
              <button
                aria-pressed={miniMap}
                title={tr('概览')}
                onClick={() => setMiniMap(!miniMap)}
              >
                {tr('概览')}
              </button>
            </div>
            {!nodes.length && (
              <div className="empty-board">
                <ol>
                  <li>
                    <b>1</b>
                    <span>
                      {tr('在左边的文献库')}
                      <em>{tr('添加文献')}</em>
                    </span>
                  </li>
                  <li>
                    <b>2</b>
                    <span>
                      <em>{tr('双击空白处')}</em>
                      {tr('，写下一个想法')}
                    </span>
                  </li>
                  <li>
                    <b>3</b>
                    <span>
                      {tr('用顶部的')}
                      <em>{tr('区域')}</em>
                      {tr('和')}
                      <em>{tr('连线')}</em>
                      {tr('整理它们')}
                    </span>
                  </li>
                </ol>
                <button onClick={() => void createCard()}>
                  {tr('创建思想卡')}
                </button>
              </div>
            )}
            {edgePanel && (
              <aside className="edge-panel" aria-label={tr('连线管理')}>
                <header>
                  <strong>{tr('连线')}</strong>
                  <button
                    aria-label={tr('关闭连线管理')}
                    onClick={() => setEdgePanel(false)}
                  >
                    <Icon name="close" />
                  </button>
                </header>
                <p className="muted">
                  {tr('拖动卡片四侧的连接点，也可依次点击两端或从列表创建。')}
                </p>
                <button
                  disabled={nodes.length < 2}
                  onClick={() => setModal({ type: 'edge' })}
                >
                  {tr('＋ 创建连线')}
                </button>
                <div className="edge-list">
                  {data.edges
                    .filter((e) => e.board_id === board.id)
                    .map((e) => (
                      <button
                        key={e.id}
                        onClick={() => setModal({ type: 'edge', edge: e })}
                      >
                        <strong>{e.bullets[0] || tr('未命名关系')}</strong>
                        <small>
                          {data.cards.find((c) => c.id === e.source_id)?.title}{' '}
                          {e.source_arrow
                            ? e.directed
                              ? '↔'
                              : '←'
                            : e.directed
                              ? '→'
                              : '—'}{' '}
                          {data.cards.find((c) => c.id === e.target_id)?.title}
                          {!e.label_visible ? tr(' · 摘要已隐藏') : ''}
                        </small>
                      </button>
                    ))}
                </div>
              </aside>
            )}
            {regionPanel && (
              <RegionPanel
                noteSize={region ? noteSize(region.id) : 14}
                onNoteSize={(size) => region && setNoteSize(region.id, size)}
                region={region}
                regions={regions}
                mode={mode}
                radius={prefs.brush_radius}
                onMode={(m) =>
                  void safe().then((ok) => {
                    if (ok) {
                      setMode(m);
                      setCreatingRegion(false);
                      setCreationTools(false);
                      setPointer(null);
                    }
                  })
                }
                onRadius={(radius) => preferences({ brush_radius: radius })}
                onSelect={(id) =>
                  void safe().then((ok) => {
                    if (ok) {
                      setSelectedRegion(id);
                      setMode('select');
                    }
                  })
                }
                changeSeq={snapshot.change_seq}
                onMembers={async (include_ids, exclude_ids) => {
                  if (!(await safe())) return;
                  const latest = current.current!.data.regions.find(
                    (r) => r.id === region!.id,
                  )!;
                  await mutate({
                    kind: 'set_region_members',
                    id: latest.id,
                    expected_revision: latest.revision,
                    include_ids,
                    exclude_ids,
                  });
                }}
                onCopy={copyRegion}
                onCopyReference={() => void copyRegionReference()}
                copyingReference={copyingReference}
                onDelete={deleteRegion}
                onCreate={() => void createRegion()}
                onClose={() =>
                  void safe().then((ok) => {
                    if (ok) {
                      setRegionPanel(false);
                      setMode('select');
                    }
                  })
                }
                mutate={mutate}
                onDirty={markDirty}
              />
            )}
          </div>
        </main>
      </div>
      {historyToast && !error && (
        <div
          key={historyToast.id}
          className="toast history-toast"
          role="status"
        >
          {historyToast.text}
        </div>
      )}
      {(error || notice) && (
        <div
          className={`toast ${error ? 'error' : ''}`}
          role={error ? 'alert' : 'status'}
        >
          {error || notice}
          {!error &&
            notice.startsWith(tr('已载入外部修改')) &&
            externalReceipt !== null && (
              <button
                onClick={() =>
                  setModal({ type: 'receipt', historyId: externalReceipt })
                }
              >
                {tr('查看改动')}
              </button>
            )}
          <button
            aria-label={tr('关闭提示')}
            onClick={() => {
              setError('');
              setNotice('');
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {renderedModal}
      {modal?.type === 'search' && (
        <CardSearch
          data={data}
          board={board}
          sources={sources.byCard}
          reference={modal.reference}
          onClose={closeModal}
          onGo={async (target) => {
            const origin = { id: board.id, ...flow.getViewport() };
            if (await navigate(target.board_id)) {
              closeModal();
              setBack(origin);
              revealCard(
                current.current?.data.cards.find((c) => c.id === target.id) ??
                  target,
              );
            }
          }}
        />
      )}
    </div>
  );
}
export default function App() {
  return (
    <ReactFlowProvider>
      <Workbench />
    </ReactFlowProvider>
  );
}
