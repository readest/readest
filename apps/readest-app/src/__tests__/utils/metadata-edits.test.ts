// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BookMetadata } from '@/libs/document';
import { useMetadataEdit } from '@/components/metadata/useMetadataEdit';
import { isMetadataFieldEdited, keepMetadataEdits, markMetadataEdits } from '@/utils/metadataEdits';

const file = {
  title: { en: 'File Title' },
  author: { name: 'Jane Doe', sortAs: 'Doe, Jane' },
  publisher: { en: 'File Press' },
  language: ['en', 'fr'],
  subject: [{ name: 'Fantasy' }, { name: 'Dragons' }],
} as unknown as BookMetadata;

describe('metadata edits', () => {
  it('does not record a field typed back to what it showed', () => {
    const typed = {
      ...file,
      title: 'File Title',
      author: 'Jane Doe',
      publisher: 'File Press',
      language: 'en, fr',
      subject: ['Fantasy', 'Dragons'],
      description: '',
    };
    expect(markMetadataEdits(file, typed).original).toBeUndefined();
    expect(markMetadataEdits(file, { ...typed, author: 'Jane Roe' }).original).toEqual({
      author: file.author,
    });
  });

  it('keeps the first value through a second edit, and an emptied field is an edit', () => {
    const once = markMetadataEdits(file, { ...file, title: 'One', publisher: '' });
    const twice = markMetadataEdits(once, { ...once, title: 'Two' });
    expect(twice.original).toEqual({ title: file.title, publisher: file.publisher });
    expect(isMetadataFieldEdited(twice, 'publisher')).toBe(true);
    expect(isMetadataFieldEdited(twice, 'author')).toBe(false);
  });

  it('keeps an edit the source caught up with through a save of another field', () => {
    const edited = markMetadataEdits(file, { ...file, title: 'Mine' });
    const refreshed = keepMetadataEdits(edited, { ...file, title: 'Mine' });
    const saved = markMetadataEdits(refreshed, { ...refreshed, description: 'Text' });
    expect(keepMetadataEdits(saved, { ...file, title: 'Newer' }).title).toBe('Mine');
  });

  it.each(['', '  '])('offers no reset to an author of %j, which the form requires', (author) => {
    const edited = markMetadataEdits({ ...file, author }, { ...file, author: 'Me' });
    expect(edited.original).toEqual({ author });
    expect(isMetadataFieldEdited(edited, 'author')).toBe(false);
  });

  it('resets a series together with the number it has in the file, read since the edit', () => {
    const edited = markMetadataEdits(file, { ...file, series: 'My Series' });
    const source = { ...file, series: 'File Series', seriesIndex: 5, seriesTotal: 7 };
    const refreshed = keepMetadataEdits(edited, source);
    expect(refreshed.series).toBe('My Series');
    expect(refreshed.seriesIndex).toBeUndefined();
    expect(isMetadataFieldEdited(refreshed, 'seriesIndex')).toBe(true);

    const noTags: string[] = [];
    const { result } = renderHook(() => useMetadataEdit(refreshed, noTags));
    act(() => result.current.handleFieldReset('series'));
    expect(markMetadataEdits(refreshed, result.current.editedMeta)).toEqual(source);
  });

  it('resets a number typed since the series was edited', () => {
    const source = { ...file, series: 'File Series', seriesIndex: 1 };
    const edited = markMetadataEdits(source, { ...source, series: 'My Series' });
    const noTags: string[] = [];
    const { result } = renderHook(() => useMetadataEdit(edited, noTags));
    act(() => result.current.handleFieldChange('seriesIndex', '4'));
    act(() => result.current.handleFieldReset('series'));
    expect(markMetadataEdits(edited, result.current.editedMeta)).toEqual(source);
  });

  it('frees a number the source caught up with when its series is reset', () => {
    const source = { ...file, series: 'File Series', seriesIndex: 1, seriesTotal: 3 };
    const mine = { ...source, series: 'My Series', seriesIndex: 5, seriesTotal: 7 };
    const caughtUp = { ...source, seriesIndex: 5, seriesTotal: 7 };
    const refreshed = keepMetadataEdits(markMetadataEdits(source, mine), caughtUp);
    const noTags: string[] = [];
    const { result } = renderHook(() => useMetadataEdit(refreshed, noTags));
    act(() => result.current.handleFieldReset('series'));
    const saved = markMetadataEdits(refreshed, result.current.editedMeta);
    const newer = { ...source, seriesIndex: 6, seriesTotal: 8 };
    expect(keepMetadataEdits(saved, newer)).toEqual(newer);
  });

  it('keeps a locked number the source caught up with when its series is reset', () => {
    const source = { ...file, series: 'File Series', seriesIndex: 1, seriesTotal: 3 };
    const mine = { ...source, series: 'My Series', seriesIndex: 5, seriesTotal: 7 };
    const caughtUp = { ...source, seriesIndex: 5, seriesTotal: 7 };
    const refreshed = keepMetadataEdits(markMetadataEdits(source, mine), caughtUp);
    const noTags: string[] = [];
    const { result } = renderHook(() => useMetadataEdit(refreshed, noTags));
    act(() => result.current.handleToggleFieldLock('seriesIndex'));
    act(() => result.current.handleFieldReset('series'));
    const saved = markMetadataEdits(refreshed, result.current.editedMeta);
    const newer = { ...source, seriesIndex: 6, seriesTotal: 8 };
    expect(keepMetadataEdits(saved, newer)).toMatchObject({
      series: 'File Series',
      seriesIndex: 5,
      seriesTotal: 8,
    });
  });

  it('leaves a locked index alone when the series is reset', () => {
    const edited = markMetadataEdits(file, { ...file, series: 'My Series', seriesIndex: 2 });
    const refreshed = keepMetadataEdits(edited, { ...file, series: 'File Series', seriesIndex: 5 });
    const noTags: string[] = [];
    const { result } = renderHook(() => useMetadataEdit(refreshed, noTags));
    act(() => result.current.handleToggleFieldLock('seriesIndex'));
    act(() => result.current.handleFieldReset('series'));
    expect(result.current.editedMeta).toMatchObject({ series: 'File Series', seriesIndex: 2 });
  });
});
