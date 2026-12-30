import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import VocabularyDialog, {
  setVocabularyDialogVisible,
} from '@/components/vocabulary/VocabularyDialog';
import { useVocabularyStore } from '@/store/vocabularyStore';
import useShortcuts from '@/hooks/useShortcuts';
import { DropdownProvider } from '@/context/DropdownContext';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
// The Anki link reads the account; the app always renders this inside AuthProvider.
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, token: null }) }));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: undefined, customizationPurchased: false }),
}));
await import('@/styles/globals.css');
// The window loads its view when it opens: loaded here, the first test doesn't wait on the import.
await import('@/components/vocabulary/VocabularyView');

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('dir');
  localStorage.removeItem('i18nextLng');
});

// The command palette's capturing shortcut listener prevents browser Back
// before the Vocabulary dialog gets Backspace.
const WindowWithShortcuts = () => {
  useShortcuts({}, [], { capture: true, allowInInputs: true, requireModifierInInputs: true });
  return (
    <DropdownProvider>
      <VocabularyDialog />
    </DropdownProvider>
  );
};

const openWindow = async (width: number, bookTitle?: string) => {
  await page.viewport(width, 800);
  useVocabularyStore.setState({
    entries: {
      'en:spice': {
        id: 'en:spice',
        lang: 'en',
        key: 'spice',
        word: 'spice',
        state: 'learning',
        occurrences: bookTitle ? [{ bookTitle, sentence: 'Add some spice.', at: 2 }] : [],
        createdAt: 1,
        modifiedAt: 1,
        deletedAt: null,
      },
    },
    loaded: true,
  });
  render(<WindowWithShortcuts />);
  act(() => setVocabularyDialogVisible(true));
  return (await screen.findByRole('group', { name: 'Filter' })).closest('.modal-box')!;
};

const filterChip = (name: RegExp) =>
  within(screen.getByRole('group', { name: 'Filter' })).getByRole('button', { name });

const size = (el: Element) => {
  const r = el.getBoundingClientRect();
  return Math.min(r.width, r.height);
};

