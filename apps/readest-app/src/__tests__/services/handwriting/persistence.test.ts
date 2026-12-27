// @vitest-environment node
import { describe, it, expect } from 'vitest';

import { loadInkEditor, sameInkNotes, withInkNotes } from '@/services/handwriting/persistence';
import { HandwritingEditor } from '@/services/handwriting/editor';
import type { InkPoint, InkStroke } from '@/services/handwriting/model';
import type { BookNote } from '@/types/book';
import type { BookDoc } from '@/libs/document';
import { slotForArticleId } from '@/services/rss/feedManifest';

const WORDS = 'epubcfi(/6/8!/4/2/10,/1:4,/1:9)';
const OTHER = 'epubcfi(/6/8!/4/2/12,/1:0,/1:5)';
const NEXT_CHAPTER = 'epubcfi(/6/10!/4/2/2,/1:0,/1:5)';
const section = (index: number) => `epubcfi(/6/${(index + 1) * 2}!)`;

const stroke = (id: string, session: string, anchor?: string): InkStroke => ({
  id,
  color: '#000',
  width: 0.004,
  session,
  ...(anchor ? { anchor, shape: 'box' as const } : {}),
  points: [
    [0.1, 0.1],
    [0.2, 0.2],
  ],
});

const highlight: BookNote = {
  id: 'h1',
  type: 'annotation',
  cfi: WORDS,
  text: 'words',
  style: 'highlight',
  color: 'yellow',
  note: '',
  createdAt: 1,
  updatedAt: 1,
};

const write = (notes: BookNote[], editor: HandwritingEditor, now = 100) =>
  withInkNotes(notes, editor, editor.takeEdited(), {
    cfiOf: section,
    describe: () => 'marked words',
    ratioOf: () => 1.5,
    now,
  });

