import { MODELS_URL, type ModelAsset } from './modelAssets';

export interface LineReader {
  model: ModelAsset;
  dictionary: ModelAsset;
  /** Words are written with spaces between them. */
  spaced?: boolean;
}

// PaddlePaddle's PP-OCRv5 mobile reader of a script, Apache-2.0, and its dictionary.
const paddle = (
  script: string,
  [modelSha, modelBytes]: [string, number],
  [dictionarySha, dictionaryBytes]: [string, number],
): LineReader => ({
  model: {
    url: `${MODELS_URL}/rec/${script}/inference.onnx`,
    sha256: modelSha,
    bytes: modelBytes,
  },
  dictionary: {
    url: `${MODELS_URL}/rec/${script}/ppocrv5_${script}_dict.txt`,
    sha256: dictionarySha,
    bytes: dictionaryBytes,
  },
  spaced: true,
});

export const READERS = {
  // PP-OCRv6 small, fine-tuned on manga by Kellenok, Apache-2.0: Japanese and Chinese.
  cjk: {
    model: {
      url: `${MODELS_URL}/rec/cjk/manga_rec.onnx`,
      sha256: 'f9f94160e1342d034861fb294d7d60eba7fb796e4e7c52a2164a3ea54208bade',
      bytes: 10_725_031,
    },
    dictionary: {
      url: `${MODELS_URL}/rec/cjk/ppocrv6_dict.txt`,
      sha256: '4f0f8971ecb95e3a4d278985d6eaac154413e81fda0b4c941db17389580e9e9b',
      bytes: 76_327,
    },
  },
  th: paddle(
    'th',
    ['267a51615af98ca697df3e24a77050429ce19c8b08ba0ecb25654d246be2d9cf', 3_994_704],
    ['57f5406f94bb6688fb7077f7be65f08bbd71cecf48c01ea26c522cb5c4836b7a', 1_767],
  ),
  ta: paddle(
    'ta',
    ['359ca8e542a468cbe44a94fd17a276756caf89d8213b147b17f98682d9047f7c', 3_992_042],
    ['85b541352ae18dc6ba6d47152d8bf8adff6b0266e605d2eef2990c1bf466117b', 1_723],
  ),
} satisfies Record<string, LineReader>;

// The reader of each language, by its ISO 639-1 or Tesseract code. Tesseract reads
// the lines of other languages better, or as well with less to download.
const SCRIPTS: Record<string, keyof typeof READERS> = {
  ja: 'cjk',
  jpn: 'cjk',
  zh: 'cjk',
  chi: 'cjk',
  th: 'th',
  tha: 'th',
  ta: 'ta',
  tam: 'ta',
};

/** The reader of the first language that one reads, if any does. */
export const readerFor = (...languages: Array<string | undefined>): LineReader | undefined => {
  for (const language of languages) {
    const script = SCRIPTS[language?.trim().toLowerCase().split(/[-_]/u)[0] ?? ''];
    if (script) return READERS[script];
  }
  return undefined;
};
