import { z } from 'zod';

export const getOcrLineSeparator = (language?: string): string =>
  /^(?:ja|jpn|zh|zho|chi|th|tha|bo|bod|tib)(?:[-_]|$)/iu.test(language?.trim() ?? '') ? '' : ' ';

const pageDimensions = {
  pageIndex: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
};

export const ocrRequestPayloadSchema = z.strictObject({
  image: z.union([
    z.string().min(1),
    z.custom<ImageBitmap | ImageData>(
      (value) =>
        (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) ||
        (typeof ImageData !== 'undefined' && value instanceof ImageData),
    ),
  ]),
  page: z.strictObject(pageDimensions),
  options: z.strictObject({
    languages: z.array(z.string().min(1).max(32)).min(1).max(16).readonly().optional(),
    mangaMode: z.boolean().optional(),
    textLanguage: z.string().max(35).optional(),
  }),
});

export const ocrPageSchema = z.strictObject({
  ...pageDimensions,
  language: z.string().max(35).optional(),
  // Read without a model that failed to load, or only in part: read again later.
  incomplete: z.literal(true).optional(),
  blocks: z
    .array(
      z.strictObject({
        id: z.string().max(256),
        text: z.string().max(100_000),
        lines: z.array(z.string().max(100_000)).max(2_000).readonly().optional(),
        fontSize: z.number().positive().optional(),
        confidence: z.number().optional(),
        box: z.strictObject({
          xMin: z.number(),
          yMin: z.number(),
          xMax: z.number(),
          yMax: z.number(),
        }),
        writingMode: z.enum(['horizontal-tb', 'vertical-rl', 'vertical-lr']),
      }),
    )
    .max(10_000)
    .readonly(),
});

export type OcrImagePage = z.infer<typeof ocrRequestPayloadSchema>['page'];
export type OcrPage = z.infer<typeof ocrPageSchema>;
export type OcrTextBlock = OcrPage['blocks'][number];
export type OcrBoundingBox = OcrTextBlock['box'];

export const hasOcrText = ({ text }: OcrTextBlock) => /[\p{L}\p{N}]/u.test(text);
