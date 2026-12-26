import { create } from 'zustand';
import { ProofreadRule, ProofreadScope, ViewSettings } from '@/types/book';
import { SystemSettings } from '@/types/settings';
import { EnvConfigType } from '@/services/environment';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { uniqueId } from '@/utils/misc';
import { ensureRuleId } from '@/utils/proofread';

export interface CreateProofreadRuleOptions {
  scope: ProofreadScope;
  pattern: string;
  replacement: string;
  cfi?: string;
  sectionHref?: string;
  isRegex?: boolean;
  enabled?: boolean;
  caseSensitive?: boolean;
  order?: number;
  wholeWord?: boolean;
  onlyForTTS?: boolean;
}

interface ProofreadStoreState {
  getBookRules: (bookKey: string) => ProofreadRule[];
  getGlobalRules: () => ProofreadRule[];
  getMergedRules: (bookKey: string) => ProofreadRule[];

  addRule: (
    envConfig: EnvConfigType,
    bookKey: string,
    options: CreateProofreadRuleOptions,
  ) => Promise<ProofreadRule>;
  updateRule: (
    envConfig: EnvConfigType,
    bookKey: string,
    ruleId: string,
    updates: Partial<Omit<ProofreadRule, 'id'>>,
  ) => Promise<void>;
  removeRule: (envConfig: EnvConfigType, bookKey: string, ruleId: string) => Promise<void>;
  toggleRule: (envConfig: EnvConfigType, bookKey: string, ruleId: string) => Promise<void>;
  /**
   * Persist a drag-to-reorder of one rule category. `orderedIds` is the new
   * visual order of the category's rules; each matching rule's `order` field
   * is set to its index. A category can span both stores (book + library), so
   * book/selection rules are written to the book config and library rules to
   * the global settings — only the store(s) actually touched are saved.
   */
  reorderRules: (envConfig: EnvConfigType, bookKey: string, orderedIds: string[]) => Promise<void>;
}

function createProofreadRule(opts: CreateProofreadRuleOptions): ProofreadRule {
  const rule: ProofreadRule = {
    // Selection rules are per-instance unique. Book/library rules get a stable
    // content-derived id (filled by ensureRuleId below) so the same rule
    // created on two devices dedupes on sync instead of duplicating.
    id: opts.scope === 'selection' ? uniqueId() : '',
    scope: opts.scope,
    pattern: opts.pattern,
    replacement: opts.replacement,
    cfi: opts.cfi,
    sectionHref: opts.sectionHref,
    isRegex: opts.isRegex ?? false,
    enabled: opts.enabled ?? true,
    caseSensitive: opts.caseSensitive ?? true,
    order: opts.order ?? 1000,
    wholeWord: opts.wholeWord ?? true,
    onlyForTTS: opts.onlyForTTS ?? false,
    updatedAt: Date.now(),
  };
  return ensureRuleId(rule);
}

