import { describe, expect, it } from 'vitest';
import type { ViewSettings } from '@/types/book';
import type { TransformContext } from '@/services/transformers/types';
import { sanitizerTransformer } from '@/services/transformers/sanitizer';

// A namespace prefix names a namespace, not a different element: `<m:math>` is the MathML
// `<math>` and `<svg:svg>` is the SVG `<svg>`. DOMPurify parses a chapter as text/html,
// which does not resolve prefixes, so the prefixed element becomes an unknown HTML tag and
// is dropped with its children — the formula is left as plain text (issue #8861).
const sanitize = (content: string) =>
  sanitizerTransformer.transform({
    bookKey: 'test-book',
    viewSettings: { allowScript: false } as ViewSettings,
    userLocale: 'en',
    isFixedLayout: false,
    content,
    transformers: ['sanitizer'],
  } as TransformContext);

const chapter = (body: string) =>
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head>' +
  `<body>${body}</body></html>`;

const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const SVG_NS = 'http://www.w3.org/2000/svg';

const FORMULA =
  '<p xmlns:m="http://www.w3.org/1998/Math/MathML"><span class="formula-inline">' +
  '<m:math display="inline"><m:mrow><m:mi>f</m:mi><m:mo>(</m:mo>' +
  '<m:msub><m:mi>t</m:mi><m:mn>1</m:mn></m:msub><m:mo>)</m:mo><m:mi>S</m:mi>' +
  '</m:mrow></m:math></span></p>';

const parse = (result: string) => new DOMParser().parseFromString(result, 'text/html');

