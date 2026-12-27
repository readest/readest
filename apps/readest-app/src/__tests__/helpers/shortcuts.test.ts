// @vitest-environment happy-dom
import { beforeEach, describe, it, expect, vi } from 'vitest';

const getModule = async () => {
  return await import('../../helpers/shortcuts');
};

const getDefaults = async () => {
  const mod = await getModule();
  return mod.loadShortcuts();
};

beforeEach(() => {
  localStorage.clear();
});

describe('Shortcut entry structure', () => {
  it('each shortcut entry has keys, description, and section', async () => {
    const shortcuts = await getDefaults();
    for (const [name, entry] of Object.entries(shortcuts)) {
      expect(entry, `${name} should have keys array`).toHaveProperty('keys');
      expect(Array.isArray(entry.keys), `${name}.keys should be an array`).toBe(true);
      expect(entry, `${name} should have description`).toHaveProperty('description');
      expect(typeof entry.description, `${name}.description should be a string`).toBe('string');
      expect(entry, `${name} should have section`).toHaveProperty('section');
    }
  });
});

describe('TTS play/pause shortcut', () => {
  it('should have onTTSPlayPause shortcut with space', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onTTSPlayPause.keys).toEqual([' ']);
  });

  it('should also have space in onGoRight as fallback', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onGoRight.keys).toContain(' ');
  });
});

describe('TTS navigation shortcuts', () => {
  it('should have onTTSGoNextSentence shortcut with ctrl+] and cmd+]', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onTTSGoNextSentence.keys).toEqual(['ctrl+]', 'cmd+]']);
  });

  it('should have onTTSGoPreviousSentence shortcut with ctrl+[ and cmd+[', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onTTSGoPreviousSentence.keys).toEqual(['ctrl+[', 'cmd+[']);
  });

  it('should have onTTSGoNextParagraph shortcut with ctrl+shift+} and cmd+shift+}', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onTTSGoNextParagraph.keys).toEqual(['ctrl+shift+}', 'cmd+shift+}']);
  });

  it('should have onTTSGoPreviousParagraph shortcut with ctrl+shift+{ and cmd+shift+{', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onTTSGoPreviousParagraph.keys).toEqual(['ctrl+shift+{', 'cmd+shift+{']);
  });
});

describe('Book start/end shortcuts (#5660)', () => {
  it('binds Home to the start of the book and End to the end of the book', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onGoBookStart.keys).toEqual(['Home']);
    expect(shortcuts.onGoBookEnd.keys).toEqual(['End']);
  });

  it('lists both under Navigation so they show up in the shortcuts help', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onGoBookStart.section).toBe('Navigation');
    expect(shortcuts.onGoBookEnd.section).toBe('Navigation');
  });
});

describe('Proofread selection shortcut (#4717)', () => {
  it('binds alt+p alongside ctrl+p/cmd+p so it avoids the print conflict', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onProofreadSelection.keys).toContain('alt+p');
    expect(shortcuts.onProofreadSelection.keys).toEqual(['ctrl+p', 'cmd+p', 'alt+p']);
  });
});

describe('Translated text shortcuts (#8535)', () => {
  it('binds Shift+T and Alt/Opt+Shift+Up/Down', async () => {
    const { matchesShortcut } = await import('../../utils/shortcutKeys');
    const shortcuts = await getDefaults();
    const press = (key: string, mods: { alt?: boolean; shift?: boolean } = {}) => ({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: !!mods.alt,
      shiftKey: !!mods.shift,
    });
    const actionsFor = (event: ReturnType<typeof press>) =>
      Object.entries(shortcuts)
        .filter(([, entry]) => matchesShortcut(event, entry.keys))
        .map(([action]) => action);
    expect(actionsFor(press('T', { shift: true }))).toEqual(['onToggleEmbeddedTranslation']);
    expect(actionsFor(press('ArrowUp', { alt: true, shift: true }))).toEqual([
      'onIncreaseTranslationOpacity',
    ]);
    expect(actionsFor(press('ArrowDown', { alt: true, shift: true }))).toEqual([
      'onDecreaseTranslationOpacity',
    ]);
  });
});