function mergeRules(
  globalRules: ProofreadRule[] | undefined,
  bookRules: ProofreadRule[] | undefined,
): ProofreadRule[] {
  const map = new Map<string, ProofreadRule>();

  (globalRules ?? []).forEach((r) => map.set(r.id, r));
  (bookRules ?? []).forEach((r) => map.set(r.id, r));

  return [...map.values()]
    .filter((r) => !r.deletedAt)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export const useProofreadStore = create<ProofreadStoreState>(() => ({
  getBookRules: (bookKey: string) => {
    const { getViewSettings } = useReaderStore.getState();
    const viewSettings = getViewSettings(bookKey);
    return (viewSettings?.proofreadRules || []).filter((r) => !r.deletedAt);
  },

  getGlobalRules: () => {
    const { settings } = useSettingsStore.getState();
    return (settings.globalViewSettings.proofreadRules || []).filter((r) => !r.deletedAt);
  },

  getMergedRules: (bookKey: string) => {
    const { settings } = useSettingsStore.getState();
    const { getViewSettings } = useReaderStore.getState();
    const viewSettings = getViewSettings(bookKey);

    return mergeRules(settings.globalViewSettings.proofreadRules, viewSettings?.proofreadRules);
  },

  addRule: async (envConfig, bookKey, options) => {
    const rule = createProofreadRule(options);

    if (options.scope === 'library') {
      await addGlobalRule(envConfig, rule);
    } else {
      await addBookRule(envConfig, bookKey, rule, options.scope);
    }

    return rule;
  },

  updateRule: async (envConfig, bookKey, ruleId, updates) => {
    const { inBook, inLibrary } = findRule(bookKey, ruleId);
    if (inBook) await updateBookRule(envConfig, bookKey, ruleId, updates);
    if (inLibrary) await updateGlobalRule(envConfig, ruleId, updates);
  },

  removeRule: async (envConfig, bookKey, ruleId) => {
    const { inBook, inLibrary } = findRule(bookKey, ruleId);
    if (inBook) await removeBookRule(envConfig, bookKey, ruleId);
    if (inLibrary) await removeGlobalRule(envConfig, ruleId);
  },

  toggleRule: async (envConfig, bookKey, ruleId) => {
    const { inBook, inLibrary } = findRule(bookKey, ruleId);
    const rule = inBook ?? inLibrary;

    if (!rule) {
      throw new Error(`Rule not found: ${ruleId}`);
    }

    // The list reads `enabled !== false` as on, so an absent flag must flip to
    // false rather than to `!undefined` (true), which would leave the rule enabled.
    const { updateRule } = useProofreadStore.getState();
    await updateRule(envConfig, bookKey, ruleId, { enabled: rule.enabled === false });
  },

  reorderRules: async (envConfig, bookKey, orderedIds) => {
    const orderById = new Map(orderedIds.map((id, index) => [id, index] as const));

    const { getViewSettings } = useReaderStore.getState();
    const viewSettings = getViewSettings(bookKey);
    if (viewSettings) {
      let bookTouched = false;
      const updated = (viewSettings.proofreadRules || []).map((r) => {
        const order = orderById.get(r.id);
        if (order === undefined) return r;
        bookTouched = true;
        return { ...r, order, updatedAt: Date.now() };
      });
      if (bookTouched) await updateBookViewSettings(envConfig, bookKey, updated);
    }

    const { settings } = useSettingsStore.getState();
    const globalRules = settings.globalViewSettings?.proofreadRules;
    if (globalRules?.length) {
      let globalTouched = false;
      const updated = globalRules.map((r) => {
        const order = orderById.get(r.id);
        if (order === undefined) return r;
        globalTouched = true;
        return { ...r, order, updatedAt: Date.now() };
      });
      if (globalTouched) await updateGlobalSettings(envConfig, updated);
    }
  },
}));

// Change a rule in every list that holds it live, not by its scope. Earlier
// versions wrote book and selection rules into the library list (#8448): they
// keep their scope there, and a book may hold its own copy as well.
function findRule(bookKey: string, ruleId: string) {
  const { getBookRules, getGlobalRules } = useProofreadStore.getState();
  const inLibrary = getGlobalRules().find((r) => r.id === ruleId);
  // The book's settings are null while its viewer reloads. Fail then, so the
  // caller keeps the change, unless the library list holds the rule.
  if (!useReaderStore.getState().getViewSettings(bookKey) && !inLibrary) {
    throw new Error(`No viewSettings found for book: ${bookKey}`);
  }
  return { inBook: getBookRules(bookKey).find((r) => r.id === ruleId), inLibrary };
}

async function addBookRule(
  envConfig: EnvConfigType,
  bookKey: string,
  rule: ProofreadRule,
  scope: ProofreadScope,
): Promise<void> {
  const { getViewSettings } = useReaderStore.getState();

  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) return;

  const existingRules = viewSettings.proofreadRules || [];

  if (scope === 'selection') {
    // Always add new single-instance rules (each has unique ID)
    existingRules.push(rule);
  } else {
    // Check for duplicates in book scope (ignore tombstoned rows so a deleted
    // pattern can be re-added as a fresh live rule rather than reviving the
    // tombstone in place).
    const existing = existingRules.find(
      (r) =>
        !r.deletedAt &&
        r.pattern === rule.pattern &&
        r.isRegex === rule.isRegex &&
        r.scope !== 'selection',
    );

    if (existing) {
      Object.assign(existing, {
        replacement: rule.replacement,
        enabled: rule.enabled,
        order: rule.order,
        updatedAt: Date.now(),
      });
    } else {
      existingRules.push(rule);
    }
  }

  await updateBookViewSettings(envConfig, bookKey, existingRules);
}

async function updateBookRule(
  envConfig: EnvConfigType,
  bookKey: string,
  ruleId: string,
  updates: Partial<Omit<ProofreadRule, 'id'>>,
): Promise<void> {
  const { getViewSettings } = useReaderStore.getState();

  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) {
    throw new Error(`No viewSettings found for book: ${bookKey}`);
  }

  const existingRules = viewSettings.proofreadRules || [];
  const updatedRules = existingRules.map((r) =>
    r.id === ruleId ? { ...r, ...updates, updatedAt: Date.now() } : r,
  );

  await updateBookViewSettings(envConfig, bookKey, updatedRules);
}

