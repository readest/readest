import type { LanguageModel } from 'ai';
import { getAIFetch } from '@/services/ai/utils/httpFetch';
import { getPromptTemplate } from '@/store/customTranslatorStore';
import { normalizeCustomHeaders } from '@/utils/customHeaders';
import { fillPlaceholders, withExtraBody } from '@/utils/extraBody';
import { md5Fingerprint } from '@/utils/md5';
import { randomMd5 } from '@/utils/misc';
import type { CustomTranslator } from '@/types/translation';
import type { OnDeviceLLMFormat } from '@/utils/bridge';
import { ErrorCodes, TranslationContext, TranslationProvider } from '../types';
import { renderPrompt } from './prompts';
import { CUSTOM_TRANSLATOR_PREFIX } from './constants';
import {
  generateOnDeviceText,
  onDeviceInputChars,
  prepareOnDevice,
  splitForOnDevice,
} from './onDevice';

const BATCH_DELAY_MS = 50;
const MAX_BATCH_ITEMS = 4;
const MAX_BATCH_CHARS = 3000;
const MAX_INFLIGHT_BATCHES = 4;
const REQUEST_TIMEOUT_MS = 60_000;

const SINGLE_RULES =
  "Output only the translation of the user's text, without explanations, notes or quotation marks.";
const batchRules = (n: number) =>
  `The user's text contains ${n} numbered blocks, each starting with a marker line like [n]. ` +
  `Translate every block and output exactly ${n} blocks in the same order, each starting with its original [n] marker line. ` +
  'Output only the translations, without explanations or notes.';

interface Item {
  text: string;
  resolve: (text: string) => void;
  reject: (err: unknown) => void;
  cancelled?: boolean;
}

/** The requests that translate one book with one prompt. */
interface Chat {
  system: string;
  session: string;
}

interface PendingBatch {
  chat: Chat;
  items: Item[];
  chars: number;
  timer?: ReturnType<typeof setTimeout>;
}

// Only a leading reasoning block: a book may legitimately quote `</think>`.
// The AI SDK is loaded on first use: it pulls in Node-only modules at import
// time, and the reader imports this file whether or not an LLM is configured.
let sdk: Promise<[typeof import('ai'), typeof import('@ai-sdk/openai-compatible')]> | undefined;
export const loadSDK = () =>
  (sdk ??= Promise.all([import('ai'), import('@ai-sdk/openai-compatible')]));

export const stripReasoning = (text: string) =>
  text.replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim();

const onDomain = (host: string, domains: string[]) =>
  domains.some((d) => host === d || host.endsWith(`.${d}`));

/** The request fields that turn thinking off, in the dialect of the service's host. */
const thinkingOffParams = (baseUrl: string): Record<string, unknown> => {
  let host = '';
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    // An unparsable URL fails on the request itself.
  }
  if (onDomain(host, ['openrouter.ai'])) return { reasoning: { effort: 'none' } };
  if (onDomain(host, ['deepseek.com', 'bigmodel.cn', 'z.ai', 'volces.com'])) {
    return { thinking: { type: 'disabled' } };
  }
  if (onDomain(host, ['siliconflow.cn', 'siliconflow.com', 'aliyuncs.com'])) {
    return { enable_thinking: false };
  }
  // OpenAI's field, which Gemini and Ollama also read.
  return { reasoning_effort: 'none' };
};

const createChatModel = async (
  config: CustomTranslator,
  fields: Record<string, unknown>,
  session: string,
): Promise<LanguageModel> => {
  const [, { createOpenAICompatible }] = await loadSDK();
  return createOpenAICompatible({
    name: 'custom',
    baseURL: (config.baseUrl ?? '').replace(/\/+$/, ''),
    apiKey: config.apiKey || undefined,
    headers: fillPlaceholders(normalizeCustomHeaders(config.customHeaders), { session }),
    fetch: getAIFetch(),
    transformRequestBody: (body: Record<string, unknown>) =>
      withExtraBody({ ...body, ...fields }, config.extraBody, { session }),
  }).chatModel(config.model ?? '');
};

// Models that answered 400 to a request field, by field, base URL, model and the
// extra fields sent along, which can be what it clashed with:
// the thinking switch (a model that always thinks, or one with no such switch)
// or JSON mode (LM Studio takes only a JSON schema).
const rejected = new Set<string>();

/** Runs `run` with a field on, then off for good once the model answers 400 to it. */
const withFallback = async (key: string, run: (on: boolean) => Promise<string>) => {
  if (rejected.has(key)) return run(false);
  try {
    return await run(true);
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode !== 400) throw err;
    const text = await run(false);
    rejected.add(key);
    return text;
  }
};

