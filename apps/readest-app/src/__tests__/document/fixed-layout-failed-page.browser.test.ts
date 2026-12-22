import { afterEach, describe, expect, it, vi } from 'vitest';

// Registers the <foliate-fxl> custom element (the fixed-layout / PDF renderer).
import 'foliate-js/fixed-layout.js';

// A streamed comic loses a page to a dropped connection (readest#9250). Scrolled
// mode never asked for it again, and a failed page turn kept the old pages on
// screen while the position moved on, so the next turn skipped the spread.

const PAGE_HTML = `<!doctype html><html><head><style>
  html, body { margin: 0; height: 900px; }
</style></head><body></body></html>`;

type Renderer = HTMLElement & {
  index: number;
  open(book: unknown): void;
  next(): Promise<void>;
  prev(): Promise<void>;
  goTo(target: { index: number }): Promise<void>;
};

let renderer: Renderer | null = null;

afterEach(() => {
  renderer?.remove();
  renderer = null;
  vi.restoreAllMocks();
});

const mount = (flow: 'paginated' | 'scrolled', width = 1200) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const down = new Set<number>();
  // Requests for these pages stay unanswered until the promise resolves.
  const held = new Map<number, Promise<void>>();
  const requests: number[] = Array(30).fill(0);
  renderer = document.createElement('foliate-fxl') as Renderer;
  renderer.style.width = `${width}px`;
  renderer.style.height = '600px';
  renderer.setAttribute('flow', flow);
  document.body.append(renderer);
  renderer.open({
    dir: 'ltr',
    rendition: { viewport: { width: 600, height: 900 }, spread: 'auto' },
    sections: requests.map((_, i) => ({
      linear: 'yes',
      load: async () => {
        requests[i]!++;
        const fails = down.has(i);
        if (held.has(i)) await held.get(i);
        if (fails) throw new Error('offline');
        return { src: 'srcdoc', data: PAGE_HTML };
      },
    })),
  });
  return { r: renderer, down, held, requests };
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

// A move that fails is judged by what it leaves on screen.
const moved = (move: Promise<void>) => move.catch(() => {});

// The pages with content on screen, in reading order.
const shown = (r: Renderer) => {
  const view = r.getBoundingClientRect();
  return Array.from(r.shadowRoot!.querySelectorAll<HTMLIFrameElement>('iframe'))
    .filter((frame) => {
      const box = frame.getBoundingClientRect();
      return (
        frame.dataset['sectionIndex'] &&
        frame.checkVisibility({ visibilityProperty: true }) &&
        box.bottom > view.top + 1 &&
        box.top < view.bottom - 1
      );
    })
    .map((frame) => Number(frame.dataset['sectionIndex']))
    .sort((a, b) => a - b);
};

const pageBox = (r: Renderer, index: number) => {
  const { left, width } = r
    .shadowRoot!.querySelector(`iframe[data-section-index="${index}"]`)!
    .getBoundingClientRect();
  return { left, width };
};

describe('a fixed-layout page that fails to load', () => {
  it('leaves its half of the spread empty and the other half in place', async () => {
    const { r, down } = mount('paginated');
    await moved(r.goTo({ index: 5 }));
    const box = pageBox(r, 5);
    await moved(r.goTo({ index: 15 }));
    await settled();

    down.add(6);
    await moved(r.goTo({ index: 5 }));
    expect(shown(r)).toEqual([5]);
    expect(pageBox(r, 5)).toEqual(box);
  });

  it('is not skipped by the next page turn', async () => {
    const { r, down } = mount('paginated');
    down.add(5).add(6);
    await moved(r.goTo({ index: 3 }));
    await moved(r.next());
    expect(shown(r)).toEqual([]);
    expect(r.index).toBe(5);
    await moved(r.next());
    expect(shown(r)).toEqual([7, 8]);
  });

  it('is asked for again when it is turned to', async () => {
    const { r, down, requests } = mount('paginated');
    down.add(6);
    await moved(r.goTo({ index: 3 }));
    await settled();
    await moved(r.next());
    expect(shown(r)).toEqual([5]);
    const before = requests[6]!;
    await settled();
    // Not while its spread stays on screen.
    expect(requests[6]).toBe(before);
    await moved(r.next());
    await settled();
    expect(shown(r)).toEqual([7, 8]);
    expect(requests[6]).toBe(before);

    down.clear();
    await moved(r.prev());
    expect(shown(r)).toEqual([5, 6]);
    expect(requests[6]).toBe(before + 1);
  });

  it('loads on the turn when only the preload failed', async () => {
    const { r, down } = mount('paginated');
    down.add(5);
    await moved(r.goTo({ index: 3 }));
    await settled();
    down.clear();
    await moved(r.next());
    expect(shown(r)).toEqual([5, 6]);
  });

  it('is asked for again by a turn that starts during its preload', async () => {
    const { r, down, held, requests } = mount('paginated');
    let drop = () => {};
    held.set(5, new Promise((resolve) => (drop = resolve)));
    down.add(5);
    await moved(r.goTo({ index: 3 }));
    await vi.waitFor(() => expect(requests[5]).toBe(1));
    down.clear();
    held.clear();
    // The turn waits for the preload, which fails only now.
    const turn = moved(r.next());
    drop();
    await turn;
    expect(shown(r)).toEqual([5, 6]);
    expect(requests[5]).toBe(2);
  });

  it('takes a page turn of its own on a phone', async () => {
    const { r, down } = mount('paginated', 400);
    down.add(5);
    await moved(r.goTo({ index: 4 }));
    await moved(r.next());
    expect(shown(r)).toEqual([]);
    expect(r.index).toBe(5);
    await moved(r.next());
    expect(shown(r)).toEqual([6]);
  });

  it('lets a tap through to the reader', async () => {
    const { r, down } = mount('paginated', 400);
    down.add(5);
    await moved(r.goTo({ index: 5 }));
    const box = r.getBoundingClientRect();
    const hit = r.shadowRoot!.elementFromPoint(box.left + 200, box.top + 300);
    expect(hit?.localName).not.toBe('iframe');
  });

  it('shows once scrolled mode has loaded it', async () => {
    const { r, down, requests } = mount('paginated');
    down.add(6);
    await moved(r.goTo({ index: 6 }));
    down.clear();
    const before = requests[6]!;
    r.setAttribute('flow', 'scrolled');
    await settled();
    expect(requests[6]).toBeGreaterThan(before);
    r.setAttribute('flow', 'paginated');
    await settled();
    expect(shown(r)).toEqual([5, 6]);
  });

  it('is asked for again after scrolling away and back, not while it stays', async () => {
    const { r, down, requests } = mount('scrolled', 400);
    down.add(5);
    await moved(r.goTo({ index: 5 }));
    await settled();
    await settled();
    expect(shown(r)).not.toContain(5);
    expect(requests[5]).toBe(1);

    down.clear();
    await moved(r.goTo({ index: 25 }));
    await settled();
    await moved(r.goTo({ index: 5 }));
    await settled();
    expect(shown(r)).toContain(5);
    expect(requests[5]).toBe(2);
  });
});
