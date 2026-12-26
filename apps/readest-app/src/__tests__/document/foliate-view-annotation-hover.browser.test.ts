import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'foliate-js/view.js';
import { Overlayer } from 'foliate-js/overlayer.js';

// The reader's bars let the pointer through while it is over a highlight, so
// the view has to say when that starts and when it ends (readest#8596).

type Layer = { add(key: string, range: Range, draw: unknown): void };
type View = HTMLElement & {
  open(book: unknown): Promise<void>;
  renderer: HTMLElement & { getContents(): { doc: Document }[] };
  annotationHovered: boolean;
};

let view: View;
let frame: HTMLIFrameElement;
let doc: Document;
let contents: { doc: Document }[];
const hoverChanged = vi.fn();

beforeEach(async () => {
  hoverChanged.mockReset();
  view = document.createElement('foliate-view') as View;
  document.body.append(view);
  await view.open({
    dir: 'ltr',
    rendition: { layout: 'pre-paginated', viewport: { width: 600, height: 900 } },
    sections: [{ linear: 'yes', load: async () => ({ src: 'srcdoc', data: '<p>x</p>' }) }],
  });
  frame = document.createElement('iframe');
  frame.srcdoc =
    '<!doctype html><p id="p" style="margin:0">Highlighted</p><p style="margin-top:80px">Plain</p>';
  document.body.append(frame);
  await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  doc = frame.contentDocument!;
  contents = [{ doc }];
  view.renderer.getContents = () => contents;
  const range = doc.createRange();
  range.selectNodeContents(doc.getElementById('p')!);
  view.renderer.dispatchEvent(
    new CustomEvent('create-overlayer', {
      detail: {
        doc,
        index: 0,
        attach: (layer: Layer) => layer.add('highlight', range, Overlayer.highlight),
      },
    }),
  );
  view.addEventListener('hover-annotation', hoverChanged);
  // The view skips moves within 200 ms of the last one it tested, and takes the
  // page's start for one. A fast load gets here sooner than that.
  await vi.waitUntil(() => performance.now() >= 200);
});

afterEach(() => {
  view.remove();
  frame.remove();
});

const moveTo = (clientY: number) =>
  doc.body.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY }));
const moveOnHighlight = () => moveTo(5);

describe('View annotation hover', () => {
  it('starts over an annotation, with the hand cursor', () => {
    moveOnHighlight();
    expect(doc.body.style.cursor).toBe('pointer');
    expect(view.annotationHovered).toBe(true);
    expect(hoverChanged).toHaveBeenCalledTimes(1);
  });

  it('ends on the first move off the annotation, however soon it comes', () => {
    moveOnHighlight();
    moveTo(100);
    expect(doc.body.style.cursor).toBe('');
    expect(view.annotationHovered).toBe(false);
    expect(hoverChanged).toHaveBeenCalledTimes(2);
  });

  it('ends when the pointer leaves the page straight from the annotation', () => {
    moveOnHighlight();
    doc.documentElement.dispatchEvent(new MouseEvent('mouseleave'));
    expect(doc.body.style.cursor).toBe('');
    expect(view.annotationHovered).toBe(false);
    expect(hoverChanged).toHaveBeenCalledTimes(2);
  });

  it('ends when a page turn takes the annotation away', () => {
    moveOnHighlight();
    contents = [];
    view.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { index: 0, fraction: 0 } }));
    expect(view.annotationHovered).toBe(false);
    expect(hoverChanged).toHaveBeenCalledTimes(2);
  });
});