describe('sanitizerTransformer on chapters with namespace-prefixed elements', () => {
  it('keeps a prefixed MathML formula with its structure', async () => {
    const result = await sanitize(chapter(FORMULA));
    const doc = parse(result);

    const math = doc.getElementsByTagNameNS(MATHML_NS, 'math')[0];
    expect(math).toBeDefined();
    expect(math?.getAttribute('display')).toBe('inline');
    expect(math?.getElementsByTagNameNS(MATHML_NS, 'msub').length).toBe(1);
    expect(math?.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('f');
    expect(math?.getElementsByTagNameNS(MATHML_NS, 'mn')[0]?.textContent).toBe('1');
  });

  it('keeps an inline prefixed SVG drawing in a chapter', async () => {
    const body =
      '<div xmlns:svg="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
      '<svg:svg viewBox="0 0 788 1200"><svg:image width="788" height="1200" ' +
      'xlink:href="../images/cover.jpg"/></svg:svg></div>';
    const result = await sanitize(chapter(body));
    const doc = parse(result);

    const svg = doc.getElementsByTagNameNS(SVG_NS, 'svg')[0];
    expect(svg?.getAttribute('viewBox')).toBe('0 0 788 1200');
    const image = svg?.getElementsByTagNameNS(SVG_NS, 'image')[0];
    // jsdom's XMLSerializer renames an xlink attribute's prefix (`ns1:href`), so match on
    // the attribute's local name and value rather than on the prefix it was written with.
    const href = [...(image?.attributes ?? [])].find((attr) => attr.name.endsWith(':href'));
    expect(href?.value).toBe('../images/cover.jpg');
  });

  it('still removes executable content written under a prefix', async () => {
    const body =
      '<div xmlns:svg="http://www.w3.org/2000/svg">' +
      '<svg:svg onload="alert(1)"><svg:script>alert(2)</svg:script>' +
      '<svg:rect width="10" height="10"/></svg:svg>' +
      '<svg:iframe xmlns:svg="http://www.w3.org/1999/xhtml" srcdoc="evil"/></div>';
    const result = await sanitize(chapter(body));

    expect(result).not.toContain('script');
    expect(result).not.toContain('onload');
    expect(result).not.toContain('srcdoc');
    expect(result).not.toContain('iframe');
    const doc = parse(result);
    expect(doc.getElementsByTagNameNS(SVG_NS, 'rect').length).toBe(1);
  });

  it('keeps epub: attributes and plain markup in a prefixed chapter', async () => {
    const body =
      '<aside xmlns:epub="http://www.idpf.org/2007/ops" epub:type="footnote">' +
      '<p xmlns:m="http://www.w3.org/1998/Math/MathML"><m:math><m:mi>x</m:mi></m:math></p>' +
      '</aside>';
    const result = await sanitize(chapter(body));
    const doc = parse(result);

    const aside = doc.getElementsByTagName('aside')[0];
    expect(aside?.getAttribute('epub:type')).toBe('footnote');
    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('x');
  });

  it('leaves a chapter without prefixed elements on the text/html path', async () => {
    // An `xmlns:m` declaration with no prefixed element under it is an ordinary attribute
    // of the old path: only a chapter that really carries a prefixed element is re-written,
    // so this one keeps its declaration and its unprefixed MathML untouched.
    const plain = chapter(
      '<p xmlns:m="http://www.w3.org/1998/Math/MathML">Hello <em>world</em></p>' +
        '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>y</mi></math>',
    );

    const plainOut = await sanitize(plain);
    const doc = parse(plainOut);
    expect(plainOut).toContain('xmlns:m="http://www.w3.org/1998/Math/MathML"');
    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('y');
    expect(doc.getElementsByTagName('em')[0]?.textContent).toBe('world');

    // A chapter that does carry one loses the declaration along with the prefix.
    const prefixedOut = await sanitize(
      chapter(
        '<p xmlns:m="http://www.w3.org/1998/Math/MathML"><m:math><m:mi>y</m:mi></m:math></p>',
      ),
    );
    expect(prefixedOut).not.toContain('xmlns:m');
    expect(parse(prefixedOut).getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('y');
  });

  it('keeps MathML written with a non-ASCII prefix', async () => {
    // XML names allow non-ASCII letters; a detection regex limited to ASCII would miss
    // `mé:math`, leave the element alone and let DOMPurify drop the formula.
    const body =
      '<p xmlns:mé="http://www.w3.org/1998/Math/MathML"><mé:math><mé:mi>x</mé:mi>' +
      '</mé:math></p>';
    const result = await sanitize(chapter(body));
    const doc = parse(result);

    expect(doc.getElementsByTagNameNS(MATHML_NS, 'math')).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('x');
  });

  it('removes a declaration only inside the scope where nothing uses it', async () => {
    // `epub` is MathML on the paragraph and EPUB on the aside. A document-wide "prefix
    // is used somewhere" check keeps the MathML declaration, and XMLSerializer then
    // renames the rebuilt `<math>` back to `<epub:math>`, which DOMPurify drops.
    const body =
      '<p xmlns:epub="http://www.w3.org/1998/Math/MathML"><epub:math><epub:mi>x</epub:mi>' +
      '</epub:math></p>' +
      '<aside xmlns:epub="http://www.idpf.org/2007/ops"><p epub:type="footnote">y</p></aside>';
    const result = await sanitize(chapter(body));
    const doc = parse(result);

    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('x');
    expect(doc.querySelector('aside p')?.getAttribute('epub:type')).toBe('footnote');
    const paragraph = doc.getElementsByTagName('p')[0];
    expect([...(paragraph?.attributes ?? [])].some((a) => a.name === 'xmlns:epub')).toBe(false);
  });

  it('falls back to the plain sanitizer when a prefixed chapter is not well-formed XML', async () => {
    // Genuinely malformed: `<m:math>` is never closed, so the XML parse must fail and
    // the text/html path has to run — and still strip the script while keeping the text.
    const body =
      '<p xmlns:m="http://www.w3.org/1998/Math/MathML"><m:math><m:mi>a</m:mi>' +
      '<script>alert(1)</script></p>';
    const result = await sanitize(chapter(body));

    expect(result).not.toContain('script');
    expect(result).toContain('a');
  });
});