/** Runs one chat request, honouring the translator's Thinking setting where the model allows it. */
export const generateChatText = async (
  config: CustomTranslator,
  options: {
    system: string;
    prompt: string;
    maxOutputTokens?: number;
    maxRetries: number;
    abortSignal: AbortSignal;
    /** `{{session}}` in the service's headers and fields: a new one for each call by default. */
    session?: string;
    /** Asks for a JSON object (`response_format`) where the server allows it. */
    json?: boolean;
    /** The shape Apple Intelligence generates its reply in (guided generation). */
    format?: OnDeviceLLMFormat;
    /** When provided, request SSE and publish the accumulated answer. */
    onText?: (text: string) => void | Promise<void>;
    /** Called with the type of each part streamed back. */
    onProgress?: (type: string) => void;
  },
): Promise<string> => {
  if (config.type === 'apple-intelligence') return generateOnDeviceText(config, options);
  const [{ generateText, streamText }] = await loadSDK();
  const { json, session = randomMd5(), format: _format, onText, onProgress, ...settings } = options;
  const run = async (thinkingOff: boolean, jsonMode: boolean) => {
    const model = await createChatModel(
      config,
      {
        ...(thinkingOff && thinkingOffParams(config.baseUrl ?? '')),
        ...(jsonMode && { response_format: { type: 'json_object' } }),
      },
      session,
    );
    const args = { ...settings, model, temperature: config.temperature };
    if (!onText) {
      const { text } = await generateText(args);
      return text;
    }
    let text = '';
    // textStream omits error events, including a rejected thinking parameter.
    for await (const part of streamText(args).fullStream) {
      if (part.type === 'error') {
        const error = part.error;
        if (
          !(error instanceof Error) &&
          typeof error === 'object' &&
          error !== null &&
          'message' in error &&
          typeof error.message === 'string'
        ) {
          throw new Error(error.message);
        }
        throw error;
      }
      settings.abortSignal.throwIfAborted();
      if (part.type === 'abort') throw new DOMException('Aborted', 'AbortError');
      onProgress?.(part.type);
      if (part.type === 'text-delta') {
        text += part.text;
        await onText(text);
      }
    }
    settings.abortSignal.throwIfAborted();
    return text;
  };
  const key = [config.baseUrl, config.model, config.extraBody].join('\n');
  const ask = (jsonMode: boolean) =>
    config.thinking === 'off'
      ? withFallback(`thinking\n${key}`, (off) => run(off, jsonMode))
      : run(false, jsonMode);
  return json ? withFallback(`json\n${key}`, ask) : ask(false);
};

/** Splits a `[1]\n…\n\n[2]\n…` reply; returns null unless it holds exactly blocks 1..n. */
const splitNumbered = (text: string, n: number): string[] | null => {
  // A marker starts a line; some models continue the translation on that line.
  const parts = text.split(/^[ \t]*\[(\d+)\][ \t]*/m);
  const blocks: string[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    if (Number(parts[i]) !== blocks.length + 1) return null;
    blocks.push(parts[i + 1]!.trim());
  }
  return blocks.length === n ? blocks : null;
};

const toTranslatorError = (err: unknown): Error => {
  const status = (err as { statusCode?: number }).statusCode;
  if (status === 401 || status === 403) return new Error(ErrorCodes.UNAUTHORIZED);
  return err instanceof Error ? err : new Error(String(err));
};

