export type CustomHeaders = Record<string, string>;

/**
 * RFC 7230 token characters — the only ones an HTTP header name may
 * contain. `new Headers()` and `fetch` throw a TypeError on anything else
 * (`My Header` with a space is the easy mistake), and KOSyncClient's
 * per-request try/catch swallows that into a console error, so the sync
 * loop would just stop working with no user-visible signal.
 *
 * Screened in two places: `parseCustomHeadersInput` rejects it so the
 * form shows an actionable error, and `normalizeCustomHeaders` drops it
 * so values that never went through the parser — settings written by an
 * older build, hand-edited config, a value pulled from another device —
 * can't take the request path down either.
 */
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE_CONTROL_CHARS = /[^\t\x20-\x7e\x80-\xff]/;

const isValidHeaderName = (name: string): boolean => HEADER_NAME_PATTERN.test(name);
const isValidHeaderValue = (value: string): boolean =>
  value.length > 0 && !HEADER_VALUE_CONTROL_CHARS.test(value);

export const normalizeCustomHeaders = (headers?: CustomHeaders | null): CustomHeaders => {
  return Object.fromEntries(
    Object.entries(headers ?? {})
      .map(([key, value]) => [key.trim(), String(value).trim()] as const)
      .filter(([key, value]) => isValidHeaderName(key) && isValidHeaderValue(value)),
  );
};

export const hasCustomHeaders = (headers?: CustomHeaders | null): boolean => {
  return Object.keys(normalizeCustomHeaders(headers)).length > 0;
};

type HeaderTranslator = (key: string, params?: Record<string, string | number>) => string;
const defaultTranslator: HeaderTranslator = (key, params) =>
  key.replace(/\{\{(\w+)\}\}/g, (_, k) => String(params?.[k] ?? ''));

export const parseCustomHeadersInput = (
  input: string,
  _: HeaderTranslator = defaultTranslator,
): { headers: CustomHeaders; error?: string } => {
  const headers: CustomHeaders = {};

  for (const [index, rawLine] of input.split('\n').entries()) {
    const line = rawLine.trim();
    if (!line) continue;

    const separatorIndex = line.indexOf(':');
    if (separatorIndex <= 0) {
      return {
        headers: {},
        error: _('Custom header line {{line}} must use the format "Header-Name: value".', {
          line: index + 1,
        }),
      };
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();

    if (!key || !value) {
      return {
        headers: {},
        error: _('Custom header line {{line}} must include both a name and a value.', {
          line: index + 1,
        }),
      };
    }

    if (!isValidHeaderName(key)) {
      return {
        headers: {},
        error: _('Custom header line {{line}} has an invalid header name.', { line: index + 1 }),
      };
    }

    if (HEADER_VALUE_CONTROL_CHARS.test(value)) {
      return {
        headers: {},
        error: _('Custom header line {{line}} contains invalid control characters.', {
          line: index + 1,
        }),
      };
    }

    headers[key] = value;
  }

  return { headers };
};

export const formatCustomHeadersInput = (headers?: CustomHeaders | null): string => {
  return Object.entries(normalizeCustomHeaders(headers))
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
};

export const serializeCustomHeaders = (headers?: CustomHeaders | null): string | null => {
  const normalizedHeaders = normalizeCustomHeaders(headers);
  if (Object.keys(normalizedHeaders).length === 0) {
    return null;
  }

  return JSON.stringify(normalizedHeaders);
};

export const deserializeCustomHeaders = (value?: string | null): CustomHeaders => {
  if (!value) {
    return {};
  }

  try {
    const parsed = JSON.parse(value);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
      return {};
    }

    return normalizeCustomHeaders(parsed as CustomHeaders);
  } catch {
    return {};
  }
};
