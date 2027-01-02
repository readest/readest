import { describe, it, expect } from 'vitest';
import { parseNoteMarkdown } from '@/app/reader/utils/noteMarkdown';

/**
 * Notes are rendered with dangerouslySetInnerHTML in both the sidebar and the
 * annotation bubble popup, and they can arrive from annotation imports and
 * sync, not only from the local editor. The shared parser must therefore
 * strip active content while keeping the Markdown and KaTeX output intact.
 */
describe('parseNoteMarkdown', () => {
  it('renders GitHub-flavored markdown', () => {
    const html = parseNoteMarkdown('# Title\n\n- one\n- two\n\n~~gone~~ **bold**');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<del>gone</del>');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('keeps KaTeX MathML output, including after a line break', () => {
    const html = parseNoteMarkdown('energy\n$E=mc^2$');
    expect(html).toContain('<math');
    expect(html).toContain('<msup>');
    expect(html).toContain('class="katex"');
  });

  it('strips scripts and event handlers', () => {
    const html = parseNoteMarkdown('<script>alert(1)</script><img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
  });

  it('drops javascript: links but keeps http links', () => {
    const html = parseNoteMarkdown('[bad](javascript:alert(1)) [ok](https://example.com)');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://example.com"');
  });

  it('removes iframes, forms, styles, and inline svg', () => {
    const html = parseNoteMarkdown(
      '<iframe src="https://x"></iframe><form><input name=a></form><style>p{display:none}</style><svg onload=alert(1)></svg>',
    );
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<style');
    expect(html).not.toContain('<svg');
  });

  // M0: what image URLs survive the Markdown parse + DOMPurify round trip.
  // Notes never persist blob:/data: URLs (both are per-session), and the
  // editor only ever writes `![](attachment:<id>)` references — see
  // services/noteImages.ts — but a note arriving from sync or import could
  // still carry one, so the behaviour is pinned here.
  it('keeps https: and blob: image URLs', () => {
    const html = parseNoteMarkdown(
      '![a](https://example.com/a.png)\n\n![b](blob:https://example.com/1234)',
    );
    expect(html).toContain('<img src="https://example.com/a.png"');
    expect(html).toContain('<img src="blob:https://example.com/1234"');
  });

  it('never renders a data: image URL, from Markdown syntax or raw HTML', () => {
    const dataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const html = parseNoteMarkdown(`![diagram](${dataUrl})\n\n<img src="${dataUrl}" alt="raw">`);
    expect(html).not.toContain('data:image/png');
    expect(html).toContain('[Image: diagram]');
  });

  it('resolves attachment: references from the given image map', () => {
    const html = parseNoteMarkdown('see this ![photo](attachment:img-1) here', {
      'img-1': 'blob:https://example.com/photo',
    });
    expect(html).toContain('<img src="blob:https://example.com/photo"');
    expect(html).not.toContain('attachment:');
  });

  it('keeps a resolved Tauri asset: source, but not one written in the note', () => {
    const html = parseNoteMarkdown(
      '![photo](attachment:img-1)\n\n![raw](asset://localhost/etc/passwd)',
      { 'img-1': 'asset://localhost/Users/me/Library/Readest/note-images/img-1.png' },
    );
    expect(html).toContain(
      '<img src="asset://localhost/Users/me/Library/Readest/note-images/img-1.png"',
    );
    expect(html).not.toContain('etc/passwd');
  });

  it('shows placeholder text for an attachment whose image is not available', () => {
    const html = parseNoteMarkdown('see this ![photo](attachment:img-1) here', {});
    expect(html).not.toContain('<img');
    expect(html).not.toContain('attachment:');
    expect(html).toContain('[Image: photo]');
  });

  it('leaves image syntax in code and escaped image syntax literal', () => {
    const html = parseNoteMarkdown(
      '`![photo](attachment:img-1)`\n\n```\n![photo](attachment:img-1)\n```\n\n\\![photo](attachment:img-1)',
      { 'img-1': 'blob:https://example.com/photo' },
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('![photo](attachment:img-1)');
  });

  it('keeps unmatched image openers verbatim', () => {
    const note = `${'![unclosed '.repeat(50)}end`;
    expect(parseNoteMarkdown(note)).toContain('![unclosed');
  });
});
