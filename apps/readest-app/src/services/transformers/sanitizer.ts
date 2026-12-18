import DOMPurify from 'dompurify';
import type { Transformer } from './types';
// import { diff } from '@/utils/diff';

const DOCTYPE_XHTML11 = `<!DOCTYPE html PUBLIC
"-//W3C//DTD XHTML 1.1//EN"
"http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">`;

// Legacy Persian/Arabic ebooks misuse the RLM (U+200F) as a half-space between
// the parts of a compound word (e.g. mi-ravam, ketab-ha). RLM is an invisible
// bidi control that does NOT break the cursive join, so those words render
// wrong. The correct half-space is the ZWNJ (U+200C). Swap a run of RLMs for
// ZWNJs ONLY when it sits between two Arabic-script non-digit characters: an
// RLM next to a digit is a live bidi hint (it keeps adjacent digit runs
// visually separate), and one next to Latin text or a boundary can be a
// genuine direction mark, so both are left intact. The character classes are
// the Arabic blocks minus the Arabic-Indic (U+0660-0669) and extended
// (U+06F0-06F9) digits, ending at U+FEFC to exclude the BOM. Both marks are
// single UTF-16 code units replaced one-for-one, so the text length is
// unchanged and CFIs / annotations stay valid.
const RLM_HALF_SPACE_REGEX =
  /([\u0600-\u065F\u066A-\u06EF\u06FA-\u06FF\uFB50-\uFDFF\uFE70-\uFEFC])(\u200F+)(?=[\u0600-\u065F\u066A-\u06EF\u06FA-\u06FF\uFB50-\uFDFF\uFE70-\uFEFC])/gu;

// DOMPurify's default URI allowlist plus the blob: and data: URLs that book
// resources are loaded from.
const BOOK_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

// Without data:, DOMPurify keeps data: URLs only on media tags (img, SVG image,
// source, ...), so a data: link can't navigate the app window.
const FRAGMENT_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