describe('No identical keybinding lists across actions (#3675)', () => {
  // Pre-existing pairs where two actions intentionally share the exact
  // same key list — both handlers guard on runtime context.
  // TODO: consider giving these distinct bindings to avoid the same
  // class of bug as #3675.
  const KNOWN_PAIRS: ReadonlySet<string> = new Set([
    'onSearchSelection,onShowSearchBar', // ctrl+f / cmd+f
    // n: Next Match only while a vim find is live; listed ahead of Toggle
    // Notebook in one shortcut listener and falls through otherwise (#7281).
    'onToggleNotebook,onVimNextMatch',
  ]);

  it('should not have two actions with exactly the same key list', async () => {
    const shortcuts = await getDefaults();
    const keyListToActions = new Map<string, string[]>();
    for (const [name, entry] of Object.entries(shortcuts)) {
      // Unbound actions share no key.
      if (entry.keys.length === 0) continue;
      const id = [...entry.keys].sort().join(',').toLowerCase();
      const actions = keyListToActions.get(id) ?? [];
      actions.push(name);
      keyListToActions.set(id, actions);
    }
    const duplicates: string[] = [];
    for (const [keys, actions] of keyListToActions) {
      if (actions.length > 1) {
        const pairId = [...actions].sort().join(',');
        if (!KNOWN_PAIRS.has(pairId)) {
          duplicates.push(`[${keys}] is shared by: ${actions.join(', ')}`);
        }
      }
    }
    expect(
      duplicates,
      `Actions with identical keybinding lists:\n${duplicates.join('\n')}`,
    ).toEqual([]);
  });
});

describe('getShortcutsForDisplay', () => {
  it('returns sections in the correct order', async () => {
    const mod = await getModule();
    const result = mod.getShortcutsForDisplay(true);
    const sectionNames = result.map((s) => s.section);
    expect(sectionNames).toEqual([
      'General',
      'Navigation',
      'Text to Speech',
      'Selection',
      'Zoom',
      'Window',
      'Notes',
    ]);
  });

  it('assigns every action to a visible section', async () => {
    const mod = await getModule();
    const shortcuts = mod.loadShortcuts();
    const hiddenEntries = Object.values(shortcuts).filter((e) => e.section === '');
    expect(hiddenEntries).toEqual([]);
  });

  it('each item has a description and non-empty keys', async () => {
    const mod = await getModule();
    const result = mod.getShortcutsForDisplay(false);
    for (const section of result) {
      for (const item of section.items) {
        expect(item.description.length).toBeGreaterThan(0);
        expect(item.keys.length).toBeGreaterThan(0);
      }
    }
  });

  it('on Mac, returns cmd-prefixed keys for onShowSearchBar', async () => {
    const mod = await getModule();
    const result = mod.getShortcutsForDisplay(true);
    const general = result.find((s) => s.section === 'General');
    const searchItem = general?.items.find((i) =>
      i.keys.some((k) => k.includes('cmd') || k.includes('f')),
    );
    expect(searchItem).toBeDefined();
    expect(searchItem!.keys.some((k) => k.includes('cmd'))).toBe(true);
    expect(searchItem!.keys.some((k) => k.includes('ctrl'))).toBe(false);
  });

  it('on non-Mac, returns ctrl-prefixed keys for onShowSearchBar', async () => {
    const mod = await getModule();
    const result = mod.getShortcutsForDisplay(false);
    const general = result.find((s) => s.section === 'General');
    const searchItem = general?.items.find((i) =>
      i.keys.some((k) => k.includes('ctrl') || k.includes('f')),
    );
    expect(searchItem).toBeDefined();
    expect(searchItem!.keys.some((k) => k.includes('ctrl'))).toBe(true);
    expect(searchItem!.keys.some((k) => k.includes('cmd'))).toBe(false);
  });
});

