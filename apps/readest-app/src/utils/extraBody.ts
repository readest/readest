/** Replaces `{{name}}` in every string of a JSON value. */
export const fillPlaceholders = <T>(value: T, vars: Record<string, string>): T => {
  const fill = (v: unknown): unknown => {
    if (typeof v === 'string') {
      return Object.entries(vars).reduce((s, [name, to]) => s.split(`{{${name}}}`).join(to), v);
    }
    if (Array.isArray(v)) return v.map(fill);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([key, item]) => [key, fill(item)]));
  };
  return fill(value) as T;
};

/** The JSON object typed as a service's extra request fields; null when it isn't one. */
export const parseExtraBody = (text: string | undefined): Record<string, unknown> | null => {
  if (!text?.trim()) return {};
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * A request body with a service's extra fields over it. A field set to null is
 * left out, so `{"voice": null, "voice_id": "{{voice}}"}` renames one.
 */
export const withExtraBody = (
  body: Record<string, unknown>,
  extraBody: string | undefined,
  vars: Record<string, string>,
): Record<string, unknown> => {
  const extra = parseExtraBody(extraBody) ?? {};
  const merged = { ...body, ...fillPlaceholders(extra, vars) };
  for (const key of Object.keys(extra)) if (extra[key] === null) delete merged[key];
  return merged;
};