describe('ink notes', () => {
  it('makes one annotation of all strokes of a drawing, beside the other booknotes', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    editor.addStroke('sec:3', stroke('b', 'ink-s1', OTHER));
    editor.addStroke('sec:4', stroke('c', 'ink-s1', NEXT_CHAPTER));
    const notes = write([highlight], editor);

    expect(notes[0]).toBe(highlight);
    const ink = notes.filter((n) => n.type === 'ink');
    expect(ink).toHaveLength(1);
    expect(ink[0]).toMatchObject({
      id: 'ink-s1',
      cfi: WORDS,
      text: 'marked words',
      createdAt: 100,
      updatedAt: 100,
    });
    expect(ink[0]!.ink!.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    // The session tag is how the editor groups strokes; it isn't stored.
    expect(ink[0]!.ink!.every((s) => s.session === undefined)).toBe(true);
  });

  it('keeps separate drawings as separate annotations', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    editor.addStroke('sec:3', stroke('b', 'ink-s2', OTHER));
    expect(write([], editor).map((n) => n.id)).toEqual(['ink-s1', 'ink-s2']);
  });

  it('numbers a fixed-layout drawing by its page and remembers each stroke page', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('page:4', stroke('a', 'ink-s1'));
    editor.addStroke('page:6', stroke('b', 'ink-s1'));
    const [note] = write([], editor);
    expect(note).toMatchObject({ type: 'ink', cfi: section(4), page: 5 });
    expect(note!.ink!.map((s) => s.page)).toEqual([4, 6]);
    expect(note!.inkMeta).toEqual({ ratio: 1.5 });
  });

  it('round-trips through the booknotes', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    editor.addStroke('sec:4', stroke('b', 'ink-s1', NEXT_CHAPTER));
    const notes = JSON.parse(JSON.stringify(write([highlight], editor))) as BookNote[];

    const reloaded = loadInkEditor(notes, false);
    expect(reloaded.strokes('sec:3').map((s) => s.id)).toEqual(['a']);
    expect(reloaded.strokes('sec:4').map((s) => s.id)).toEqual(['b']);
    expect(reloaded.strokes('sec:3')[0]).toMatchObject({ anchor: WORDS, session: 'ink-s1' });
    // Saving the reloaded editor changes nothing.
    expect(write(notes, reloaded, 200)).toEqual(notes);
  });

  it('shows the ink of a feed on its article, wherever that is in the list (#9348)', () => {
    // Each article's CFIs start with a slot of its own, far above any index.
    const words = (guid: string) =>
      WORDS.replace('/6/8!', `/6/${(slotForArticleId(guid) + 1) * 2}!`);
    const [monday, tuesday] = [words('monday'), words('tuesday')];
    const feed = (...articles: string[]) =>
      ({
        sections: articles,
        resolveCFI: (cfi: string) => ({ index: articles.indexOf(cfi) }),
      }) as unknown as BookDoc;
    const editor = new HandwritingEditor();
    editor.addStroke('sec:0', stroke('a', 'ink-s1', monday));
    editor.addStroke('sec:1', stroke('b', 'ink-s1', tuesday));
    const notes = JSON.parse(JSON.stringify(write([], editor))) as BookNote[];

    const newest = loadInkEditor(notes, false, feed(tuesday, monday));
    expect(newest.strokes('sec:0').map((s) => s.id)).toEqual(['b']);
    expect(newest.strokes('sec:1').map((s) => s.id)).toEqual(['a']);

    // Ink in an article that isn't here shows nowhere, and an edit keeps it.
    const without = loadInkEditor(notes, false, feed(tuesday));
    expect(without.strokes('sec:0').map((s) => s.id)).toEqual(['b']);
    without.addStroke('sec:0', stroke('c', 'ink-s1', tuesday));
    const [note] = write(notes, without, 200);
    expect(note!.ink!.map((s) => s.id).sort()).toEqual(['a', 'b', 'c']);
    expect(note!.inkMeta?.erased).toBeUndefined();
  });

  it('round-trips fixed-layout pages', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('page:4', stroke('a', 'ink-s1'));
    editor.addStroke('page:6', stroke('b', 'ink-s1'));
    const notes = JSON.parse(JSON.stringify(write([], editor))) as BookNote[];
    const reloaded = loadInkEditor(notes, true);
    expect(reloaded.strokes('page:4').map((s) => s.id)).toEqual(['a']);
    expect(reloaded.strokes('page:6').map((s) => s.id)).toEqual(['b']);
  });

  it('updates the annotation when one of its strokes is erased', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    editor.addStroke('sec:3', stroke('b', 'ink-s1', OTHER));
    const first = write([], editor, 100);
    editor.remove(['a']);
    const [note] = write(first, editor, 200);
    expect(note).toMatchObject({ id: 'ink-s1', updatedAt: 200, createdAt: 100 });
    expect(note!.ink!.map((s) => s.id)).toEqual(['b']);
  });

  it('tombstones the annotation once all its ink is gone, so the deletion syncs', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    const first = write([], editor, 100);
    editor.remove(['a']);
    const [gone] = write(first, editor, 200);
    expect(gone).toMatchObject({ id: 'ink-s1', deletedAt: 200, updatedAt: 200, ink: [] });
    expect(gone!.inkMeta).toEqual({ erased: { a: 200 } });
    expect(loadInkEditor([gone!], false).pageKeys()).toEqual([]);
  });

  it('stamps each stroke with when it was drawn or changed, and records what was erased', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    editor.addStroke('sec:3', stroke('b', 'ink-s1', WORDS));
    let notes = write([], editor, 100);
    editor.recolor(['b'], '#f00');
    editor.remove(['a']);
    notes = write(notes, editor, 200);
    expect(notes[0]!.ink).toMatchObject([{ id: 'b', color: '#f00', t: 200 }]);
    expect(notes[0]!.inkMeta).toEqual({ erased: { a: 200 } });

    // Undone: the stroke is back, and stays back when merged with the erased one.
    editor.undo('sec:3');
    notes = write(notes, editor, 200);
    expect(notes[0]!.ink!.map(({ id, t }) => [id, t! > 200])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('brings a drawing back when erasing the last of it is undone', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    const first = write([], editor, 100);
    editor.remove(['a']);
    const gone = write(first, editor, 200);
    editor.undo('sec:3');
    const [note] = write(gone, editor, 200);
    expect(note!.deletedAt).toBeFalsy();
    expect(note!.ink![0]!.t).toBeGreaterThan(200);
  });

  it('writes only the drawing that changed', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    editor.addStroke('sec:4', stroke('b', 'ink-s2', NEXT_CHAPTER));
    const first = write([highlight], editor, 100);
    editor.addStroke('sec:4', stroke('c', 'ink-s2', NEXT_CHAPTER));
    const notes = write(first, editor, 200);
    expect(notes[0]).toBe(first[0]);
    expect(notes[1]).toBe(first[1]);
    expect(notes[2]!.ink![0]).toBe(first[2]!.ink![0]);
    expect(notes[2]!.updatedAt).toBe(200);
  });

  it('leaves a drawing it was never shown alone', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    const pulled: BookNote = { ...highlight, id: 'ink-x', type: 'ink', ink: [stroke('z', 'x')] };
    expect(write([pulled], editor, 200)[0]).toBe(pulled);
  });

  it('ignores deleted ink annotations and other notes when loading', () => {
    const deleted: BookNote = {
      ...highlight,
      id: 'x',
      type: 'ink',
      ink: [stroke('z', 'x', WORDS)],
      deletedAt: 5,
    };
    expect(loadInkEditor([highlight, deleted], false).pageKeys()).toEqual([]);
  });
});

