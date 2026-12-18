import * as CFI from 'foliate-js/epubcfi.js';
import { useEffect } from 'react';

import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { FoliateView } from '@/types/view';
import { eventDispatcher } from '@/utils/event';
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
 * answer once the reader pauses, or as the book closes.
 */
export function useFormFields(bookKey: string, view: FoliateView | null) {
  const { envConfig } = useEnv();

  useEffect(() => {
    if (!view) return;
    const { getConfig, setConfig, saveConfig } = useBookDataStore.getState();
    const listeners = new AbortController();
    const cfis = new WeakMap<FormField, string>();
    const id = bookKey.split('-')[0]!;
    // Fields edited since the last save.
    const pending = new Set<FormField>();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const stored = () => formValues(getConfig(bookKey)?.booknotes ?? []);
    // Never over an answer not yet saved.
    const show = (field: FormField, values: Map<string, string>) => {
      const value = values.get(cfis.get(field)!);
      if (value === undefined || pending.has(field)) return;
      if (fieldValue(field) !== value) setFieldValue(field, value);
    };

    const fill = (doc: Document, index: number) => {
      const values = stored();
      for (const field of formFieldsOf(doc)) {
        if (!cfis.has(field)) {
          cfis.set(field, CFI.joinIndir(view.getCFI(index), CFI.fromElements([field])[0]!));
        }
        // Nor in the field the reader is in: that waits until they leave it.
        // The field stays the active element once the book itself loses focus.
        if (!(doc.hasFocus() && field === doc.activeElement)) show(field, values);
      }
    };

    // Puts the waiting answers in the store; false when none changed.
    const collect = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const config = getConfig(bookKey);
      if (!config || !pending.size) return false;
      let booknotes = config.booknotes ?? [];
      for (const field of pending) {
        booknotes = withFormValue(booknotes, cfis.get(field)!, fieldValue(field));
      }
      pending.clear();
      if (booknotes === config.booknotes) return false;
      setConfig(bookKey, { booknotes });
      return true;
    };
    const save = () => {
      if (!collect()) return;
      void saveConfig(
        envConfig,
        bookKey,
        getConfig(bookKey)!,
        useSettingsStore.getState().settings,
      );
    };

    const queue = (fields: FormField[]) => {
      for (const field of fields) if (cfis.has(field)) pending.add(field);
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    };
    const onInput = (event: Event) => {
      const field = event.target as FormField;
      if (!cfis.has(field)) return;
      // Choosing a radio clears the rest of its group, which get no event.
      queue(
        isRadio(field)
          ? formFieldsOf(field.ownerDocument).filter(
              (f) => isRadio(f) && f.name === field.name && f.form === field.form,
            )
          : [field],
      );
    };
    // An answer synced while the reader was in the field.
    const onFocusOut = (event: Event) => {
      const field = event.target as FormField;
      if (cfis.has(field)) show(field, stored());
    };
    // A reset button clears its form with no event for the fields. The save
    // reads them once the reset is done.
    const onReset = (event: Event) => {
      const values = stored();
      queue(
        (Array.from((event.target as HTMLFormElement).elements) as FormField[]).filter((field) => {
          const cfi = cfis.get(field);
          return cfi !== undefined && values.has(cfi);
        }),
      );
    };
    // Closing the reader saves the book right after this, from its primary
    // pane. A second pane of the same book hands its answers over too, as a
    // closing window doesn't unmount it first.
    const onFlush = (event: CustomEvent) => {
      if ((event.detail as { bookKey: string }).bookKey.split('-')[0] === id) collect();
    };
    // A phone can freeze the app in the background, and kill it, before the
    // pause is over.
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') save();
    };

    const attach = (doc: Document, index: number) => {
      fill(doc, index);
      const { signal } = listeners;
      doc.addEventListener('input', onInput, { signal });
      doc.addEventListener('focusout', onFocusOut, { signal });
      doc.addEventListener('reset', onReset, { signal });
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
    eventDispatcher.on('flush-form-fields', onFlush);
    document.addEventListener('visibilitychange', onVisibilityChange, { signal: listeners.signal });
    window.addEventListener('pagehide', save, { signal: listeners.signal });
    // The section shown at open may have loaded already.
    for (const { doc, index } of loaded()) attach(doc, index);
    // Answers pulled from another device show in the open section.
    const unsubscribe = useBookDataStore.subscribe((state, prev) => {
      if (state.booksData[id]?.config?.booknotes === prev.booksData[id]?.config?.booknotes) return;
      for (const { doc, index } of loaded()) fill(doc, index);
    });

    return () => {
      save();
      view.removeEventListener('load', onLoad);
      eventDispatcher.off('flush-form-fields', onFlush);
      listeners.abort();
      unsubscribe();
    };
  }, [bookKey, view, envConfig]);
}
