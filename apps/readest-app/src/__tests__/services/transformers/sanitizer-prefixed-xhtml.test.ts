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

  it('leaves a chapter without prefixed elements as it was', async () => {
    // An `xmlns:m` declaration with no prefixed element under it changes nothing: the
    // chapter keeps its declaration and its unprefixed MathML.
    const plain = chapter(
      '<p xmlns:m="http://www.w3.org/1998/Math/MathML">Hello <em>world</em></p>' +
        '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>y</mi></math>',
    );

    const plainOut = await sanitize(plain);
    const doc = parse(plainOut);
    expect(plainOut).toContain('xmlns:m="http://www.w3.org/1998/Math/MathML"');
    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('y');
    expect(doc.getElementsByTagName('em')[0]?.textContent).toBe('world');
  });

  it('keeps MathML written with a non-ASCII prefix', async () => {
    // XML names allow non-ASCII letters; the prefix is read from its declaration.
    const body =
      '<p xmlns:mé="http://www.w3.org/1998/Math/MathML"><mé:math><mé:mi>x</mé:mi>' +
      '</mé:math></p>';
    const result = await sanitize(chapter(body));
    const doc = parse(result);

    expect(doc.getElementsByTagNameNS(MATHML_NS, 'math')).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('x');
  });

  it('sanitizes a prefixed chapter exactly as the same chapter written unprefixed', async () => {
    // Only the prefixed tags change, so the rest of the chapter parses as before: an inline
    // stylesheet keeps `p > span`, and a self-closing `<a/>` and a table in a paragraph
    // keep the shape saved reading positions and highlights point into.
    const head =
      '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n' +
      '<html xmlns="http://www.w3.org/1999/xhtml">' +
      '<head><title>t</title><style>p > span { color: red }</style></head><body>' +
      '<a id="p1"/><p>before<table><tr><td>c</td></tr></table>after</p>';
    const formula = (m: string) =>
      `<p xmlns:m="${MATHML_NS}"><${m}math><${m}msub><${m}mi>t</${m}mi>` +
      `<${m}mn>1</${m}mn></${m}msub></${m}math></p>`;

    const prefixed = await sanitize(`${head}${formula('m:')}</body></html>`);

    expect(prefixed).toBe(await sanitize(`${head}${formula('')}</body></html>`));
    expect(parse(prefixed).getElementsByTagNameNS(MATHML_NS, 'msub')).toHaveLength(1);
  });

  it('leaves prefixed elements of other namespaces as they were', async () => {
    // Word's `<o:p>` is not an HTML `<p>`: renamed, it would close the paragraph around it.
    const body =
      '<p class="MsoNormal" xmlns:o="urn:schemas-microsoft-com:office:office">a<o:p></o:p> b</p>' +
      '<p xmlns:m="http://www.w3.org/1998/Math/MathML"><m:math><m:mi>x</m:mi></m:math></p>';
    const doc = parse(await sanitize(chapter(body)));

    expect(doc.querySelector('p.MsoNormal')?.textContent).toBe('a b');
    expect(doc.getElementsByTagNameNS(MATHML_NS, 'mi')[0]?.textContent).toBe('x');
  });

  it('sanitizes a prefixed chapter that is not well-formed XML', async () => {
    // `<m:math>` is never closed; the text/html parse tolerates it and still strips the script.
    const body =
      '<p xmlns:m="http://www.w3.org/1998/Math/MathML"><m:math><m:mi>a</m:mi>' +
      '<script>alert(1)</script></p>';
    const result = await sanitize(chapter(body));

    expect(result).not.toContain('script');
    expect(result).toContain('a');
  });
});
