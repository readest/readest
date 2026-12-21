import { DocumentLoader, type BookDoc } from '@/libs/document';
import { SUPPORTED_LANGNAMES } from '@/services/constants';
import { readerTransformers, transformContent } from '@/services/transformService';
import { proofreadTransformer } from '@/services/transformers/proofread';
import { getTTSTargetLang } from '@/services/translators/utils';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { FoliateView } from '@/types/view';
import { getPrimaryLanguage } from '@/utils/book';
import { code6392to6391, speechLangCode } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { TTSController } from './TTSController';
import { ttsDownloadManager } from './ttsDownloadManager';

const shortLanguageTag = (lang: string) =>
  lang.replace(/^[a-z]{3}\b/i, (code) => code6392to6391(code.toLowerCase()) || code);

// Open a document for section enumeration and TOC resolution only. Never
// navigate it, register a reader tab, or take over the playback session.
export const openLibraryAudio = (appService: AppService, book: Book, signedIn: boolean) =>
  ttsDownloadManager.openLibraryBook(book.hash, async () => {
    const settings = useSettingsStore.getState().settings;
    const [config, nativeFilePath] = await Promise.all([
      appService.loadBookConfig(book, settings),
      appService.resolveNativeBookFilePath(book),
      import('foliate-js/view.js'),
    ]);
    const view = document.createElement('foliate-view') as FoliateView;
    const { file } = await appService.loadBookContent(book);
    let doc: BookDoc | undefined;
    let controller: TTSController | undefined;
    const close = async () => {
      try {
        await controller?.closeDownloads();
      } finally {
        try {
          view.close();
          await doc?.destroy?.();
        } finally {
          await (file as File & { close?: () => Promise<void> }).close?.();
        }
      }
    };
    try {
      const { book: source } = await new DocumentLoader(file, {
        nativeFilePath: nativeFilePath ?? undefined,
      }).open();
      doc = source;
      await view.open(source);
      const viewSettings = { ...settings.globalViewSettings, ...config.viewSettings };
      // Older imports rely on the reader to fill in the book language.
      const declared = book.metadata?.language ?? source.metadata?.language;
      const language =
        typeof declared === 'string' ? (SUPPORTED_LANGNAMES[declared] ?? declared) : declared;
      const metadata = { ...(book.metadata ?? source.metadata), language };
      const primaryLanguage = shortLanguageTag(
        book.primaryLanguage || getPrimaryLanguage(language),
      );
      const targetLang = shortLanguageTag(
        getTTSTargetLang(viewSettings, { ...book, primaryLanguage, metadata }),
      );
      // Only the live reader inserts translated passages. A language filter
      // on the original document would silently download the source instead.
      if (targetLang && speechLangCode(targetLang) !== speechLangCode(primaryLanguage)) {
        throw new Error('Translation unavailable for library audio');
      }
      const context = {
        bookKey: book.hash,
        viewSettings,
        primaryLanguage,
        userLocale: getLocale(),
        isFixedLayout: view.isFixedLayout,
        transformers: readerTransformers,
      };
      // Match the reader's text, including substitutions that affect only speech.
      source.transformTarget?.addEventListener('data', (event) => {
        const { detail } = event as CustomEvent;
        if (detail.type !== 'application/xhtml+xml' && detail.type !== 'text/html') return;
        detail.data = transformContent({
          ...context,
          content: detail.data,
          sectionHref: detail.name,
          sectionCfi: source.sections.find((section) => section.id === detail.name)?.cfi,
        });
      });
      controller = new TTSController(appService, view, signedIn, (content) =>
        proofreadTransformer.transform(
          { ...context, content, reversePunctuationTransform: true },
          { docType: 'text/xml', onlyForTTS: true },
        ),
      );
      controller.bookKey = book.hash;
      controller.setTargetLang(targetLang);
      controller.setSkipInlineAnnotations(viewSettings.ttsSkipInlineAnnotations ?? false);
      controller.setSkipEmbeddedTranslation(viewSettings.hideEmbeddedTranslation ?? false);
      controller.setCustomTTSServices(getEnabledCustomTTSServices);
      const speaker = await controller.initDownloads(primaryLanguage);
      return { controller, speaker, close };
    } catch (error) {
      await close();
      throw error;
    }
  });
