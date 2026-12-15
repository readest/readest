import { describe, expect, it } from 'vitest';
import { sanitizeSvg } from '@/services/transformers/sanitizer';

describe('SVG content document sanitization', () => {
  it('removes executable SVG content and preserves the SVG document', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 800 1200" onload="alert(1)">
      <script href="data:text/javascript,alert(1)" xlink:href="data:text/javascript,alert(1)"/>
      <foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" srcdoc="evil"/></foreignObject>
      <a href="javascript:alert(1)"><text x="30" y="50">Chapter</text></a>
      <image href="blob:https://reader.example/cover" width="800" height="1200"/>
    </svg>`;
    const doc = new DOMParser().parseFromString(sanitizeSvg(svg), 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.localName).toBe('svg');
    expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 800 1200');
    expect(doc.querySelector('script, iframe, foreignObject, [onload]')).toBeNull();
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(doc.querySelector('text')?.textContent).toBe('Chapter');
    expect(doc.querySelector('image')?.getAttribute('href')).toBe(
      'blob:https://reader.example/cover',
    );
  });
  it('preserves local glyph references while discarding references to other documents', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
      <defs><path id="glyph" d="M1 1h8v8z"/></defs>
      <use href="#glyph" transform="translate(10 10)"/>
      <use xlink:href="#glyph" x="30"/>
      <use href="https://example.invalid/glyphs.svg#glyph"/>
      <use href="#glyph" xlink:href="glyphs.svg#glyph"/>
    </svg>`;
    const doc = new DOMParser().parseFromString(sanitizeSvg(svg), 'image/svg+xml');
    const uses = [...doc.querySelectorAll('use')];
    expect(uses).toHaveLength(2);
    expect(uses[0]?.getAttribute('href')).toBe('#glyph');
    expect(uses[0]?.getAttribute('transform')).toBe('translate(10 10)');
    expect(uses[1]?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('#glyph');
    expect(uses[1]?.getAttribute('x')).toBe('30');
    expect(doc.getElementById('glyph')?.localName).toBe('path');
  });

  it('fails closed for malformed SVG', () => {
    expect(sanitizeSvg('<svg><script>')).toBe('');
  });

  it('keeps a namespace-prefixed root and its prefixed children', () => {
    const svg = `<s:svg xmlns:s="http://www.w3.org/2000/svg" viewBox="0 0 40 40">
      <s:rect width="40" height="40"/>
      <s:text x="4" y="20">Chapter</s:text>
    </s:svg>`;
    const doc = new DOMParser().parseFromString(sanitizeSvg(svg), 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.localName).toBe('svg');
    expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 40 40');
    expect(doc.querySelector('rect')?.getAttribute('width')).toBe('40');
    expect(doc.querySelector('text')?.textContent).toBe('Chapter');
  });

  it('still removes executable content under a namespace prefix', () => {
    const svg = `<s:svg xmlns:s="http://www.w3.org/2000/svg" onload="alert(1)">
      <s:script>alert(1)</s:script>
      <s:foreignObject><s:iframe xmlns:s="http://www.w3.org/1999/xhtml" srcdoc="evil"/></s:foreignObject>
      <s:a href="javascript:alert(1)"><s:text x="1" y="2">Chapter</s:text></s:a>
    </s:svg>`;
    const doc = new DOMParser().parseFromString(sanitizeSvg(svg), 'image/svg+xml');
    expect(doc.querySelector('script, iframe, foreignObject, [onload]')).toBeNull();
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(doc.querySelector('text')?.textContent).toBe('Chapter');
  });

  it('removes a prefixed <use> whose foreign-namespace attribute looks like a local href', () => {
    const svg = `<s:svg xmlns:s="http://www.w3.org/2000/svg" xmlns:x="urn:x">
      <s:use x:href="#a" href="https://evil.example/e.svg#b"/>
    </s:svg>`;
    const doc = new DOMParser().parseFromString(sanitizeSvg(svg), 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.querySelector('use')).toBeNull();
  });

  it('keeps a prefixed attribute whose local name is the reserved xmlns', () => {
    const svg = `<s:svg xmlns:s="http://www.w3.org/2000/svg" xmlns:a="urn:meta" viewBox="0 0 40 40">
      <s:rect a:xmlns="metadata" width="40" height="40"/>
    </s:svg>`;
    const doc = new DOMParser().parseFromString(sanitizeSvg(svg), 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.localName).toBe('svg');
    expect(doc.querySelector('rect')?.getAttribute('width')).toBe('40');
  });
});