describe('vocabulary window layout', () => {
  it('keeps keyboard review inside the dialog after clicking a word and cancelling bulk deletion', async () => {
    await openWindow(1100);
    act(() =>
      useVocabularyStore.getState().importWords([
        { word: 'clove', lang: 'en' },
        { word: 'ginger', lang: 'en' },
      ]),
    );
    const list = screen.getByRole('list', { name: 'Words' });
    const [first, second, last] = within(list).getAllByRole('button');
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(first);
    await userEvent.click(second!);
    await userEvent.keyboard('m{ArrowDown}');
    expect(second!.textContent).toContain('Mastered');
    expect(document.activeElement).toBe(last);
    await userEvent.click(first!, { modifiers: ['Shift'] });
    expect(within(list).getAllByRole('button', { pressed: true })).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Learning' }));
    await userEvent.keyboard('m');
    expect(within(list).getAllByText('Mastered')).toHaveLength(3);
    await userEvent.keyboard('{Backspace}');
    const dialog = screen.getByRole('dialog', { name: 'Confirm Deletion' });
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    expect(dialog.isConnected).toBe(false);
    expect(list.isConnected).toBe(true);
    await userEvent.keyboard('l');
    expect(within(list).getAllByText('Learning')).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirmation = screen.getByRole('dialog', { name: 'Confirm Deletion' });
    await userEvent.click(within(confirmation).getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Words you look up while reading appear here.')).toBeTruthy();
  });

  it('moves and selects in visible order across a collapsed group', async () => {
    await openWindow(1100);
    act(() => {
      const store = useVocabularyStore.getState();
      store.importWords(
        ['clove', 'run', 'ran'].map((word) => ({ word, lang: 'en', state: 'learning' as const })),
      );
      store.groupWith('en:ran', 'en:run');
    });
    await userEvent.click(screen.getByRole('button', { name: 'ran' }));
    await userEvent.click(screen.getByRole('button', { name: 'run' }), {
      modifiers: ['ControlOrMeta'],
    });
    await userEvent.click(filterChip(/^Learning/));
    const list = within(screen.getByRole('list', { name: 'Words' }));
    expect(list.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    const clove = list.getByRole('button', { name: 'clove' });
    const spice = list.getByRole('button', { name: 'spice' });
    await userEvent.click(clove);
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(spice);
    await userEvent.click(clove, { modifiers: ['Shift'] });
    expect(list.getAllByRole('button', { pressed: true })).toHaveLength(2);
    await userEvent.click(list.getByText('run', { selector: 'bdi' }));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(list.getByRole('button', { name: 'run' }));
  });

  it('keeps the list usable with a mouse in a narrow desktop window', async () => {
    await openWindow(540);
    act(() => useVocabularyStore.getState().importWords([{ word: 'clove', lang: 'en' }]));
    await userEvent.click(screen.getByRole('button', { name: 'clove' }));
    const list = screen.getByRole('list', { name: 'Words' });
    expect(list.clientHeight).toBeGreaterThan(0);
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('region', { name: 'spice' })).toBeTruthy();
  });

  it('lets search and hint editing use the review keys as text', async () => {
    await openWindow(1100);
    const word = screen.getByRole('button', { name: 'spice' });
    await userEvent.click(word);
    await userEvent.click(screen.getByRole('button', { name: 'Edit Hint' }));
    const hint = screen.getByRole<HTMLInputElement>('textbox', { name: 'Hint' });
    await userEvent.click(hint);
    await userEvent.keyboard('ml{Backspace}');
    expect(hint.value).toBe('m');
    const search = screen.getByRole<HTMLInputElement>('searchbox');
    await userEvent.click(search);
    await userEvent.keyboard('lm{Backspace}');
    expect(search.value).toBe('l');
    await userEvent.keyboard('{Backspace}');
    expect(screen.getByRole('button', { name: 'spice' }).textContent).toContain('Learning');
  });

  describe('reviewing a list of words', () => {
    const row = (name: string) =>
      within(screen.getByRole('list', { name: 'Words' })).getByRole('button', { name });
    const stateOf = (word: string) => useVocabularyStore.getState().entries[`en:${word}`]!.state;
    const openWords = async () => {
      await openWindow(1100);
      act(() =>
        useVocabularyStore
          .getState()
          .importWords(['clove', 'ginger', 'mace'].map((word) => ({ word, lang: 'en' }))),
      );
    };
    // The Dialog takes focus 100 ms after it opens.
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    const lookUp = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Look up' }));
      await settle();
      return document.querySelector<HTMLElement>('dialog dialog[open]')!;
    };

    const leaveFocus: [string, () => Promise<void>][] = [
      [
        'closing a lookup',
        async () => {
          await lookUp();
          await userEvent.keyboard('{Escape}');
        },
      ],
      [
        'cancelling a bulk deletion with the mouse',
        async () => {
          await userEvent.click(row('ginger'), { modifiers: ['Shift'] });
          await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
          await settle();
          await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        },
      ],
      [
        'clicking text in the detail pane',
        () => userEvent.click(screen.getByRole('heading', { name: 'clove' })),
      ],
      ['choosing a filter', () => userEvent.click(filterChip(/^Looked Up/))],
    ];
    it.each(leaveFocus)('takes the review keys after %s', async (_name, leave) => {
      const pageBehind = vi.fn();
      window.addEventListener('keydown', pageBehind);
      await openWords();
      await userEvent.click(row('clove'));
      await leave();
      pageBehind.mockClear();
      await userEvent.keyboard('m');
      window.removeEventListener('keydown', pageBehind);
      expect(stateOf('clove')).toBe('mastered');
      expect(pageBehind).not.toHaveBeenCalled();
    });

    // The words stay mounted while the window fades out.
    it('leaves the words alone as soon as the window closes', async () => {
      await openWords();
      await userEvent.click(row('clove'));
      await userEvent.keyboard('{Escape}m{Delete}');
      expect(useVocabularyStore.getState().entries['en:clove']).toMatchObject({
        state: 'none',
        deletedAt: null,
      });
    });

    // The command palette takes focus 50 ms after it opens; the app lock is one too.
    it('leaves the words alone while a modal covers the window', async () => {
      await openWords();
      await userEvent.click(row('clove'));
      const modal = document.createElement('div');
      modal.setAttribute('aria-modal', 'true');
      document.body.append(modal);
      await userEvent.keyboard('m{Delete}');
      expect(useVocabularyStore.getState().entries['en:clove']).toMatchObject({
        state: 'none',
        deletedAt: null,
      });
      // Paragraph Mode is modal over the page, but the window opens above it.
      modal.dataset['readingSurface'] = 'paragraph';
      await userEvent.keyboard('m');
      modal.remove();
      expect(stateOf('clove')).toBe('mastered');
    });

    it('moves on from a word that was just deselected', async () => {
      await openWords();
      await userEvent.click(row('mace'));
      await userEvent.click(row('mace'), { modifiers: ['ControlOrMeta'] });
      await userEvent.keyboard('{ArrowUp}');
      expect(document.activeElement).toBe(row('ginger'));
    });

    it('leaves the words alone while a menu is open', async () => {
      await openWords();
      await userEvent.click(row('clove'));
      await userEvent.click(screen.getByRole('button', { name: 'Sort by' }));
      await userEvent.keyboard('m{Delete}{ArrowDown}');
      expect(stateOf('clove')).toBe('none');
      expect(screen.getByRole('region', { name: 'clove' })).toBeTruthy();
    });

    it('keeps a word open when its own buttons, its lookup or a search filter it out', async () => {
      await openWords();
      await userEvent.click(filterChip(/^Looked Up/));
      await userEvent.click(row('clove'));
      const sheet = await lookUp();
      await userEvent.click(within(sheet).getByRole('button', { name: 'Learning' }));
      expect(stateOf('clove')).toBe('learning');
      expect(sheet.isConnected).toBe(true);
      await userEvent.keyboard('{Escape}');
      const detail = within(screen.getByRole('region', { name: 'clove' }));
      await userEvent.click(detail.getByRole('button', { name: 'Mastered' }));
      await userEvent.click(screen.getByRole('searchbox'));
      await userEvent.keyboard('gin');
      expect(screen.getByRole('region', { name: 'clove' })).toBeTruthy();
    });

    it.each([
      ['a hint is edited', 'Edit Hint', 'From Dictionary'],
      ['a group is picked', 'Group with…', 'ginger'],
    ])('leaves the words alone while %s', async (_name, open, focused) => {
      await openWords();
      await userEvent.click(row('clove'));
      await userEvent.click(screen.getByRole('button', { name: open }));
      const detail = within(screen.getByRole('region', { name: 'clove' }));
      act(() => detail.getByRole('button', { name: focused }).focus());
      await userEvent.keyboard('m{Backspace}{ArrowDown}');
      expect(stateOf('clove')).toBe('none');
      expect(row('clove').getAttribute('aria-current')).toBe('true');
    });

    it('keeps a word open when it becomes the parent of a collapsed group', async () => {
      await openWords();
      const store = useVocabularyStore.getState();
      act(() => {
        store.setState(['en:clove', 'en:mace'], 'learning');
        store.groupWith('en:mace', 'en:clove');
      });
      await userEvent.click(filterChip(/^Learning/));
      await userEvent.click(screen.getByText('clove', { selector: 'bdi' }));
      await userEvent.click(row('mace'));
      await userEvent.click(screen.getByRole('button', { name: 'Make parent' }));
      expect(screen.getByRole('region', { name: 'mace' })).toBeTruthy();
    });

    it('leaves a word in a collapsed group out of a selection of several', async () => {
      await openWords();
      const store = useVocabularyStore.getState();
      act(() => {
        store.setState(['en:clove', 'en:mace'], 'learning');
        store.groupWith('en:mace', 'en:clove');
      });
      await userEvent.click(filterChip(/^Learning/));
      const group = screen.getByText('clove', { selector: 'bdi' });
      // Tab still reaches the words outside the group.
      expect(row('spice').tabIndex).toBe(0);
      const pressed = () =>
        within(screen.getByRole('list', { name: 'Words' }))
          .queryAllByRole('button', { pressed: true })
          .map((b) => b.getAttribute('aria-label'));
      await userEvent.click(group);
      await userEvent.click(row('mace'));
      await userEvent.click(row('spice'), { modifiers: ['ControlOrMeta'] });
      expect(pressed()).toEqual(['mace', 'spice']);
      await userEvent.click(row('mace'));
      await userEvent.click(group);
      await userEvent.click(row('spice'), { modifiers: ['ControlOrMeta'] });
      expect(screen.getByRole('region', { name: 'spice' })).toBeTruthy();
      expect(pressed()).toEqual(['spice']);
    });

    it('removes one word on a double-click', async () => {
      await openWords();
      await userEvent.click(row('clove'));
      await userEvent.dblClick(screen.getByRole('button', { name: 'Delete' }));
      const list = within(screen.getByRole('list', { name: 'Words' }));
      expect(list.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
        'ginger',
        'mace',
        'spice',
      ]);
    });
  });

  // 640-760px is where the box used to keep its fixed 760px desktop width.
  for (const width of [390, 640, 666, 720, 1100]) {
    it(`keeps the window inside a ${width}px screen`, async () => {
      const rect = (await openWindow(width)).getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(width);
    });
  }

  it('groups saved words on a phone and allows only the parent to edit the hint', async () => {
    await openWindow(390);
    act(() => {
      const store = useVocabularyStore.getState();
      store.importWords([
        { word: 'run', lang: 'en', state: 'learning', hint: 'move quickly' },
        { word: 'ran', lang: 'en', state: 'learning' },
      ]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'ran' }));
    const detail = within(screen.getByRole('region', { name: 'ran' }));
    const click = (name: string | RegExp) => fireEvent.click(detail.getByRole('button', { name }));
    click('Group with…');
    click(/^run /);
    click('Group words');
    expect(detail.getByText('move quickly')).toBeTruthy();
    expect(detail.queryByText('Edit Hint')).toBeNull();
    click('Make parent');
    expect(detail.getByText('Edit Hint')).toBeTruthy();
    click('Ungroup');
    expect(detail.getByText('move quickly')).toBeTruthy();
  });

  it('finds a word to group with as it is printed, one without its parent too', async () => {
    await openWindow(390);
    act(() => {
      const store = useVocabularyStore.getState();
      for (const word of ['l’homme', 'hommes', 'femme']) store.ensureEntry(word, 'fr');
      // An older app deletes a word without moving the ones in its group.
      const { entries } = useVocabularyStore.getState();
      useVocabularyStore.setState({
        entries: {
          ...entries,
          "fr:l'homme": { ...entries["fr:l'homme"]!, group: { parent: 'fr:homme', at: 1 } },
        },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'hommes' }));
    const detail = within(screen.getByRole('region', { name: 'hommes' }));
    fireEvent.click(detail.getByRole('button', { name: 'Group with…' }));
    fireEvent.change(detail.getByRole('searchbox'), { target: { value: 'l’hom' } });
    expect(detail.getByRole('button', { name: 'l’homme' })).toBeTruthy();
    expect(detail.queryByRole('button', { name: 'femme' })).toBeNull();
  });

  it('offers the words that can take over with the hint they share now', async () => {
    await openWindow(390);
    act(() => {
      const store = useVocabularyStore.getState();
      store.importWords(
        ['sing', 'sang', 'sung'].map((word) => ({ word, lang: 'en', state: 'learning' as const })),
      );
      store.setHint('en:sing', 'old hint');
      store.groupWith('en:sang', 'en:sing');
      store.groupWith('en:sung', 'en:sing');
      store.setHint('en:sing', 'new hint');
    });
    fireEvent.click(screen.getByRole('button', { name: 'sing' }));
    const detail = within(screen.getByRole('region', { name: 'sing' }));
    fireEvent.click(detail.getByRole('button', { name: 'Ungroup' }));
    expect(detail.getByRole('button', { name: /^sang/ }).textContent).toBe('sangnew hint');
    const confirm = detail.getByRole('button', { name: 'Confirm' });
    expect(Number(getComputedStyle(confirm).opacity)).toBeLessThan(1);
    fireEvent.click(detail.getByRole('button', { name: /^sang/ }));
    await expect.poll(() => getComputedStyle(confirm).opacity).toBe('1');
  });

  it('shows a grouped word that a search under Learning finds', async () => {
    await openWindow(1024);
    act(() => {
      const store = useVocabularyStore.getState();
      store.importWords([
        { word: 'go', lang: 'en', state: 'learning', hint: 'move' },
        { word: 'went', lang: 'en', state: 'learning' },
      ]);
      store.groupWith('en:went', 'en:go');
    });
    const filters = within(screen.getByRole('group', { name: 'Filter' }));
    fireEvent.click(filters.getByRole('button', { name: /^Learning/ }));
    const went = () => screen.queryByRole('button', { name: 'went' });
    expect(screen.getByText('(+1)', { exact: false })).toBeTruthy();
    expect(went()?.checkVisibility()).toBeFalsy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'went' },
    });
    expect(went()!.checkVisibility()).toBe(true);
  });

  it('gives the phone header buttons a big enough tap target', async () => {
    await openWindow(390);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'sp' },
    });
    expect(size(screen.getByRole('button', { name: 'Clear' }))).toBeGreaterThanOrEqual(32);
    fireEvent.click(screen.getByRole('button', { name: 'spice' }));
    // Back navigates away and Delete isn't undoable: 44px (DESIGN.md hit targets).
    for (const name of ['Back', 'Look up', 'Delete']) {
      expect(size(screen.getByRole('button', { name })), name).toBeGreaterThanOrEqual(44);
    }
  });

  it('keeps the word list visible when a source book has a long unbroken title', async () => {
    await openWindow(800, 'Academialacabrada'.repeat(15));
    const list = screen.getByRole('list', { name: 'Words' });
    const width = list.getBoundingClientRect().width;
    fireEvent.click(screen.getByRole('button', { name: 'spice' }));
    expect(list.getBoundingClientRect().width).toBeCloseTo(width, 0);
  });

  // An Arabic date is written with right-to-left marks between its numbers. In one
  // run with an English title it was split around it: "2026/12/Wonder One · 10".
  it('keeps the book and the date apart in an Arabic UI', async () => {
    document.documentElement.dir = 'rtl';
    localStorage.setItem('i18nextLng', 'ar-u-nu-arab');
    await openWindow(1100, 'Wonder One');
    const sourceLines = () =>
      screen.getAllByText(
        (_, el) => el!.tagName === 'SPAN' && /^Wonder One · /.test(el!.textContent!),
      );
    // Which side of the dot each letter and digit of the line is on.
    const sides = (line: HTMLElement) => {
      const lefts: { ch: string; left: number }[] = [];
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        for (let i = 0; i < node.length; i++) {
          if (!/[\p{L}\p{N}·]/u.test(node.data[i]!)) continue;
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          lefts.push({ ch: node.data[i]!, left: range.getBoundingClientRect().left });
        }
      }
      const dot = lefts.findIndex(({ ch }) => ch === '·');
      const side = ({ left }: { left: number }) => (left < lefts[dot]!.left ? 'left' : 'right');
      return { book: lefts.slice(0, dot).map(side), date: lefts.slice(dot + 1).map(side) };
    };

    fireEvent.click(screen.getByRole('button', { name: /^spice/ }));
    // The list's row and the sentence's source.
    expect(sourceLines()).toHaveLength(2);
    for (const line of sourceLines()) {
      const { book, date } = sides(line);
      expect(new Set(book)).toEqual(new Set(['left']));
      expect(new Set(date)).toEqual(new Set(['right']));
    }
  });

  for (const rtl of [false, true]) {
    it(`moves through the language tabs with the arrow keys, RTL ${rtl}`, async () => {
      if (rtl) document.documentElement.dir = 'rtl';
      await page.viewport(390, 800);
      const word = (lang: string, key: string) => ({
        id: `${lang}:${key}`,
        lang,
        key,
        word: key,
        state: 'none' as const,
        occurrences: [],
        createdAt: 1,
        modifiedAt: 1,
        deletedAt: null,
      });
      useVocabularyStore.setState({
        entries: { 'en:spice': word('en', 'spice'), 'de:haus': word('de', 'haus') },
        loaded: true,
      });
      render(<VocabularyDialog />);
      act(() => setVocabularyDialogVisible(true));
      const group = await screen.findByRole('group', { name: 'Language' });
      const tabs = within(group).getAllByRole('button');
      expect(tabs.map((t) => t.textContent)).toEqual(['All2', 'English1', 'German1']);
      const [next, back] = rtl ? ['{ArrowLeft}', '{ArrowRight}'] : ['{ArrowRight}', '{ArrowLeft}'];
      tabs[0]!.focus();
      await userEvent.keyboard(next);
      expect(document.activeElement).toBe(tabs[1]);
      expect(tabs[1]!.getAttribute('aria-pressed')).toBe('true');
      await userEvent.keyboard(next);
      await userEvent.keyboard(next);
      // The last tab stays put.
      expect(document.activeElement).toBe(tabs[2]);
      expect(tabs[2]!.getAttribute('aria-pressed')).toBe('true');
      await userEvent.keyboard(back);
      expect(document.activeElement).toBe(tabs[1]);
      expect(tabs[1]!.getAttribute('aria-pressed')).toBe('true');
    });
  }

  for (const eink of [false, true]) {
    it(`shows keyboard focus on the search field and book chip, e-ink ${eink}`, async () => {
      document.documentElement.dataset['eink'] = String(eink);
      await openWindow(390);
      const search = screen.getByRole('searchbox', { name: 'Search' });
      const book = screen.getByRole('combobox', { name: 'Book' });
      const look = (el: HTMLElement) => {
        const s = getComputedStyle(el.parentElement!);
        return `${s.boxShadow}|${s.backgroundColor}|${s.outlineStyle}`;
      };
      const idle = [look(search), look(book)];
      search.focus();
      await userEvent.keyboard('{Tab}');
      // Tab from the search field reaches the book chip after the chips.
      while (document.activeElement !== book) await userEvent.keyboard('{Tab}');
      expect(look(book)).not.toBe(idle[1]);
      await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
      while (document.activeElement !== search) {
        await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
      }
      expect(look(search)).not.toBe(idle[0]);
    });
  }
});
