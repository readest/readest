import { DocumentLoader, type BookDoc } from '@/libs/document';
import { SUPPORTED_LANGNAMES } from '@/services/constants';
import { isFeedBook } from '@/services/rss/feedBookUrl';
import { readerTransformers, transformContent } from '@/services/transformService';
import { proofreadTransformer } from '@/services/transformers/proofread';
import { getSectionDocumentType, normalizeMediaType } from '@/services/transformers/sanitizer';
import { getTTSTargetLang } from '@/services/translators/utils';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { FoliateView } from '@/types/view';
import { getCustomizationPurchased, getUserProfilePlan, isTTSCacheAllowed } from '@/utils/access';
import { isAudiobook } from '@/utils/audiobook';
import { getPrimaryLanguage, isBookLanguageSet } from '@/utils/book';
import { code6392to6391, getPDFSpeechLang, speechLangCode } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { TTSController } from './TTSController';
import { type LibraryBook, ttsDownloadManager } from './ttsDownloadManager';

const shortLanguageTag = (lang: string) =>
  lang.replace(/^[a-z]{3}\b/i, (code) => code6392to6391(code.toLowerCase()) || code);

// A book on this device that Read Aloud can speak.
export const isLibraryAudioBook = (book: Book) =>
  !book.deletedAt &&
  !!book.downloadedAt &&
  !isFeedBook(book) &&
  !isAudiobook(book) &&
  book.format !== 'CBZ';

export const isLibraryAudioAllowed = (token: string | null | undefined) =>
  isTTSCacheAllowed(
    token ? getUserProfilePlan(token) : 'free',
    !!token && getCustomizationPurchased(token),
  );

// The first pages with enough text to tell a PDF's language by.
const samplePDFText = async (doc: BookDoc) => {
  let text = '';
  for (const section of doc.sections.slice(0, 10)) {
    text += ` ${(await section.createDocument?.())?.body?.textContent ?? ''}`;
    if (text.trim().length >= 100) break;
  }
  return text;
};

// Open a document for section enumeration and TOC resolution only. Never
// navigate it, register a reader tab, or take over the playback session.
export const loadLibraryAudio = async (
  appService: AppService,
  book: Book,
  signedIn: boolean,
): Promise<LibraryBook> => {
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
    const primaryLanguage = shortLanguageTag(book.primaryLanguage || getPrimaryLanguage(language));
    // A PDF rarely declares a language, so the reader listens to its text.
    const speechLanguage =
      book.format === 'PDF'
        ? getPDFSpeechLang(
            primaryLanguage,
            await samplePDFText(source),
            isBookLanguageSet(book, source.metadata?.language),
          )
        : primaryLanguage;
    const targetLang = shortLanguageTag(
      getTTSTargetLang(viewSettings, { ...book, primaryLanguage: speechLanguage, metadata }),
    );
    // Only the live reader inserts translated passages. A language filter
    // on the original document would silently download the source instead.
    if (targetLang && speechLangCode(targetLang) !== speechLangCode(speechLanguage)) {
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
      const section = source.sections.find((section) => section.id === detail.name);
      // Manifest media types are hand-written: read them as the reader does.
      const type = normalizeMediaType(detail.type);
      detail.type = section ? getSectionDocumentType(type) : type;
      if (detail.type !== 'application/xhtml+xml' && detail.type !== 'text/html') return;
      detail.data = transformContent({
        ...context,
        content: detail.data,
        sectionHref: detail.name,
        sectionCfi: section?.cfi,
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
    controller.getRoles = () => viewSettings.ttsRoles;
    const speaker = await controller.initDownloads(speechLanguage);
    return { controller, speaker, close };
  } catch (error) {
    await close();
    throw error;
  }
};

export const openLibraryAudio = (appService: AppService, book: Book, signedIn: boolean) =>
  ttsDownloadManager.openLibraryBook(book.hash, () => loadLibraryAudio(appService, book, signedIn));