describe('shortcut customization', () => {
  it('loads, reassigns, resets, persists, and notifies safely', async () => {
    localStorage.setItem('customShortcuts', '{not-json');
    const mod = await getModule();
    const initial = mod.loadShortcuts();
    expect(initial.onToggleSideBar.keys).toEqual(['s']);

    const listener = vi.fn();
    window.addEventListener('shortcutUpdate', listener);

    const removed = mod.removeShortcutBinding(initial, 'onToggleNotebook', 'n', false);
    const updated = mod.addShortcutBinding(removed, 'onToggleNotebook', 's', false);
    mod.saveShortcuts(updated);

    expect(initial.onToggleSideBar.keys).toEqual(['s']);
    expect(updated.onToggleSideBar.keys).toEqual([]);
    expect(updated.onToggleNotebook.keys).toEqual(['s']);
    expect(JSON.parse(localStorage.getItem('customShortcuts')!)).toEqual({
      onToggleSideBar: [],
      onToggleNotebook: ['s'],
    });
    expect(listener).toHaveBeenCalledOnce();

    const reset = mod.resetShortcutBinding(updated, 'onToggleSideBar');
    expect(reset.onToggleSideBar.keys).toEqual(['s']);
    expect(reset.onToggleNotebook.keys).toEqual([]);

    window.removeEventListener('shortcutUpdate', listener);
  });

  it('keeps several bindings per action (#6600)', async () => {
    const mod = await getModule();
    const initial = mod.loadShortcuts();

    const added = mod.addShortcutBinding(initial, 'onToggleNotebook', 'shift+n', false);
    expect(added.onToggleNotebook.keys).toEqual(['n', 'shift+n']);

    const replaced = mod.addShortcutBinding(added, 'onToggleNotebook', 'm', false, 'n');
    expect(replaced.onToggleNotebook.keys).toEqual(['m', 'shift+n']);

    // Adding a binding the action already has does not duplicate it.
    expect(
      mod.addShortcutBinding(replaced, 'onToggleNotebook', 'M', false).onToggleNotebook.keys,
    ).toEqual(['m', 'shift+n']);

    const removed = mod.removeShortcutBinding(replaced, 'onToggleNotebook', 'm', false);
    expect(removed.onToggleNotebook.keys).toEqual(['shift+n']);

    mod.saveShortcuts(removed);
    expect(mod.loadShortcuts().onToggleNotebook.keys).toEqual(['shift+n']);
  });

  it('only takes the added binding away from other actions', async () => {
    const mod = await getModule();
    const initial = mod.loadShortcuts();
    // Search in Book and Search Selection share Ctrl+F by default.
    const updated = mod.addShortcutBinding(initial, 'onShowSearchBar', 's', false);
    expect(updated.onShowSearchBar.keys).toEqual(['ctrl+f', 's']);
    expect(updated.onSearchSelection.keys).toEqual(['ctrl+f', 'cmd+f']);
    expect(updated.onToggleSideBar.keys).toEqual([]);
  });

  it('shows every recorded binding of a customized action on macOS', async () => {
    const mod = await getModule();
    const updated = mod.addShortcutBinding(
      mod.loadShortcuts(),
      'onOpenCommandPalette',
      'ctrl+k',
      true,
    );
    expect(updated.onOpenCommandPalette.keys).toEqual(['cmd+shift+p', 'ctrl+k']);
    expect(mod.getVisibleShortcutKeys(updated, 'onOpenCommandPalette', true)).toEqual([
      'cmd+shift+p',
      'ctrl+k',
    ]);
    mod.saveShortcuts(updated);
    const general = mod.getShortcutsForDisplay(true).find((s) => s.section === 'General')!;
    expect(general.items.find((i) => i.description === 'Open Command Palette')!.keys).toEqual([
      'cmd+shift+p',
      'ctrl+k',
    ]);
  });

  it('drops the hidden platform variants of an edited action', async () => {
    const mod = await getModule();
    const initial = mod.loadShortcuts();
    // On Windows/Linux only Ctrl+F is shown; removing it must not surface cmd+f,
    // which the display falls back to (and labels "Ctrl+F") when nothing else is left.
    expect(
      mod.removeShortcutBinding(initial, 'onShowSearchBar', 'ctrl+f', false).onShowSearchBar.keys,
    ).toEqual([]);
    expect(
      mod.removeShortcutBinding(initial, 'onShowSearchBar', 'cmd+f', true).onShowSearchBar.keys,
    ).toEqual([]);
    // The same holds for an action that loses its binding to another one.
    expect(
      mod.addShortcutBinding(initial, 'onToggleNotebook', 'ctrl+f', false).onShowSearchBar.keys,
    ).toEqual([]);
  });
});