async function removeBookRule(
  envConfig: EnvConfigType,
  bookKey: string,
  ruleId: string,
): Promise<void> {
  const { getViewSettings } = useReaderStore.getState();

  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) {
    throw new Error(`No viewSettings found for book: ${bookKey}`);
  }

  // Tombstone instead of hard-removing: book/selection rules ride the per-id
  // book-config sync (see utils/proofread.ts), so a removed row must survive the
  // merge with a `deletedAt` marker or the peer's still-live copy resurrects it.
  const existingRules = viewSettings.proofreadRules || [];
  const now = Date.now();
  const tombstonedRules = existingRules.map((r) =>
    r.id === ruleId ? { ...r, deletedAt: now, updatedAt: now } : r,
  );

  await updateBookViewSettings(envConfig, bookKey, tombstonedRules);
}

async function updateBookViewSettings(
  envConfig: EnvConfigType,
  bookKey: string,
  rules: ProofreadRule[],
): Promise<void> {
  const { getViewSettings, setViewSettings } = useReaderStore.getState();
  const { getConfig, saveConfig } = useBookDataStore.getState();
  const { settings } = useSettingsStore.getState();

  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) {
    throw new Error(`No viewSettings found for book: ${bookKey}`);
  }

  const updatedViewSettings: ViewSettings = {
    ...viewSettings,
    proofreadRules: rules,
  };

  setViewSettings(bookKey, updatedViewSettings);

  const config = getConfig(bookKey);
  if (config) {
    await saveConfig(
      envConfig,
      bookKey,
      { ...config, viewSettings: updatedViewSettings, updatedAt: Date.now() },
      settings,
    );
  }
}

async function addGlobalRule(envConfig: EnvConfigType, rule: ProofreadRule): Promise<void> {
  const { settings } = useSettingsStore.getState();
  if (!settings || !settings.globalViewSettings) return;

  const globalRules = settings.globalViewSettings.proofreadRules || [];

  const existing = globalRules.find(
    (r) => !r.deletedAt && r.pattern === rule.pattern && r.isRegex === rule.isRegex,
  );

  if (existing) {
    Object.assign(existing, {
      replacement: rule.replacement,
      enabled: rule.enabled,
      order: rule.order,
      updatedAt: Date.now(),
    });
    await updateGlobalSettings(envConfig, globalRules);
  } else {
    await updateGlobalSettings(envConfig, [...globalRules, rule]);
  }
}

async function updateGlobalRule(
  envConfig: EnvConfigType,
  ruleId: string,
  updates: Partial<Omit<ProofreadRule, 'id'>>,
): Promise<void> {
  const { settings } = useSettingsStore.getState();
  const globalRules = settings.globalViewSettings.proofreadRules || [];

  const updatedRules = globalRules.map((r) =>
    r.id === ruleId ? { ...r, ...updates, updatedAt: Date.now() } : r,
  );

  await updateGlobalSettings(envConfig, updatedRules);
}

async function removeGlobalRule(envConfig: EnvConfigType, ruleId: string): Promise<void> {
  const { settings } = useSettingsStore.getState();
  const globalRules = settings.globalViewSettings.proofreadRules || [];

  const filteredRules = globalRules.filter((r) => r.id !== ruleId);
  await updateGlobalSettings(envConfig, filteredRules);
}

async function updateGlobalSettings(
  envConfig: EnvConfigType,
  rules: ProofreadRule[],
): Promise<void> {
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();

  const updatedSettings: SystemSettings = {
    ...settings,
    globalViewSettings: {
      ...settings.globalViewSettings,
      proofreadRules: rules,
    },
  };

  setSettings(updatedSettings);
  await saveSettings(envConfig, updatedSettings);
}

export function validateReplacementRulePattern(
  pattern: string,
  isRegex: boolean,
): { valid: boolean; error?: string } {
  if (!pattern?.trim()) {
    return { valid: false, error: 'Pattern cannot be empty' };
  }

  if (isRegex) {
    try {
      new RegExp(pattern);
      return { valid: true };
    } catch (error) {
      return {
        valid: false,
        error: error instanceof Error ? error.message : 'Invalid regex pattern',
      };
    }
  }

  return { valid: true };
}
