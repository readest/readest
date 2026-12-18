import * as CFI from 'foliate-js/epubcfi.js';
import { useEffect } from 'react';

import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { FoliateView } from '@/types/view';
import {
  type FormField,
  fieldValue,
  formFieldsOf,
  formValues,
  setFieldValue,
  withFormValue,
} from '../utils/formFields';

const SAVE_DELAY_MS = 1000;

const isRadio = (field: FormField): field is HTMLInputElement =>
  field.localName === 'input' && field.type === 'radio';

/**
 * Keeps what the reader enters in a book's own form fields (#8863): fills a
 * section's fields as it loads and when sync brings answers in, and saves an
 * answer once the reader pauses.
 */
export function useFormFields(bookKey: string, view: FoliateView | null) {
  const { envConfig } = useEnv();

  useEffect(() => {
    if (!view) return;
    const { getConfig, setConfig, saveConfig } = useBookDataStore.getState();
    const listeners = new AbortController();
    const cfis = new WeakMap<FormField, string>();
    // Fields edited since the last save.
    const pending = new Set<FormField>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const fill = (doc: Document, index: number) => {
      const values = formValues(getConfig(bookKey)?.booknotes ?? []);
      for (const field of formFieldsOf(doc)) {
        let cfi = cfis.get(field);
        if (!cfi) {
          cfi = CFI.joinIndir(view.getCFI(index), CFI.fromElements([field])[0]!);
          cfis.set(field, cfi);
        }
        const value = values.get(cfi);
        // Never over what the reader is typing or hasn't saved yet.
        if (value === undefined || pending.has(field) || field === doc.activeElement) continue;
        if (fieldValue(field) !== value) setFieldValue(field, value);
      }
    };

    const save = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const config = getConfig(bookKey);
      if (!config || !pending.size) return;
      let booknotes = config.booknotes ?? [];
      for (const field of pending) {
        booknotes = withFormValue(booknotes, cfis.get(field)!, fieldValue(field));
      }
      pending.clear();
      if (booknotes === config.booknotes) return;
      setConfig(bookKey, { booknotes });
      void saveConfig(
        envConfig,
        bookKey,
        getConfig(bookKey)!,
        useSettingsStore.getState().settings,
      );
    };

    const onInput = (event: Event) => {
      const field = event.target as FormField;
      if (!cfis.has(field)) return;
      // Choosing a radio clears the rest of its group, which get no event.
      const group = isRadio(field)
        ? formFieldsOf(field.ownerDocument).filter(
            (f) => isRadio(f) && f.name === field.name && f.form === field.form,
          )
        : [field];
      for (const f of group) if (cfis.has(f)) pending.add(f);
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    };

    const attach = (doc: Document, index: number) => {
      fill(doc, index);
      doc.addEventListener('input', onInput, { signal: listeners.signal });
    };
    const onLoad = (event: Event) => {
      const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail;
      attach(doc, index);
    };
    const loaded = () =>
      view.renderer.getContents().filter((c): c is { doc: Document; index: number } => {
        return c.index !== undefined;
      });

    view.addEventListener('load', onLoad);
    // The section shown at open may have loaded already.
    for (const { doc, index } of loaded()) attach(doc, index);
    // Answers pulled from another device show in the open section.
    const id = bookKey.split('-')[0]!;
    const unsubscribe = useBookDataStore.subscribe((state, prev) => {
      if (state.booksData[id]?.config?.booknotes === prev.booksData[id]?.config?.booknotes) return;
      for (const { doc, index } of loaded()) fill(doc, index);
    });

    return () => {
      save();
      view.removeEventListener('load', onLoad);
      listeners.abort();
      unsubscribe();
    };
  }, [bookKey, view, envConfig]);
}
