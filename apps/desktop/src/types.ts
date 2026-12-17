import type { SerializedEditorState } from 'lexical';
export type Card = {
  id: string;
  board_id: string;
  title: string;
  content_json: SerializedEditorState;
  plain_text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  revision: number;
  title_font_size: number;
  title_content_json: SerializedEditorState | null;
};
export type Region = {
  id: string;
  board_id: string;
  name: string;
  description: string;
  path: string;
  color: string;
  revision: number;
  fill_visible: boolean;
  fill_opacity: number;
  border_visible: boolean;
  label_visible: boolean;
  label_font_size: number;
};
export type ReferenceInput = {
  title: string;
  authors: { given: string; family: string }[];
  year: number | null;
  doi: string;
  publication_date: string;
  venue: string;
  url: string;
  notes: string;
  tags: string[];
  raw_citation: string;
  metadata_status: 'verified' | 'unverified';
  metadata_source: string;
  parse_confidence: number | null;
};
export type Reference = ReferenceInput & { id: string; revision: number };
export type Workspace = {
  id: string;
  name: string;
  revision: number;
  restored_at?: string | null;
  pack_digest?: string | null;
};
export type CardSource = {
  card_id: string;
  reference_id: string;
  role: string | null;
  note: string;
  source_locator_id: string | null;
};
export type Board = Workspace & { workspace_id: string };
export type Preferences = {
  sidebar_width: number;
  sidebar_open: boolean;
  active_board: string | null;
  brush_radius: number;
  library_columns: 'auto' | 'two';
};
export type Relation = {
  id: string;
  board_id: string;
  source_id: string;
  target_id: string;
  bullets: string[];
  detail: string;
  directed: number;
  source_arrow: boolean;
  source_side: string;
  target_side: string;
  origin_id: string | null;
  revision: number;
  label_visible: boolean;
};
export type RegionDetails = {
  revision: number;
  cards: {
    id: string;
    title: string;
    revision: number;
    inside: boolean;
    member: boolean;
    source: string | null;
  }[];
};
export type HistoryState = {
  version: number;
  undo_count: number;
  redo_count: number;
  undo_label: string | null;
  redo_label: string | null;
  entries: {
    id: number;
    label: string;
    applied: boolean;
    created_at: string;
    actor: string;
    workspace_ids?: string[] | null;
  }[];
};
export type Snapshot = {
  ok: true;
  change_seq: number;
  data: {
    library_id: string;
    workspaces: Workspace[];
    boards: Board[];
    cards: Card[];
    references: Reference[];
    links: CardSource[];
    board_references: { board_id: string; reference_id: string }[];
    workspace_references: { workspace_id: string; reference_id: string }[];
    regions: Region[];
    memberships: { card_id: string; region_id: string; source: string }[];
    edges: Relation[];
    preferences: { revision: number; value: Preferences };
    history: HistoryState;
  };
};
export type MutationResult<T = Record<string, unknown>> = {
  ok: true;
  data: T;
  revision: number;
  change_seq: number;
};
export type Mutate = <T = Record<string, unknown>>(
  action: Record<string, unknown>,
) => Promise<MutationResult<T>>;
export type Asset = { id: string; mime: string; width: number; height: number };
export type ToolMode =
  'select' | 'rectangle' | 'ellipse' | 'round' | 'square' | 'erase';
