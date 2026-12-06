import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useGroupNotes } from '@/app/reader/hooks/useGroupNotes';
import { useGroupNotesStore } from '@/store/groupNotesStore';
import type { SharedGroupNote } from '@/types/readingGroup';
import type { FoliateView } from '@/types/view';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

const note: SharedGroupNote = {
  userId: 'bia',
  id: 'n1',
  type: 'annotation',
  cfi: 'epubcfi(/6/6!/4/2,/1:0,/1:5)',
  text: 'Hello',
  style: 'highlight',
  color: 'yellow',
  note: '',
  createdAt: 0,
  updatedAt: 0,
};

interface Section {
  index: number;
  doc: Document;
  overlayer?: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
}

// A view whose sections render like foliate's: `create-overlay` fires before
// the paginator attaches the new overlayer to the section.
const makeView = () => {
  const sections: Section[] = [];
  const view = Object.assign(new EventTarget(), {
    renderer: { getContents: () => sections },
    resolveCFI: () => ({ anchor: (doc: Document) => doc.createRange() }),
  });
  view.addEventListener('draw-annotation', (e) => {
    (e as CustomEvent<{ draw: (f: unknown) => void }>).detail.draw('highlight');
  });
  const renderSection = (index: number) => {
    const section: Section = { index, doc: document.implementation.createHTMLDocument() };
    sections.push(section);
    view.dispatchEvent(new CustomEvent('create-overlay', { detail: { index } }));
    section.overlayer = { add: vi.fn(), remove: vi.fn() };
    return section;
  };
  return { view: view as unknown as FoliateView, renderSection };
};

describe('useGroupNotes', () => {
  afterEach(() => {
    cleanup();
    useGroupNotesStore.setState({ byBook: {}, showInText: true });
  });

  it('draws the group notes in a section rendered after they loaded', async () => {
    useGroupNotesStore.setState({
      byBook: {
        book: {
          data: { groups: [{ id: 'g', name: 'Club' }], members: [], notes: [note] },
          loading: false,
          error: null,
        },
      },
    });
    const { view, renderSection } = makeView();
    renderHook(() => useGroupNotes('book', view));

    const section = renderSection(2);
    await act(async () => {
      await Promise.resolve();
    });

    expect(section.overlayer!.add).toHaveBeenCalledWith(
      'group-note:bia:n1',
      expect.anything(),
      'highlight',
      undefined,
    );
  });
});
