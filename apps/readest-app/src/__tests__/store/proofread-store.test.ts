// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';
import type { BookSearchConfig, ViewSettings, ProofreadRule } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

// ---------------------------------------------------------------------------
// vi.hoisted — values available inside vi.mock factories
// ---------------------------------------------------------------------------
const {
  mockViewSettingsMap,
  mockSaveConfig,
  mockSaveSettings,
  mockGlobalViewSettingsHolder,
  uidHolder,
} = vi.hoisted(() => ({
  mockViewSettingsMap: {} as Record<string, ViewSettings | null>,
  mockSaveConfig: vi.fn().mockResolvedValue(undefined),
  mockSaveSettings: vi.fn().mockResolvedValue(undefined),
  mockGlobalViewSettingsHolder: { current: {} as ViewSettings },
  uidHolder: { counter: 0 },
}));

// ---------------------------------------------------------------------------
// Mock peer stores
// ---------------------------------------------------------------------------

vi.mock('@/store/readerStore', async () => {
  const { create } = await import('zustand');
  return {
    useReaderStore: create(() => ({
      viewStates: {},
      bookKeys: [],
      getView: () => null,
      getViewState: () => ({ isPrimary: true }),
      getViewSettings: (bookKey: string) => mockViewSettingsMap[bookKey] ?? null,
      setViewSettings: vi.fn(
        (bookKey: string, vs: ViewSettings) => (mockViewSettingsMap[bookKey] = vs),
      ),
    })),
  };
});

vi.mock('@/store/settingsStore', async () => {
  const { create } = await import('zustand');

  const store = create(() => ({
    settings: {} as SystemSettings,
    setSettings: vi.fn(),
    saveSettings: mockSaveSettings,
  }));

  // Dynamic getter so tests can mutate mockGlobalViewSettingsHolder between calls
  const origGetState = store.getState.bind(store);
  store.getState = () => {
    const s = origGetState();
    return {
      ...s,
      settings: {
        ...s.settings,
        globalViewSettings: mockGlobalViewSettingsHolder.current,
      },
    };
  };

  return { useSettingsStore: store };
});

vi.mock('@/store/bookDataStore', async () => {
  const { create } = await import('zustand');
  return {
    useBookDataStore: create(() => ({
      getConfig: vi.fn(() => ({ viewSettings: {} })),
      saveConfig: mockSaveConfig,
    })),
  };
});

// Mock uniqueId to produce predictable IDs
vi.mock('@/utils/misc', () => ({
  uniqueId: () => `uid-${++uidHolder.counter}`,
}));

// Transitive imports needed by readerStore's module
vi.mock('@/services/nav', () => ({ updateToc: vi.fn() }));
vi.mock('@/utils/book', () => ({
  formatTitle: vi.fn((t: string) => t),
  getMetadataHash: vi.fn(() => 'hash'),
  getPrimaryLanguage: vi.fn(() => 'en'),
}));
vi.mock('@/utils/path', () => ({ getBaseFilename: vi.fn((n: string) => n) }));
vi.mock('@/services/constants', () => ({ SUPPORTED_LANGNAMES: {} }));
vi.mock('@/libs/document', () => ({ DocumentLoader: vi.fn() }));
vi.mock('@/store/libraryStore', async () => {
  const { create } = await import('zustand');
  return {
    useLibraryStore: create(() => ({
      library: [],
      setLibrary: vi.fn(),
    })),
  };
});

// ---------------------------------------------------------------------------
// Import under test (after mocks are registered)
// ---------------------------------------------------------------------------

import { useProofreadStore, validateReplacementRulePattern } from '@/store/proofreadStore';
import { deserializeConfig } from '@/utils/serializer';

const envConfig = {
  getAppService: vi.fn(),
} as unknown as import('@/services/environment').EnvConfigType;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRule(overrides: Partial<ProofreadRule> = {}): ProofreadRule {
  return {
    id: 'r1',
    scope: 'book',
    pattern: 'foo',
    replacement: 'bar',
    isRegex: false,
    enabled: true,
    caseSensitive: true,
    order: 1000,
    wholeWord: true,
    onlyForTTS: false,
    ...overrides,
  };
}

