/**
 * Escapes the bare ampersands some OPDS servers leave in their feeds (for
 * example `?a=1&b=2` in an href), which XML parsers reject. CDATA sections are
 * left alone. The proxy applies it to the feeds it relays; parseOPDSXML applies
 * it to the ones fetched directly.
 */
export const repairOPDSXML = (text: string): string => {
  let out = '';
  let inCdata = false;
  for (let i = 0; i < text.length; i++) {
    if (!inCdata && text.startsWith('<![CDATA[', i)) {
      inCdata = true;
      out += '<![CDATA[';
      i += '<![CDATA['.length - 1;
      continue;
    }
    if (inCdata && text.startsWith(']]>', i)) {
      inCdata = false;
      out += ']]>';
      i += ']]>'.length - 1;
      continue;
    }
    if (
      !inCdata &&
      text[i] === '&' &&
      !text.slice(i).match(/^&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/)
    ) {
      out += '&amp;';
      continue;
    }
    out += text[i];
  }
  return out;
};
