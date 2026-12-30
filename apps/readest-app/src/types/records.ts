import type { InkMeta, InkStroke } from '@/services/handwriting/model';
import type { CrossPointAnchor, NoteImageAttachment } from '@/types/book';
export interface DBBook {
  user_id: string;
  book_hash: string;
  meta_hash?: string;
  format: string;
  title: string;
  source_title?: string;
  original_filename?: string | null;
  author: string;
  group_id?: string;
  group_name?: string;
  group_updated_at?: string | null;
  tags?: string[];
  progress?: [number, number] | null;
  reading_status?: string;
  reading_status_updated_at?: string | null;
  cover_hash?: string | null;
  cover_updated_at?: string | null;
  page_count?: number | null;

  metadata?: string | null;
  metadata_updated_at?: string | null;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  uploaded_at?: string | null;
}

export interface DBBookConfig {
  user_id: string;
  book_hash: string;
  meta_hash?: string;
  location?: string;
  xpointer?: string;
  progress?: string;
  rsvp_position?: string;
  search_config?: string;
  view_settings?: string;
  /** JSON of BookConfig.ttsPacks; merged as a union on the server. */
  tts_packs?: string;

  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
}

export interface DBBookNote {
  user_id: string;
  book_hash: string;
  meta_hash?: string;
  id: string;
  type: string;
  cfi?: string;
  xpointer0?: string | null;
  xpointer1?: string | null;
  page?: number;
  text?: string;
  style?: string;
  color?: string;
  note: string;
  global?: boolean;
  /** Handwriting strokes of an `ink` note; null for every other type. */
  ink?: InkStroke[] | null;
  /** How an `ink` note merges with other devices' strokes; null when an older app saved it. */
  ink_meta?: InkMeta | null;
  /**
   * Images attached to the note (M1: local only — the cloud sync transform
   * in utils/transform.ts does not map this yet, so it is dropped on
   * push/pull until M3 adds the server column; see PLAN.md §5 risk 1).
   */
  attachments?: NoteImageAttachment[] | null;
  /** Where a CrossPoint reader anchors the highlight; null until one is known. */
  crosspoint?: CrossPointAnchor | null;

  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
}