// Outlined lettering and SVG math draw each glyph as a <use> instance of a
// path in the same document. DOMPurify drops every <use> because one can load
// another document, so keep a <use> only when all its references are
// fragments of this document. Runs on DOMPurify's inert output, before render.
const removeNonLocalUses = (root: Element) => {
  for (const use of root.querySelectorAll('use')) {
    const references = [
      use.getAttribute('href'),
      use.getAttributeNS('http://www.w3.org/1999/xlink', 'href'),
    ].filter((href) => href !== null);
    if (!references.length || references.some((href) => !/^#[^\s#]+$/.test(href))) {
      use.remove();
    }
  }
};

// Books embed figures as <object data="fig.svg" type="image/svg+xml">SVG</object>.
// An object loads an active document, so none is kept: one that shows an image
// from the book (a blob: resource with an image type, or a data:image/ URL)
// becomes an <img>, which renders SVG inertly, with the fallback text as its alt
// (shown if the image can't load); any other object leaves only its fallback
// content. Runs on DOMPurify's inert output, before render.
const replaceObjects = (root: Element) => {
  for (const object of root.querySelectorAll('object')) {
    const data = object.getAttribute('data') ?? '';
    const type = object.getAttribute('type')?.toLowerCase() ?? '';
    const isBookImage = data.startsWith('blob:')
      ? type.startsWith('image/')
      : data.startsWith('data:image/');
    if (!isBookImage) {
      // a loop, not replaceWith(...childNodes): a huge fallback would overflow
      // the call stack, and a throw here leaves the chapter unsanitized
      while (object.firstChild) object.before(object.firstChild);
      object.remove();
      continue;
    }
    const img = object.ownerDocument.createElement('img');
    for (const { name, value } of object.attributes) {
      if (name !== 'data' && name !== 'type') img.setAttribute(name, value);
    }
    img.setAttribute('src', data);
    const alt = object.textContent?.replace(/\s+/g, ' ').trim();
    if (alt) img.setAttribute('alt', alt);
    object.replaceWith(img);
  }
};

// Markup copied out of a book document into the app window (the table viewer,
// paragraph mode) would run there with the app's privileges, and a `<style>`
// would restyle the whole app, so it is sanitized again on the way in.
export const sanitizeBookFragment = (html: string) =>
  DOMPurify.sanitize(html, {
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
    FORBID_ATTR: ['srcdoc'],
    ALLOWED_URI_REGEXP: FRAGMENT_URI_REGEXP,
  });

export const sanitizerTransformer: Transformer = {
  name: 'sanitizer',

  transform: async (ctx) => {
    const allowScript = ctx.viewSettings.allowScript;
    if (allowScript) return ctx.content;

    // Protect BiDi control characters that XMLSerializer encodes as numeric
    // character references, breaking Persian/Arabic text shaping. Both the
    // literal character and its numeric-entity form (produced by XMLSerializer)
    // must be restored to the literal after serialization, just like U+00A0.
    const result = unprefixChapterElements(ctx.content.replaceAll('&nbsp;', '&#160;'));

    const sanitized = DOMPurify.sanitize(result, {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: ['script', 'iframe', 'embed'],
      FORBID_ATTR: ['srcdoc'],
      ALLOWED_URI_REGEXP: BOOK_URI_REGEXP,
      // every <object> is replaced by replaceObjects below
      ADD_TAGS: ['link', 'meta', 'use', 'object'],
      ADD_ATTR: (attributeName: string, tagName: string) => {
        if (tagName === 'object' && attributeName === 'data') return true;
        const attrWhitelist = [
          'xmlns',
          'http-equiv',
          'content',
          'charset',
          'link',
          'vlink',
          'imt-state', // custom attribute generated by some translators
          'data-wr-footernote', // custom attribute for weread footnotes
          'zy-footnote', // custom attribute for zhangyue footnotes
          'zy-enlarge-src', // custom attribute marking zhangyue images as enlargeable/non-enlargeable
          'cfi-inert', // custom attribute to mark nodes as inert for CFI processing
          'cfi-skip', // custom attribute to mark nodes to be skipped in CFI processing
        ];
        return (
          attrWhitelist.includes(attributeName) ||
          attributeName.startsWith('xml:') ||
          attributeName.startsWith('xmlns:') ||
          attributeName.startsWith('epub:')
        );
      },
      RETURN_DOM: true,
    }) as Element;
    removeNonLocalUses(sanitized);
    replaceObjects(sanitized);

    const serializer = new XMLSerializer();
    let serialized = serializer.serializeToString(sanitized);
    serialized = serialized
      .replaceAll('&#160;', '&nbsp;')
      .replaceAll('\u00A0', '&nbsp;')
      .replaceAll('&#x200e;', '\u200E')
      .replaceAll('&#8206;', '\u200E')
      .replaceAll('&#x200f;', '\u200F')
      .replaceAll('&#8207;', '\u200F');
    serialized = serialized.replace(
      RLM_HALF_SPACE_REGEX,
      (_match, letter: string, rlms: string) => letter + '\u200C'.repeat(rlms.length),
    );
    serialized = '<?xml version="1.0" encoding="utf-8"?>' + DOCTYPE_XHTML11 + serialized;
    serialized = serialized.replace(/(<head[^>]*>)/i, '\n$1');
    serialized = serialized.replace(/(<\/body>)(<\/html>)/i, '$1\n$2');

    // console.log(`Sanitizer diff:\n${diff(result, serialized)}`);

    return serialized;
  },
};

// Manifest media types are hand-written: compare the bare lowercase type so
// `Application/XHTML+xml; charset=utf-8` is still sanitized as XHTML.
export const normalizeMediaType = (type: string | null | undefined) =>
  (type ?? '').split(';')[0]!.trim().toLowerCase();

const SECTION_DOCUMENT_TYPES = ['application/xhtml+xml', 'text/html', 'image/svg+xml'];

// A spine section loads as a top-level document in the reader iframe. Any type
// the sanitizers don't handle (XML, missing, unknown) could still render as an
// active document, so only passive media types pass through; the rest is text.
// A `+xml` subtype renders as an XML document whatever its top-level type.
export const getSectionDocumentType = (type: string) =>
  SECTION_DOCUMENT_TYPES.includes(type) ||
  (/^(image|audio|video)\//.test(type) && !type.endsWith('+xml'))
    ? type
    : 'text/plain';

// A namespace prefix names a namespace, not a different element: `<s:svg>` is the same SVG
// as `<svg>`. DOMPurify reads an in-place root's `nodeName`, which carries the prefix, so a
// prefixed root is refused outright ("root node is forbidden") and prefixed children are
// dropped. Rewriting each element to its local name in the same namespace leaves the
// drawing identical and lets the sanitizer see the tags it knows.
//
// Attributes are copied as they stand. Without its prefix, `x:href` in another namespace
// would be named `href` too, and `getAttribute('href')` could then read it in place of the
// real one, letting an external `<use>` pass `removeNonLocalUses`.
function hasPrefixedElement(root: Element): boolean {
  return root.prefix !== null || [...root.getElementsByTagName('*')].some((el) => el.prefix);
}

function dropElementPrefixes(root: Element): Element {
  const doc = root.ownerDocument;
  const rebuild = (el: Element): Element => {
    const clean = doc.createElementNS(el.namespaceURI, el.localName);
    for (const attr of [...el.attributes]) clean.setAttributeNodeNS(attr.cloneNode() as Attr);
    for (const child of [...el.childNodes]) {
      clean.appendChild(child.nodeType === 1 ? rebuild(child as Element) : child.cloneNode(true));
    }
    return clean;
  };
  const clean = rebuild(root);
  doc.replaceChild(clean, root);
  return clean;
}

// An EPUB 3 XHTML chapter can write its MathML or inline SVG with a namespace prefix:
// `<m:math>` is the MathML `<math>` and `<svg:svg>` is the SVG `<svg>`. The chapter
// sanitizer hands the markup to DOMPurify as a string, which parses it as text/html, and
// the HTML parser does not resolve namespace prefixes: the prefixed element becomes an
// unknown HTML element named "m:math" and is dropped with its children, leaving only the
// text of the formula (issue #8861).
//
// A chapter that holds a prefixed element is parsed as XML and every element rewritten to
// its local name in the same namespace before DOMPurify sees it, so the HTML parser then
// meets the `<math xmlns="...">` and `<svg xmlns="...">` it knows. Attribute prefixes are
// kept as they are: `epub:type`, `xlink:href` and `xml:lang` are names the app reads by
// prefix. Chapters without a prefixed element — and chapters that are not well-formed
// XML, which the text/html parse tolerates — keep the path they always took.
// XML names allow non-ASCII letters (`mé:math`), so the detection has to too:
// a prefix that fails this check would leave the element alone and DOMPurify would drop it.
const PREFIXED_ELEMENT_TAG = /<\/?[\p{L}_][\p{L}\p{N}\p{M}_.\-\u200C'-]*:[\p{L}_]/u;

// A declaration is only dead inside its own scope: a sibling may rebind the same prefix to
// another namespace, and that use must not keep an ancestor's declaration alive — leaving it
// lets XMLSerializer rename the rebuilt element back to its prefix and DOMPurify drops it.
function dropUnusedPrefixDeclarations(root: Element): void {
  const used = new Set<Attr>();
  const walk = (el: Element, scope: Map<string, Attr>) => {
    const own = new Map(scope);
    for (const attr of el.attributes) if (attr.prefix === 'xmlns') own.set(attr.localName, attr);
    // The element's own declarations apply to it as well as to its subtree.
    if (el.prefix) {
      const decl = own.get(el.prefix);
      if (decl) used.add(decl);
    }
    for (const attr of el.attributes)
      if (attr.prefix && attr.prefix !== 'xmlns') {
        const decl = own.get(attr.prefix);
        if (decl) used.add(decl);
      }
    for (const child of [...el.children]) walk(child, own);
  };
  walk(root, new Map());
  for (const el of [root, ...root.getElementsByTagName('*')])
    for (const attr of [...el.attributes])
      if (attr.prefix === 'xmlns' && !used.has(attr)) el.removeAttributeNode(attr);
}

function unprefixChapterElements(content: string): string {
  if (!PREFIXED_ELEMENT_TAG.test(content)) return content;
  const doc = new DOMParser().parseFromString(content, 'application/xhtml+xml');
  if (doc.querySelector('parsererror') || !doc.documentElement) return content;
  if (!hasPrefixedElement(doc.documentElement)) return content;
  const root = dropElementPrefixes(doc.documentElement);
  dropUnusedPrefixDeclarations(root);
  return new XMLSerializer().serializeToString(root);
}

// SVG spine sections are active documents too. Keep the SVG root/namespace;
// the XHTML transformer adds HTML wrappers that cannot be used for SVG blobs.
export function sanitizeSvg(content: string): string {
  const doc = new DOMParser().parseFromString(content, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') return '';
  const root = hasPrefixedElement(doc.documentElement)
    ? dropElementPrefixes(doc.documentElement)
    : doc.documentElement;
  DOMPurify.sanitize(root, {
    IN_PLACE: true,
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['use'],
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['srcdoc'],
    ALLOWED_URI_REGEXP:
      /^(?:(?:(?:f|ht)tps?|mailto|tel|blob|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  });
  removeNonLocalUses(root);
  return new XMLSerializer().serializeToString(root);
}
