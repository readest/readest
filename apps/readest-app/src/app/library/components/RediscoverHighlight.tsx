import { useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  loadQuoteHighlights,
  pickQuoteHighlight,
  type QuoteHighlight,
} from '../utils/rediscoverHighlight';
import RediscoverHighlightCard from './RediscoverHighlightCard';
import type { Book } from '@/types/book';
import { saveSysSettings } from '@/helpers/settings';

interface RediscoverHighlightProps {
  onOpenQuote?: (book: Book, cfi: string) => void;
}

export default function RediscoverHighlight({ onOpenQuote }: RediscoverHighlightProps) {
  const { appService, envConfig } = useEnv();
  const library = useLibraryStore((state) => state.library);
  const settings = useSettingsStore((state) => state.settings);
  const enabled = useSettingsStore(
    (state) => state.settings.libraryRandomHighlightsEnabled ?? false,
  );
  const [quotes, setQuotes] = useState<QuoteHighlight[]>([]);
  const [selected, setSelected] = useState<QuoteHighlight>();

  useEffect(() => {
    let cancelled = false;

    setQuotes([]);
    setSelected(undefined);

    if (!appService || !enabled) return;

    async function load() {
      const loaded = await loadQuoteHighlights(library, async (book) => {
        const config = await appService!.loadBookConfig(book, settings);
        return config.booknotes ?? [];
      });

      if (cancelled) return;

      setQuotes(loaded);
      const highlight = pickQuoteHighlight(loaded.map((quote) => quote.highlight));
      setSelected(loaded.find((quote) => quote.highlight === highlight));
    }

    void load().catch((error: unknown) => {
      if (!cancelled) {
        console.error('Failed to load rediscovered highlights', error);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [appService, library, settings, enabled]);

  function shuffle() {
    const alternatives = quotes.filter(
      (quote) =>
        quote.book.hash !== selected?.book.hash || quote.highlight.id !== selected?.highlight.id,
    );
    const candidates = alternatives.length > 0 ? alternatives : quotes;
    const highlight = pickQuoteHighlight(candidates.map((quote) => quote.highlight));
    setSelected(candidates.find((quote) => quote.highlight === highlight));
  }

  if (!enabled || !selected) return null;

  return (
    <RediscoverHighlightCard
      text={selected.highlight.text ?? ''}
      title={selected.book.title}
      author={selected.book.author}
      onShuffle={shuffle}
      onDismiss={() => {
        void saveSysSettings(envConfig, 'libraryRandomHighlightsEnabled', false).catch(
          (error: unknown) => {
            console.error('Failed to save highlight visibility', error);
          },
        );
      }}
      onOpen={onOpenQuote ? () => onOpenQuote(selected.book, selected.highlight.cfi) : undefined}
    />
  );
}