// Postgres jsonb stores object keys shortest first.
const asJsonb = (value: object) =>
  Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)),
  ) as InkStroke;

describe('synced ink', () => {
  it('keeps a synced drawing as is when sync returned its strokes with keys reordered', () => {
    const editor = new HandwritingEditor();
    editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
    const [pushed] = write([], editor, 100);
    const synced = { ...pushed!, updatedAt: 500, ink: pushed!.ink!.map(asJsonb) };
    // Drawing elsewhere must not restamp it, or it would win over a peer's edit.
    editor.addStroke('sec:4', stroke('b', 'ink-s2', NEXT_CHAPTER));
    const notes = write([synced], editor, 600);
    expect(notes.find((n) => n.id === 'ink-s1')).toBe(synced);
  });
});

describe('sameInkNotes', () => {
  const editor = new HandwritingEditor();
  editor.addStroke('sec:3', stroke('a', 'ink-s1', WORDS));
  editor.addStroke('sec:3', stroke('b', 'ink-s1', WORDS));
  const notes = write([highlight], editor, 100);
  const drawing = notes.find((n) => n.type === 'ink')!;

  it('holds when sync only restamps a drawing', () => {
    expect(sameInkNotes([highlight, { ...drawing, updatedAt: 500 }], notes)).toBe(true);
  });

  it('holds when sync returns the strokes with their keys reordered', () => {
    const ink = JSON.parse(JSON.stringify(drawing.ink!.map(asJsonb))) as InkStroke[];
    expect(JSON.stringify(ink)).not.toBe(JSON.stringify(drawing.ink));
    expect(sameInkNotes([highlight, { ...drawing, updatedAt: 500, ink }], notes)).toBe(true);
  });

  it('ignores the other booknotes, and the order of the drawings and strokes', () => {
    expect(sameInkNotes([drawing], notes)).toBe(true);
    const other = { ...drawing, id: 'ink-s2' };
    expect(sameInkNotes([other, drawing], [drawing, other])).toBe(true);
    expect(sameInkNotes([{ ...drawing, ink: [...drawing.ink!].reverse() }], notes)).toBe(true);
  });

  it('fails when a drawing gains, loses or changes strokes', () => {
    const more = { ...drawing, ink: [...drawing.ink!, stroke('c', 'ink-s1', WORDS)] };
    expect(sameInkNotes([more], notes)).toBe(false);
    expect(sameInkNotes([{ ...drawing, ink: [] }], notes)).toBe(false);
    const [first, second] = drawing.ink!;
    const moved = { ...second!, points: [[0.1, 0.1] as InkPoint, [0.2, 0.3] as InkPoint] };
    expect(sameInkNotes([{ ...drawing, ink: [first!, moved] }], notes)).toBe(false);
  });

  it('fails when a drawing is deleted or another one arrives', () => {
    expect(sameInkNotes([{ ...drawing, deletedAt: 300 }], notes)).toBe(false);
    expect(sameInkNotes([drawing, { ...drawing, id: 'ink-s2' }], notes)).toBe(false);
  });
});