describe('Default bindings that always fire', () => {
  // useBookShortcuts registers one action map, and useShortcuts stops at the
  // first action whose handler does not return `false`. Actions listed here
  // never decline, so a binding claimed by an earlier one can never reach a
  // later one — the Shortcuts settings page would advertise a dead key.
  // Order mirrors the useShortcuts({...}) call in useBookShortcuts.ts.
  const ALWAYS_FIRING_IN_ORDER = [
    'onSwitchSideBar',
    'onToggleSideBar',
    'onToggleNotebook',
    'onToggleScrollMode',
    'onToggleBookmark',
    'onStartRSVP',
    'onToggleAutoScroll',
    'onOpenFontLayoutSettings',
    'onShowSearchBar',
    'onToggleTTS',
    'onTTSGoNextSentence',
    'onTTSGoPreviousSentence',
    'onTTSGoNextParagraph',
    'onTTSGoPreviousParagraph',
    'onTTSHighlightSentence',
    'onTTSHighlightParagraph',
    'onReloadPage',
    'onGoLeft',
    'onGoRight',
    'onGoPrev',
    'onGoNext',
    'onGoHalfPageDown',
    'onGoHalfPageUp',
    'onGoPrevSection',
    'onGoNextSection',
    'onGoLeftSection',
    'onGoRightSection',
    'onGoBookStart',
    'onGoBookEnd',
    'onGoBack',
    'onGoForward',
    'onZoomIn',
    'onZoomOut',
    'onResetZoom',
    'onToggleEmbeddedTranslation',
    'onIncreaseTranslationOpacity',
    'onDecreaseTranslationOpacity',
  ] as const;

  it('no action shadows a later one', async () => {
    const { normalizeShortcut } = await import('../../utils/shortcutKeys');
    const shortcuts = await getDefaults();
    const claimedBy = new Map<string, string>();
    const shadowed: string[] = [];
    for (const action of ALWAYS_FIRING_IN_ORDER) {
      for (const key of shortcuts[action].keys) {
        const normalized = normalizeShortcut(key);
        const owner = claimedBy.get(normalized);
        // Within one action, `alt+X`/`opt+X` are deliberate platform aliases
        // that normalize to the same binding — only cross-action collisions
        // shadow anything.
        if (owner && owner !== action) {
          shadowed.push(`${action} '${key}' is already claimed by ${owner}`);
        } else if (!owner) {
          claimedBy.set(normalized, action);
        }
      }
    }
    expect(shadowed).toEqual([]);
  });
});

describe('One-page turn bindings (#9705)', () => {
  it('shares Shift+Left/Right with Previous and Next Page, which get them when it declines', async () => {
    const shortcuts = await getDefaults();
    expect(shortcuts.onGoNextOnePage.keys).toEqual(['shift+ArrowRight']);
    expect(shortcuts.onGoPrevOnePage.keys).toEqual(['shift+ArrowLeft']);
    expect(shortcuts.onGoNext.keys).toContain('shift+ArrowRight');
    expect(shortcuts.onGoPrev.keys).toContain('shift+ArrowLeft');
  });

  it('leaves a key the user gave to another action before these existed', async () => {
    const mod = await getModule();
    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({
        onZoomIn: ['ctrl+=', 'shift+ArrowRight'],
        onGoNext: ['shift+ArrowDown', 'PageDown'],
      }),
    );
    const shortcuts = mod.loadShortcuts();
    expect(shortcuts.onZoomIn.keys).toContain('shift+ArrowRight');
    expect(shortcuts.onGoNextOnePage.keys).toEqual([]);
    expect(shortcuts.onGoPrevOnePage.keys).toEqual(['shift+ArrowLeft']);
  });

  it('keeps a default shared with a customized action', async () => {
    const mod = await getModule();
    localStorage.setItem(
      'customShortcuts',
      JSON.stringify({ onGoNext: ['shift+ArrowRight', 'PageDown', 'x'] }),
    );
    expect(mod.loadShortcuts().onGoNextOnePage.keys).toEqual(['shift+ArrowRight']);
  });
});

describe('macOS command bindings', () => {
  it('offers a cmd variant wherever a ctrl-only binding would be shown on Mac', async () => {
    const { filterPlatformKeys } = await import('../../utils/shortcutKeys');
    const shortcuts = await getDefaults();
    const ctrlOnlyOnMac: string[] = [];
    for (const [action, entry] of Object.entries(shortcuts)) {
      const macKeys = filterPlatformKeys(entry.keys, true);
      if (macKeys.length && macKeys.every((key) => /(^|\+)ctrl\+/.test(key.toLowerCase()))) {
        ctrlOnlyOnMac.push(action);
      }
    }
    expect(ctrlOnlyOnMac).toEqual([]);
  });
});