export const createOpenAICompatibleTranslator = (config: CustomTranslator): TranslationProvider => {
  const pending = new Map<Chat, PendingBatch>();
  const queue: PendingBatch[] = [];
  let inflight = 0;
  // A book keeps its session while the app is open, so a service can route and
  // cache by it. The prompt needn't name the book.
  const chats = new Map<string, Chat>();
  const chatOf = (system: string, context?: TranslationContext) => {
    const key = JSON.stringify([system, context?.bookTitle, context?.bookAuthor]);
    const chat = chats.get(key) ?? { system, session: randomMd5() };
    chats.set(key, chat);
    return chat;
  };
  // Apple's on-device model shares a small window between input and reply.
  let maxBatchChars = MAX_BATCH_CHARS;

  const renderSystem = (sourceLang: string, targetLang: string, context?: TranslationContext) =>
    renderPrompt(getPromptTemplate(context?.promptId), {
      sourceLang,
      targetLang,
      bookTitle: context?.bookTitle,
      bookAuthor: context?.bookAuthor,
    });

  const callModel = async (chat: Chat, rules: string, prompt: string): Promise<string> => {
    // Not AbortSignal.timeout: tauriFetch cancels from the signal's abort
    // listener without handling the result, so a timer that fires after the
    // reply leaves an unhandled "resource id is invalid" rejection.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const text = await generateChatText(config, {
        system: `${chat.system}\n\n${rules}`,
        prompt,
        session: chat.session,
        maxRetries: 2,
        abortSignal: controller.signal,
      });
      return stripReasoning(text);
    } catch (err) {
      throw toTranslatorError(err);
    } finally {
      clearTimeout(timer);
    }
  };

  const translateBatch = async (chat: Chat, items: Item[]) => {
    if (items.length === 1) {
      items[0]!.resolve(await callModel(chat, SINGLE_RULES, items[0]!.text));
      return;
    }
    const prompt = items.map((item, i) => `[${i + 1}]\n${item.text}`).join('\n\n');
    const reply = await callModel(chat, batchRules(items.length), prompt);
    const blocks = splitNumbered(reply, items.length);
    if (blocks) {
      items.forEach((item, i) => item.resolve(blocks[i]!));
      return;
    }
    // The model merged or dropped blocks; translate one by one instead.
    await Promise.all(
      items.map(async (item) => {
        try {
          item.resolve(await callModel(chat, SINGLE_RULES, item.text));
        } catch (err) {
          item.reject(err);
        }
      }),
    );
  };

  const pump = () => {
    while (inflight < MAX_INFLIGHT_BATCHES && queue.length > 0) {
      const batch = queue.shift()!;
      const items = batch.items.filter((item) => !item.cancelled);
      if (items.length === 0) continue;
      inflight++;
      translateBatch(batch.chat, items)
        .catch((err) => items.forEach((item) => item.reject(err)))
        .finally(() => {
          inflight--;
          pump();
        });
    }
  };

  const flush = (chat: Chat) => {
    const batch = pending.get(chat);
    if (!batch) return;
    clearTimeout(batch.timer);
    pending.delete(chat);
    queue.push(batch);
    pump();
  };

  const enqueue = (chat: Chat, item: Item) => {
    const batch = pending.get(chat);
    if (
      batch &&
      (batch.items.length >= MAX_BATCH_ITEMS || batch.chars + item.text.length > maxBatchChars)
    ) {
      flush(chat);
    }
    let current = pending.get(chat);
    if (!current) {
      current = { chat, items: [], chars: 0 };
      current.timer = setTimeout(() => flush(chat), BATCH_DELAY_MS);
      pending.set(chat, current);
    }
    current.items.push(item);
    current.chars += item.text.length;
  };

  return {
    name: `${CUSTOM_TRANSLATOR_PREFIX}${config.id}`,
    label: config.name,
    concurrency: 16,
    getCacheKey: (sourceLang, targetLang, context) =>
      `${CUSTOM_TRANSLATOR_PREFIX}${config.id}#${md5Fingerprint(
        [config.model, renderSystem(sourceLang, targetLang, context)]
          // Only when set, to keep the translations cached before it existed.
          .concat(config.extraBody || [])
          .join('\n'),
      )}`,
    translate: async (texts, sourceLang, targetLang, _token, _useCache, signal, context) => {
      signal?.throwIfAborted();
      const onDevice = config.type === 'apple-intelligence';
      if (onDevice) {
        maxBatchChars = onDeviceInputChars((await prepareOnDevice(targetLang)).contextSize);
        signal?.throwIfAborted();
      }
      const chat = chatOf(renderSystem(sourceLang, targetLang, context), context);
      const items: Item[] = [];
      const queueText = (text: string) =>
        new Promise<string>((resolve, reject) => {
          const item: Item = { text, resolve, reject };
          items.push(item);
          enqueue(chat, item);
        });
      // Chinese and Japanese run sentences together; other languages space them.
      const joiner = /^(zh|ja)\b/i.test(targetLang) ? '' : ' ';
      const results = texts.map((text) => {
        if (!text?.trim()) return Promise.resolve(text);
        // Apple's small window can't take a long paragraph whole.
        if (onDevice && text.length > maxBatchChars) {
          return Promise.all(splitForOnDevice(text, maxBatchChars).map(queueText)).then((parts) =>
            parts.join(joiner),
          );
        }
        return queueText(text);
      });
      const all = Promise.all(results);
      if (!signal) return all;
      return new Promise<string[]>((resolve, reject) => {
        const onAbort = () => {
          items.forEach((item) => (item.cancelled = true));
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        all.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    },
  };
};
