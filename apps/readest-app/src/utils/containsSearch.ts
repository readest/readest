interface ContainsSearchOptions {
  matchCase: boolean;
  matchDiacritics: boolean;
}

const endsBeforeCombiningMark = (text: string, end: number) => /^\p{M}/u.test(text.slice(end));
// What folding can shorten: a dropped soft hyphen and, without matchDiacritics,
// a stripped mark or a CJK compatibility ideograph NFD maps into the BMP.
const shrinksOnFold = (value: string, matchDiacritics: boolean) =>
  matchDiacritics ? value.includes('\u00AD') : /[\u00AD\p{M}\u{2F800}-\u{2FA1F}]/u.test(value);

export const foldValue = (
  value: string,
  { matchCase, matchDiacritics }: ContainsSearchOptions,
  locale?: string,
): string => {
  // Soft hyphens are invisible break hints; never let them split a match.
  value = value.replace(/\u00AD/g, '');
  if (!matchCase) {
    try {
      value = value.toLocaleLowerCase(locale);
    } catch {
      value = value.toLowerCase();
    }
  }
  return matchDiacritics ? value : value.normalize('NFD').replace(/\p{M}/gu, '');
};

const mapOffsets = (value: string, options: ContainsSearchOptions, locale?: string) => {
  const starts: number[] = [];
  const ends: number[] = [];
  const lengths = new Map<string, number>();
  let sourceOffset = 0;
  // Turkish drops the dot of a decomposed İ and Lithuanian adds one to an
  // accented Í, so a mark after I, J or Į folds to what it adds to the letter
  // and the marks before it (`dotted`), not to what it is on its own.
  const hasDotted = /[IJĮ]\p{M}/u.test(value);
  let dotted = '';
  for (const source of value) {
    const start = sourceOffset;
    sourceOffset += source.length;
    let prefix = '';
    let key = source;
    if (hasDotted) {
      if (dotted && /\p{M}/u.test(source)) prefix = dotted;
      key = prefix + source;
      dotted = prefix || 'IJĮ'.includes(source) ? key : '';
    }
    let length = lengths.get(key);
    if (length === undefined) {
      length = foldValue(key, options, locale).length;
      if (prefix) length -= foldValue(prefix, options, locale).length;
      lengths.set(key, length);
    }
    for (let index = 0; index < length; index++) {
      starts.push(start);
      ends.push(sourceOffset);
    }
    if (!length && ends.length) {
      for (let index = ends.length - 1; index >= 0 && ends[index] === start; index--) {
        ends[index] = sourceOffset;
      }
    }
  }
  return { starts, ends };
};

export function* findContainsMatches(
  text: string,
  query: string,
  options: ContainsSearchOptions,
  locale?: string,
) {
  if (!query) return;
  if (
    options.matchCase &&
    options.matchDiacritics &&
    !text.includes('\u00AD') &&
    !query.includes('\u00AD')
  ) {
    let index = text.indexOf(query);
    while (index >= 0) {
      const end = index + query.length;
      if (!endsBeforeCombiningMark(text, end)) yield { start: index, end };
      index = text.indexOf(query, index + 1);
    }
    return;
  }

  const needle = foldValue(query, options, locale);
  if (!needle) return;
  const haystack = foldValue(text, options, locale);
  let index = haystack.indexOf(needle);
  if (index < 0) return;

  // Equal lengths imply aligned offsets only if nothing shrank: a stripped
  // mark can cancel out the expansion of a Hangul syllable.
  const offsets =
    haystack.length !== text.length || shrinksOnFold(text, options.matchDiacritics)
      ? mapOffsets(text, options, locale)
      : null;
  while (index >= 0) {
    const end = offsets?.ends[index + needle.length - 1] ?? index + needle.length;
    if (!options.matchDiacritics || !endsBeforeCombiningMark(text, end)) {
      yield { start: offsets?.starts[index] ?? index, end };
    }
    index = haystack.indexOf(needle, index + 1);
  }
}