function emptyViewSettings(overrides: Partial<ViewSettings> = {}): ViewSettings {
  return { proofreadRules: [], ...overrides } as ViewSettings;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('proofreadStore', () => {
  beforeEach(() => {
    uidHolder.counter = 0;
    Object.keys(mockViewSettingsMap).forEach((k) => delete mockViewSettingsMap[k]);
    mockGlobalViewSettingsHolder.current = emptyViewSettings();
    mockSaveConfig.mockClear();
    mockSaveSettings.mockClear();
  });

  // -----------------------------------------------------------------------
  // validateReplacementRulePattern
  // -----------------------------------------------------------------------
  describe('validateReplacementRulePattern', () => {
    test('empty pattern is invalid', () => {
      const result = validateReplacementRulePattern('', false);
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Pattern cannot be empty');
    });

    test('whitespace-only pattern is invalid', () => {
      const result = validateReplacementRulePattern('   ', false);
      expect(result.valid).toBe(false);
    });

    test('valid plain text pattern', () => {
      const result = validateReplacementRulePattern('hello', false);
      expect(result.valid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    test('valid regex pattern', () => {
      const result = validateReplacementRulePattern('^foo\\d+$', true);
      expect(result.valid).toBe(true);
    });

    test('invalid regex returns error message', () => {
      const result = validateReplacementRulePattern('[invalid(', true);
      expect(result.valid).toBe(false);
      expect(result.error).toBeDefined();
      expect(typeof result.error).toBe('string');
      expect(result.error!.length).toBeGreaterThan(0);
    });

    test('special regex characters in plain text mode are valid', () => {
      const result = validateReplacementRulePattern('[foo(bar', false);
      expect(result.valid).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // addRule – book scope
  // -----------------------------------------------------------------------
  describe('addRule (book scope)', () => {
    test('creates rule with correct defaults', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings();

      const rule = await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'book',
        pattern: 'teh',
        replacement: 'the',
      });

      // Book rules now carry a stable content-derived id (not a random uid)
      // so the same rule made on two devices dedupes on sync.
      expect(rule.id).toBeTruthy();
      expect(rule.id).not.toBe('uid-1');
      expect(rule.scope).toBe('book');
      expect(rule.pattern).toBe('teh');
      expect(rule.replacement).toBe('the');
      expect(rule.isRegex).toBe(false);
      expect(rule.enabled).toBe(true);
      expect(rule.caseSensitive).toBe(true);
      expect(rule.order).toBe(1000);
      expect(rule.wholeWord).toBe(true);
      expect(rule.onlyForTTS).toBe(false);
    });

    test('handles all optional fields', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings();

      const rule = await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'book',
        pattern: 'foo',
        replacement: 'bar',
        cfi: 'epubcfi(/6/4)',
        sectionHref: 'ch1.xhtml',
        isRegex: true,
        enabled: false,
        caseSensitive: false,
        order: 5,
        wholeWord: false,
        onlyForTTS: true,
      });

      expect(rule.cfi).toBe('epubcfi(/6/4)');
      expect(rule.sectionHref).toBe('ch1.xhtml');
      expect(rule.isRegex).toBe(true);
      expect(rule.enabled).toBe(false);
      expect(rule.caseSensitive).toBe(false);
      expect(rule.order).toBe(5);
      expect(rule.wholeWord).toBe(false);
      expect(rule.onlyForTTS).toBe(true);
    });

    test('persists via saveConfig', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings();

      await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'book',
        pattern: 'x',
        replacement: 'y',
      });

      expect(mockSaveConfig).toHaveBeenCalledTimes(1);
    });

    test('derives a stable content id (same pattern/scope/isRegex on two devices)', async () => {
      mockViewSettingsMap['bookA'] = emptyViewSettings();
      mockViewSettingsMap['bookB'] = emptyViewSettings();

      const a = await useProofreadStore.getState().addRule(envConfig, 'bookA', {
        scope: 'book',
        pattern: 'teh',
        replacement: 'the',
      });
      // Different replacement, same pattern — identity ignores replacement.
      const b = await useProofreadStore.getState().addRule(envConfig, 'bookB', {
        scope: 'book',
        pattern: 'teh',
        replacement: 'THE',
      });

      expect(a.id).toBe(b.id);
    });
  });

  // -----------------------------------------------------------------------
  // addRule – library (global) scope
  // -----------------------------------------------------------------------
  describe('addRule (library / global scope)', () => {
    test('creates global rule and saves settings', async () => {
      const rule = await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'library',
        pattern: 'teh',
        replacement: 'the',
      });

      expect(rule.scope).toBe('library');
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });
  });

  test.each([
    'book',
    'library',
  ] as const)('adding the same %s rule again takes over match case and whole word', async (scope) => {
    const old = makeRule({ id: 'old', scope, pattern: 'rn' });
    mockViewSettingsMap['book1'] = emptyViewSettings({
      proofreadRules: scope === 'book' ? [old] : [],
    });
    mockGlobalViewSettingsHolder.current = emptyViewSettings({
      proofreadRules: scope === 'library' ? [old] : [],
    });

    const options = { replacement: 'm', wholeWord: false, caseSensitive: false };
    await useProofreadStore
      .getState()
      .addRule(envConfig, 'book1', { scope, pattern: 'rn', ...options });

    const rules = useProofreadStore.getState().getMergedRules('book1');
    expect(rules).toEqual([expect.objectContaining({ id: 'old', scope, ...options })]);
  });

  // -----------------------------------------------------------------------
  // addRule – selection scope
  // -----------------------------------------------------------------------
  describe('addRule (selection scope)', () => {
    test('always adds new rule even with duplicate pattern', async () => {
      const existingRule = makeRule({ id: 'existing', scope: 'selection', pattern: 'dup' });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [existingRule] });

      await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'selection',
        pattern: 'dup',
        replacement: 'new',
      });

      // Both rules should exist
      const rules = mockViewSettingsMap['book1']!.proofreadRules!;
      expect(rules.length).toBe(2);
    });

    test('uses a per-instance unique id (not a content hash)', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings();

      const rule = await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'selection',
        pattern: 'dup',
        replacement: 'new',
      });

      // Selection rules keep the random uniqueId so two selections of the same
      // text are never collapsed.
      expect(rule.id).toBe('uid-1');
    });
  });

  // -----------------------------------------------------------------------
  // updateRule – book scope
  // -----------------------------------------------------------------------
  describe('updateRule (book scope)', () => {
    test('updates specific fields and preserves others', async () => {
      const rule = makeRule({ id: 'r1' });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().updateRule(envConfig, 'book1', 'r1', {
        replacement: 'baz',
        enabled: false,
      });

      const updated = mockViewSettingsMap['book1']!.proofreadRules!.find((r) => r.id === 'r1');
      expect(updated).toBeDefined();
      expect(updated!.replacement).toBe('baz');
      expect(updated!.enabled).toBe(false);
      // Preserved fields
      expect(updated!.pattern).toBe('foo');
      expect(updated!.isRegex).toBe(false);
      expect(updated!.order).toBe(1000);
    });
  });

  // -----------------------------------------------------------------------
  // updateRule – global scope
  // -----------------------------------------------------------------------
  describe('updateRule (library / global scope)', () => {
    test('updates global rule and saves settings', async () => {
      const globalRule = makeRule({ id: 'g1', scope: 'library' });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [globalRule],
      });

      await useProofreadStore.getState().updateRule(envConfig, 'book1', 'g1', {
        scope: 'library',
        replacement: 'updated',
      });

      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });
  });

  // -----------------------------------------------------------------------
  // removeRule – book scope
  // -----------------------------------------------------------------------
  describe('removeRule (book scope)', () => {
    test('tombstones the rule (sets deletedAt) instead of hard-removing it', async () => {
      const rule = makeRule({ id: 'r1' });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'r1');

      // The row is retained with a deletedAt tombstone so the deletion can sync
      // across devices (the per-id config merge would otherwise resurrect it).
      const rules = mockViewSettingsMap['book1']!.proofreadRules!;
      expect(rules.length).toBe(1);
      expect(typeof rules[0]!.deletedAt).toBe('number');
      // Hidden from consumers.
      expect(useProofreadStore.getState().getBookRules('book1')).toEqual([]);
    });

    test('does not tombstone an unmatched rule', async () => {
      const rule = makeRule({ id: 'r1' });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'no-match');

      const rules = mockViewSettingsMap['book1']!.proofreadRules!;
      expect(rules.length).toBe(1);
      expect(rules[0]!.deletedAt ?? null).toBeNull();
    });
  });

  // -----------------------------------------------------------------------
  // CRDT sync fields (updatedAt / deletedAt)
  // -----------------------------------------------------------------------
  describe('CRDT sync fields', () => {
    test('addRule stamps updatedAt', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings();
      const rule = await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'book',
        pattern: 'teh',
        replacement: 'the',
      });
      expect(typeof rule.updatedAt).toBe('number');
      expect(rule.updatedAt!).toBeGreaterThan(0);
    });

    test('updateRule bumps updatedAt', async () => {
      const rule = makeRule({ id: 'r1', updatedAt: 1 });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().updateRule(envConfig, 'book1', 'r1', {
        replacement: 'baz',
      });

      const updated = mockViewSettingsMap['book1']!.proofreadRules!.find((r) => r.id === 'r1');
      expect(updated!.updatedAt!).toBeGreaterThan(1);
    });

    test('getBookRules hides tombstoned rules', () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'a' }), makeRule({ id: 'b', deletedAt: 123 })],
      });
      expect(
        useProofreadStore
          .getState()
          .getBookRules('book1')
          .map((r) => r.id),
      ).toEqual(['a']);
    });

    test('getMergedRules hides tombstoned rules from both stores', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'g', scope: 'library', deletedAt: 9 })],
      });
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'b' })],
      });
      expect(
        useProofreadStore
          .getState()
          .getMergedRules('book1')
          .map((r) => r.id),
      ).toEqual(['b']);
    });

    test('re-adding a tombstoned book pattern creates a fresh live rule', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'old', pattern: 'teh', deletedAt: 999 })],
      });

      await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'book',
        pattern: 'teh',
        replacement: 'the',
      });

      const live = mockViewSettingsMap['book1']!.proofreadRules!.filter((r) => !r.deletedAt);
      expect(live.length).toBe(1);
      expect(live[0]!.pattern).toBe('teh');
    });
  });

  // -----------------------------------------------------------------------
  // removeRule – global scope
  // -----------------------------------------------------------------------
  describe('removeRule (library / global scope)', () => {
    test('removes global rule by id', async () => {
      const globalRule = makeRule({ id: 'g1', scope: 'library' });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [globalRule],
      });

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'g1');

      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });
  });

  // -----------------------------------------------------------------------
  // getGlobalRules / getBookRules
  // -----------------------------------------------------------------------
  describe('getGlobalRules', () => {
    test('returns correct rules from settings store', () => {
      const rules = [makeRule({ id: 'g1', scope: 'library' })];
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: rules });

      const result = useProofreadStore.getState().getGlobalRules();
      expect(result).toEqual(rules);
    });

    test('returns empty array when no rules', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: undefined,
      });

      const result = useProofreadStore.getState().getGlobalRules();
      expect(result).toEqual([]);
    });
  });

  describe('getBookRules', () => {
    test('returns correct rules from reader store', () => {
      const rules = [makeRule({ id: 'b1' })];
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: rules });

      const result = useProofreadStore.getState().getBookRules('book1');
      expect(result).toEqual(rules);
    });

    test('returns empty array when no view settings', () => {
      const result = useProofreadStore.getState().getBookRules('nonexistent');
      expect(result).toEqual([]);
    });

    test('returns empty array when proofreadRules is undefined', () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: undefined });
      const result = useProofreadStore.getState().getBookRules('book1');
      expect(result).toEqual([]);
    });
  });

  // -----------------------------------------------------------------------
  // getMergedRules
  // -----------------------------------------------------------------------
  describe('getMergedRules', () => {
    test('combines global and book rules', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'g1', pattern: 'global', order: 10 })],
      });
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'b1', pattern: 'book', order: 20 })],
      });

      const merged = useProofreadStore.getState().getMergedRules('book1');
      expect(merged.length).toBe(2);
      expect(merged[0]!.id).toBe('g1');
      expect(merged[1]!.id).toBe('b1');
    });

    test('book rules with same id override global', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [
          makeRule({ id: 'shared', pattern: 'global-pattern', replacement: 'global-repl' }),
        ],
      });
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [
          makeRule({ id: 'shared', pattern: 'book-pattern', replacement: 'book-repl' }),
        ],
      });

      const merged = useProofreadStore.getState().getMergedRules('book1');
      expect(merged.length).toBe(1);
      expect(merged[0]!.pattern).toBe('book-pattern');
      expect(merged[0]!.replacement).toBe('book-repl');
    });

    test('sorts by order', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'g1', order: 500 })],
      });
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'b2', order: 100 }), makeRule({ id: 'b3', order: 900 })],
      });

      const merged = useProofreadStore.getState().getMergedRules('book1');
      expect(merged.map((r) => r.id)).toEqual(['b2', 'g1', 'b3']);
    });

    test('handles undefined rules gracefully', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: undefined,
      });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: undefined });

      const merged = useProofreadStore.getState().getMergedRules('book1');
      expect(merged).toEqual([]);
    });

    test('handles missing book viewSettings gracefully', () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'g1' })],
      });

      const merged = useProofreadStore.getState().getMergedRules('nonexistent');
      expect(merged.length).toBe(1);
      expect(merged[0]!.id).toBe('g1');
    });
  });

  // -----------------------------------------------------------------------
  // toggleRule
  // -----------------------------------------------------------------------
  describe('toggleRule', () => {
    test('toggles enabled state of a book rule', async () => {
      const rule = makeRule({ id: 'r1', enabled: true });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().toggleRule(envConfig, 'book1', 'r1');

      const updated = mockViewSettingsMap['book1']!.proofreadRules!.find((r) => r.id === 'r1');
      expect(updated!.enabled).toBe(false);
    });

    test('toggles enabled state of a library rule', async () => {
      // Regression: toggleRule used to omit `scope` from the update patch, so
      // updateRule fell through to the book branch and a library rule (which
      // lives in globalViewSettings) was never touched — the switch looked
      // dead in the rules manager.
      const rule = makeRule({ id: 'g1', scope: 'library', enabled: true });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [] });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().toggleRule(envConfig, 'book1', 'g1');

      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
      const saved = mockSaveSettings.mock.calls[0]![1] as SystemSettings;
      const updated = saved.globalViewSettings.proofreadRules!.find((r) => r.id === 'g1');
      expect(updated!.enabled).toBe(false);
    });

    test('disables a legacy rule that carries no enabled flag', async () => {
      // The list renders `enabled !== false` as on, so an undefined flag must
      // toggle to false — `!undefined` would have re-enabled it instead.
      const rule = makeRule({ id: 'r1' });
      delete (rule as Partial<ProofreadRule>).enabled;
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [rule] });

      await useProofreadStore.getState().toggleRule(envConfig, 'book1', 'r1');

      const updated = mockViewSettingsMap['book1']!.proofreadRules!.find((r) => r.id === 'r1');
      expect(updated!.enabled).toBe(false);
    });

    test('throws when rule not found', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [] });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [] });

      await expect(
        useProofreadStore.getState().toggleRule(envConfig, 'book1', 'no-exist'),
      ).rejects.toThrow('Rule not found: no-exist');
    });
  });

  // -----------------------------------------------------------------------
  // #8448: rules stuck in the library list
  // -----------------------------------------------------------------------
  describe('book and library lists stay apart (#8448)', () => {
    test('adding a book rule leaves the library list alone', async () => {
      const libraryRule = makeRule({ id: 'lib', scope: 'library', pattern: 'and' });
      const global = emptyViewSettings({ proofreadRules: [libraryRule] });
      mockGlobalViewSettingsHolder.current = global;
      // The reader builds a book's view settings the way initViewState does:
      // the global settings under the config that loadBookConfig hydrated.
      const config = deserializeConfig('{}', global, {} as BookSearchConfig);
      mockViewSettingsMap['book1'] = { ...global, ...config.viewSettings } as ViewSettings;

      await useProofreadStore.getState().addRule(envConfig, 'book1', {
        scope: 'book',
        pattern: 'the',
        replacement: 'THE',
      });

      expect(mockGlobalViewSettingsHolder.current.proofreadRules).toEqual([libraryRule]);
      expect(
        useProofreadStore
          .getState()
          .getBookRules('book1')
          .map((r) => r.pattern),
      ).toEqual(['the']);
    });

    // Rules that earlier versions wrote into the library list by mistake keep
    // their book or selection scope, but live in the global settings.
    const strayRule = () => makeRule({ id: 'stray', scope: 'book', pattern: 'the' });
    const savedGlobalRules = () => {
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
      const saved = mockSaveSettings.mock.calls[0]![1] as SystemSettings;
      return saved.globalViewSettings.proofreadRules!;
    };

    test('a book rule stuck in the library list can be deleted', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [strayRule()] });
      mockViewSettingsMap['book1'] = emptyViewSettings();

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'stray');

      expect(savedGlobalRules()).toEqual([]);
    });

    test('a book rule stuck in the library list can be edited', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [strayRule()] });
      mockViewSettingsMap['book1'] = emptyViewSettings();

      await useProofreadStore
        .getState()
        .updateRule(envConfig, 'book1', 'stray', { scope: 'book', replacement: 'THE' });

      expect(savedGlobalRules()[0]!.replacement).toBe('THE');
    });

    test('a book rule stuck in the library list can be turned off', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [strayRule()] });
      mockViewSettingsMap['book1'] = emptyViewSettings();

      await useProofreadStore.getState().toggleRule(envConfig, 'book1', 'stray');

      expect(savedGlobalRules()[0]!.enabled).toBe(false);
    });

    // A book could also save a copy of the library list after it changed, so
    // the same stray rule can be live in both lists.
    test('a stray rule in both lists is deleted from both', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [strayRule()] });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [strayRule()] });

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'stray');

      expect(savedGlobalRules()).toEqual([]);
      expect(useProofreadStore.getState().getBookRules('book1')).toEqual([]);
    });

    test('a stray rule in both lists turns off in both', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [strayRule()] });
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [strayRule()] });

      await useProofreadStore.getState().toggleRule(envConfig, 'book1', 'stray');

      expect(savedGlobalRules()[0]!.enabled).toBe(false);
      expect(mockViewSettingsMap['book1']!.proofreadRules![0]!.enabled).toBe(false);
    });

    test('a stray rule the book already deleted can still be turned off', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [strayRule()] });
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [{ ...strayRule(), deletedAt: 1 }],
      });

      await useProofreadStore.getState().toggleRule(envConfig, 'book1', 'stray');

      expect(savedGlobalRules()[0]!.enabled).toBe(false);
    });

    // A book's view settings are null while its viewer reloads after a rule
    // change. An edit saved then must fail, so the dialog keeps it.
    test('a book rule edit while the book reloads is rejected, not dropped', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [] });
      mockViewSettingsMap['book1'] = null;

      await expect(
        useProofreadStore
          .getState()
          .updateRule(envConfig, 'book1', 'r1', { scope: 'book', replacement: 'x' }),
      ).rejects.toThrow('No viewSettings found for book: book1');
    });

    test('a library rule can still be deleted while the book reloads', async () => {
      const libraryRule = makeRule({ id: 'g1', scope: 'library' });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [libraryRule] });
      mockViewSettingsMap['book1'] = null;

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'g1');

      expect(savedGlobalRules()).toEqual([]);
    });

    test('removing a rule that is in neither list saves nothing', async () => {
      mockGlobalViewSettingsHolder.current = emptyViewSettings({ proofreadRules: [] });
      mockViewSettingsMap['book1'] = emptyViewSettings();

      await useProofreadStore.getState().removeRule(envConfig, 'book1', 'no-match');

      expect(mockSaveSettings).not.toHaveBeenCalled();
      expect(mockSaveConfig).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // reorderRules
  // -----------------------------------------------------------------------
  describe('reorderRules', () => {
    test('reassigns order fields for book-scope rules by position; saves config only', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [
          makeRule({ id: 'a', scope: 'book', order: 1000 }),
          makeRule({ id: 'b', scope: 'book', order: 1000 }),
          makeRule({ id: 'c', scope: 'book', order: 1000 }),
        ],
      });

      await useProofreadStore.getState().reorderRules(envConfig, 'book1', ['c', 'a', 'b']);

      const saved = mockViewSettingsMap['book1']!.proofreadRules!;
      const orderById = Object.fromEntries(saved.map((r) => [r.id, r.order]));
      expect(orderById).toEqual({ c: 0, a: 1, b: 2 });
      expect(mockSaveConfig).toHaveBeenCalledTimes(1);
      expect(mockSaveSettings).not.toHaveBeenCalled();
    });

    test('reassigns order for library-scope rules; saves settings only', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({ proofreadRules: [] });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [
          makeRule({ id: 'g1', scope: 'library', order: 1000 }),
          makeRule({ id: 'g2', scope: 'library', order: 1000 }),
        ],
      });

      await useProofreadStore.getState().reorderRules(envConfig, 'book1', ['g2', 'g1']);

      const savedSettings = mockSaveSettings.mock.calls[0]![1] as {
        globalViewSettings: ViewSettings;
      };
      const saved = savedSettings.globalViewSettings.proofreadRules!;
      const orderById = Object.fromEntries(saved.map((r) => [r.id, r.order]));
      expect(orderById).toEqual({ g2: 0, g1: 1 });
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
      expect(mockSaveConfig).not.toHaveBeenCalled();
    });

    test('a merged book+library reorder updates both stores', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'bk', scope: 'book', order: 1000 })],
      });
      mockGlobalViewSettingsHolder.current = emptyViewSettings({
        proofreadRules: [makeRule({ id: 'lib', scope: 'library', order: 1000 })],
      });

      // Drag the library rule above the book rule.
      await useProofreadStore.getState().reorderRules(envConfig, 'book1', ['lib', 'bk']);

      const savedBook = mockViewSettingsMap['book1']!.proofreadRules!.find((r) => r.id === 'bk');
      const savedSettings = mockSaveSettings.mock.calls[0]![1] as {
        globalViewSettings: ViewSettings;
      };
      const savedLib = savedSettings.globalViewSettings.proofreadRules!.find((r) => r.id === 'lib');
      expect(savedLib!.order).toBe(0);
      expect(savedBook!.order).toBe(1);
      expect(mockSaveConfig).toHaveBeenCalledTimes(1);
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });

    test('leaves rules outside the reordered set untouched', async () => {
      mockViewSettingsMap['book1'] = emptyViewSettings({
        proofreadRules: [
          makeRule({ id: 'sel', scope: 'selection', order: 7 }),
          makeRule({ id: 'a', scope: 'book', order: 1000 }),
          makeRule({ id: 'b', scope: 'book', order: 1000 }),
        ],
      });

      await useProofreadStore.getState().reorderRules(envConfig, 'book1', ['b', 'a']);

      const saved = mockViewSettingsMap['book1']!.proofreadRules!;
      expect(saved.find((r) => r.id === 'sel')!.order).toBe(7);
      expect(saved.find((r) => r.id === 'b')!.order).toBe(0);
      expect(saved.find((r) => r.id === 'a')!.order).toBe(1);
    });
  });
});
