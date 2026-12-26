import { afterEach, describe, expect, it } from 'vitest';
import 'foliate-js/view.js';
import { Overlayer } from 'foliate-js/overlayer.js';

// readest/readest#8862: a highlight made in an open <details> stayed painted
// after the section was closed, over the text that moved into its place.
// Chromium hides a closed section's content with content-visibility, which
// keeps its layout, so a range there still returns the rects it would have
// if shown.

type Rect = { left: number; top: number; right: number; bottom: number };

// Draws nothing; keeps the rects the overlayer painted last for `key`.
const painted = new Map<string, Rect[]>();
const record = (key: string) => (rects: Rect[]) => {
  painted.set(key, rects);
  return document.createElementNS('http://www.w3.org/2000/svg', 'g');
};

let container: HTMLDivElement | null = null;
let view: (HTMLElement & { open(book: unknown): Promise<void>; renderer: HTMLElement }) | null =
  null;
let frame: HTMLIFrameElement | null = null;

afterEach(() => {
  container?.remove();
  view?.remove();
  frame?.remove();
  container = view = frame = null;
  painted.clear();
});

const setup = (html: string) => {
  container = document.createElement('div');
  Object.assign(container.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '600px',
    font: '20px/30px sans-serif',
  });
  container.innerHTML = html;
  document.body.append(container);
  const overlayer = new Overlayer(document);
  container.append(overlayer.element);
  return overlayer;
};

const contents = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range;
};

const $ = (selector: string) => container!.querySelector(selector)!;

describe('Overlayer: text in a closed section (#8862)', () => {
  it('paints nothing for text in a closed section, and paints it again when open', () => {
    const overlayer = setup(
      '<details open><summary>Summary</summary><p id="t">Hidden text</p></details><p>After</p>',
    );
    overlayer.add('h', contents($('#t')), record('h'));
    expect(painted.get('h')).toHaveLength(1);

    ($('details') as HTMLDetailsElement).open = false;
    overlayer.redraw();
    expect(painted.get('h')).toEqual([]);

    ($('details') as HTMLDetailsElement).open = true;
    overlayer.redraw();
    expect(painted.get('h')).toHaveLength(1);
  });

  it('paints nothing for text, an image or a wrapper with no box right inside it', () => {
    const overlayer = setup(
      '<details><summary>Summary</summary>Loose text' +
        '<img id="img" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2220%22 height=%2220%22/%3E">' +
        '<span id="wrap" style="display:contents">Wrapped text</span></details>',
    );
    const details = $('details');
    const loose = document.createRange();
    loose.selectNodeContents(details.childNodes[1]!);
    overlayer.add('loose', loose, record('loose'));
    const img = document.createRange();
    img.selectNode($('#img'));
    overlayer.add('img', img, record('img'));
    overlayer.add('wrap', contents($('#wrap')), record('wrap'));

    expect(painted.get('loose'), 'loose text').toEqual([]);
    expect(painted.get('img'), 'image').toEqual([]);
    expect(painted.get('wrap'), 'display: contents wrapper').toEqual([]);
  });

  it('still paints the summary of a closed section', () => {
    const overlayer = setup('<details><summary><span>Summary</span></summary><p>x</p></details>');
    overlayer.add('s', contents($('summary')), record('s'));
    expect(painted.get('s')).toHaveLength(1);
  });

  it('paints only the shown part of a highlight that runs into a closed section', () => {
    const overlayer = setup(
      '<p id="a">Before</p><details><summary>Summary</summary><p id="b">Hidden</p></details>',
    );
    const range = document.createRange();
    range.setStart($('#a').firstChild!, 0);
    range.setEnd($('#b').firstChild!, 6);
    overlayer.add('h', range, record('h'));
    // "Before" and "Summary"; nothing for "Hidden"
    const rects = painted.get('h')!;
    expect(rects).toHaveLength(2);
    const hidden = $('#b').getBoundingClientRect();
    for (const r of rects) expect(r.top).toBeLessThan(hidden.top);
  });

  it('paints nothing for text in a closed section nested in an open one', () => {
    const overlayer = setup(
      '<details open><summary>Outer</summary><p id="shown">Shown</p>' +
        '<details><summary>Inner</summary><p id="t">Hidden</p></details></details>',
    );
    overlayer.add('t', contents($('#t')), record('t'));
    overlayer.add('shown', contents($('#shown')), record('shown'));
    expect(painted.get('t')).toEqual([]);
    expect(painted.get('shown')).toHaveLength(1);
  });

  it('paints nothing for text hidden by content-visibility or hidden=until-found', () => {
    const overlayer = setup(
      '<div style="content-visibility:hidden">Direct<p id="deep">Deep</p></div>' +
        '<div id="found" hidden="until-found">Found</div>',
    );
    const direct = document.createRange();
    direct.selectNodeContents($('div').firstChild!);
    overlayer.add('direct', direct, record('direct'));
    overlayer.add('deep', contents($('#deep')), record('deep'));
    overlayer.add('found', contents($('#found')), record('found'));
    expect(painted.get('direct')).toEqual([]);
    expect(painted.get('deep')).toEqual([]);
    expect(painted.get('found')).toEqual([]);
  });

  it('still paints text whose parent has no box of its own, and content-visibility: auto', () => {
    const overlayer = setup(
      '<p><span id="c" style="display:contents">Contents</span></p>' +
        '<div id="auto" style="content-visibility:auto">Auto</div>',
    );
    overlayer.add('c', contents($('#c')), record('c'));
    overlayer.add('auto', contents($('#auto')), record('auto'));
    expect(painted.get('c'), 'display: contents').toHaveLength(1);
    expect(painted.get('auto'), 'content-visibility: auto').toHaveLength(1);
  });
});

describe('View: a section that opens or closes redraws the highlights (#8862)', () => {
  it('moves a highlight below the section with its text, and hides the one inside', async () => {
    view = document.createElement('foliate-view') as typeof view;
    document.body.append(view!);
    await view!.open({
      dir: 'ltr',
      rendition: { layout: 'pre-paginated', viewport: { width: 600, height: 900 } },
      sections: [{ linear: 'yes', load: async () => ({ src: 'srcdoc', data: '<p>x</p>' }) }],
    });
    frame = document.createElement('iframe');
    frame.style.height = '600px';
    frame.srcdoc =
      '<!doctype html><body style="margin:0;font:20px/30px sans-serif">' +
      '<details open><summary>Summary</summary><p id="in">Inside</p></details>' +
      '<p id="below">Below</p></body>';
    document.body.append(frame);
    await new Promise((resolve) => frame!.addEventListener('load', resolve, { once: true }));
    const doc = frame.contentDocument!;

    let layer!: Overlayer;
    view!.renderer.dispatchEvent(
      new CustomEvent('create-overlayer', {
        detail: { doc, index: 0, attach: (o: Overlayer) => (layer = o) },
      }),
    );
    const range = (id: string) => {
      const r = doc.createRange();
      r.selectNodeContents(doc.getElementById(id)!);
      return r;
    };
    layer.add('in', range('in'), record('in'));
    layer.add('below', range('below'), record('below'));
    const before = painted.get('below')![0]!.top;

    const details = doc.querySelector('details')!;
    const toggled = new Promise((resolve) =>
      details.addEventListener('toggle', resolve, { once: true }),
    );
    details.open = false;
    await toggled;

    expect(painted.get('in')).toEqual([]);
    const now = range('below').getClientRects()[0]!.top;
    expect(now).toBeLessThan(before);
    expect(painted.get('below')![0]!.top).toBeCloseTo(now, 0);
  });
});
