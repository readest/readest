// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { wrappedFoliateView, type FoliateView } from '@/types/view';

function makeFakeView(goToImpl: (href: string) => Promise<void>) {
  const el = document.createElement('div') as unknown as FoliateView;
  el.addAnnotation = vi.fn() as unknown as FoliateView['addAnnotation'];
  el.goTo = goToImpl as unknown as FoliateView['goTo'];
  return el;
}

describe('wrappedFoliateView goTo events', () => {
  it('dispatches navigate-start before and navigate-end after goTo resolves', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const view = makeFakeView(() => gate);
    view.addEventListener('navigate-start', () => order.push('start'));
    view.addEventListener('navigate-end', () => order.push('end'));
    const wrapped = wrappedFoliateView(view);
    const nav = wrapped.goTo('5');
    expect(order).toEqual(['start']); // start fired synchronously, end pending
    release();
    await nav;
    expect(order).toEqual(['start', 'end']);
  });

  it('emits the previous and next chapters only for an explicit jump with a new location', async () => {
    const view = makeFakeView(async (href) => {
      view.lastLocation = { cfi: href, tocItem: { label: href, href, id: 0, index: 0 } };
    });
    view.lastLocation = { cfi: 'A', tocItem: { label: 'A', href: 'A', id: 0, index: 0 } };
    const showReturn = vi.fn();
    view.addEventListener('reader-jump', showReturn);
    const wrapped = wrappedFoliateView(view);

    await wrapped.goTo('B', { focus: true });
    expect(showReturn).toHaveBeenCalledOnce();
    expect(showReturn.mock.calls[0]?.[0].detail).toEqual({ from: 'A', to: 'B' });

    await wrapped.goTo('B', { focus: true });
    await wrapped.goTo('C');
    expect(showReturn).toHaveBeenCalledOnce();
  });

  it('keeps the place before a run of steps through results', async () => {
    // Mirrors foliate: goTo moves the page and pushes the target; replaceState
    // swaps the current entry without an index-change.
    const entries: unknown[] = ['A'];
    let index = 0;
    const view = makeFakeView(async (href) => {
      await view.renderer.goTo(view.resolveNavigation(href));
      entries.length = ++index;
      entries[index] = href;
      view.history.dispatchEvent(new Event('index-change'));
    });
    view.history = Object.assign(new EventTarget(), {
      canGoBack: true,
      canGoForward: false,
      back: vi.fn(),
      forward: vi.fn(),
      clear: vi.fn(),
      replaceState: (x: unknown) => {
        entries[index] = x;
      },
    });
    view.resolveNavigation = ((href: string | number) => ({
      index: 0,
      anchor: href,
    })) as unknown as FoliateView['resolveNavigation'];
    view.renderer = Object.assign(new EventTarget(), {
      goTo: async ({ anchor }: { anchor?: unknown }) => {
        const label = String(anchor).split('-')[0]!;
        view.lastLocation = {
          cfi: String(anchor),
          tocItem: { label, href: label, id: 0, index: 0 },
        };
      },
    }) as unknown as FoliateView['renderer'];
    view.lastLocation = { cfi: 'A', tocItem: { label: 'A', href: 'A', id: 0, index: 0 } };
    const showReturn = vi.fn();
    view.addEventListener('reader-jump', showReturn);
    const wrapped = wrappedFoliateView(view);

    await wrapped.goTo('B-1', { focus: true, step: 'search' });
    await wrapped.goTo('B-2', { focus: true, step: 'search' });
    await wrapped.goTo('C-1', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'C-1']);
    expect(showReturn.mock.calls.map(([e]) => e.detail)).toEqual([
      { from: 'A', to: 'B' },
      { from: 'A', to: 'B' },
      { from: 'A', to: 'C' },
    ]);

    // Any other jump ends the run: the next step stacks a new entry again.
    await wrapped.goTo('D', { focus: true });
    await wrapped.goTo('E-1', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'C-1', 'D', 'E-1']);
    expect(showReturn.mock.lastCall?.[0].detail).toEqual({ from: 'D', to: 'E' });

    // Reading on from a result (a page turn replaces the entry) ends the run
    // too: the next step keeps the page that was being read.
    view.lastLocation = { cfi: 'E-9', tocItem: { label: 'E', href: 'E', id: 0, index: 0 } };
    view.history.replaceState('E-9');
    await wrapped.goTo('F-1', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'C-1', 'D', 'E-9', 'F-1']);
    expect(showReturn.mock.lastCall?.[0].detail).toEqual({ from: 'E', to: 'F' });

    // Slider moves are steps without focus: they still arm the return.
    view.lastLocation = { cfi: 'F-9', tocItem: { label: 'F', href: 'F', id: 0, index: 0 } };
    view.history.replaceState('F-9');
    await wrapped.goTo('G-1', { step: 'slider' });
    await wrapped.goTo('H-1', { step: 'slider' });
    expect(entries).toEqual(['A', 'C-1', 'D', 'E-9', 'F-9', 'H-1']);
    expect(showReturn.mock.lastCall?.[0].detail).toEqual({ from: 'F', to: 'H' });

    // A step through another list starts its own run: Back from an annotation
    // opened where the slider left the reader returns there, not to where the
    // drag began.
    await wrapped.goTo('I-1', { focus: true, step: 'booknotes' });
    expect(entries).toEqual(['A', 'C-1', 'D', 'E-9', 'F-9', 'H-1', 'I-1']);
    expect(showReturn.mock.lastCall?.[0].detail).toEqual({ from: 'H', to: 'I' });
  });

  it('goes on with a run of steps when the layout moves under the last one', async () => {
    const entries: unknown[] = ['A'];
    let index = 0;
    const view = makeFakeView(async (href) => {
      await view.renderer.goTo(view.resolveNavigation(href));
      entries.length = ++index;
      entries[index] = href;
    });
    view.history = Object.assign(new EventTarget(), {
      canGoBack: true,
      canGoForward: false,
      back: vi.fn(),
      forward: vi.fn(),
      clear: vi.fn(),
      replaceState: (x: unknown) => {
        entries[index] = x;
      },
    });
    view.resolveNavigation = ((href: string | number) => ({
      index: 0,
      anchor: href,
    })) as unknown as FoliateView['resolveNavigation'];
    // The text of each page is laid out 1000px after the last; `scroll` is the page on screen.
    let scroll = 0;
    const pageRange = (page: number) =>
      ({
        startContainer: {
          ownerDocument: {
            defaultView: {
              frameElement: {
                getBoundingClientRect: () => new DOMRect(-scroll * 1000, 0, 9000, 800),
              },
            },
          },
        },
        getClientRects: () => [new DOMRect(page * 1000 + 50, 50, 900, 20)],
      }) as unknown as Range;
    // Mirrors foliate: the view takes the new location before the app hears of the relocate.
    const relocate = (reason: string, cfi: string, page = scroll) => {
      scroll = page;
      view.lastLocation = {
        cfi,
        range: pageRange(page),
        tocItem: { label: cfi, href: cfi, id: 0, index: 0 },
      };
      if (reason === 'page') view.history.replaceState(cfi);
      view.renderer.dispatchEvent(new CustomEvent('relocate', { detail: { reason } }));
    };
    view.renderer = Object.assign(new EventTarget(), {
      goTo: async ({ anchor }: { anchor?: unknown }) => relocate('navigation', String(anchor)),
      getBoundingClientRect: () => new DOMRect(0, 0, 1000, 800),
    }) as unknown as FoliateView['renderer'];
    view.lastLocation = { cfi: 'A', tocItem: { label: 'A', href: 'A', id: 0, index: 0 } };
    const wrapped = wrappedFoliateView(view);

    // A font that arrives or a resize lays the page out again, with other edges.
    await wrapped.goTo('B', { focus: true, step: 'search' });
    relocate('anchor', 'B, laid out again');
    await wrapped.goTo('C', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'C']);

    // In a spread the second look at the page names the section in its first column.
    relocate('container-scroll', 'the end of the section before C');
    await wrapped.goTo('D', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'D']);

    // A page turn ends the run, also when the page it turned to is laid out again.
    relocate('page', 'D, next page');
    relocate('anchor', 'D, next page laid out again');
    await wrapped.goTo('E', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'D, next page', 'E']);

    // So does focus moved to another page (Tab), which foliate also reports as an anchor.
    relocate('anchor', 'E, the page of a link', scroll + 1);
    await wrapped.goTo('F', { focus: true, step: 'search' });
    expect(entries).toEqual(['A', 'D, next page', 'E', 'F']);
  });

  for (const cutShortEndsFirst of [true, false]) {
    it(`keeps one entry for a step made before the last one landed (${cutShortEndsFirst ? 'cut-short step ends first' : 'later step lands first'})`, async () => {
      // Mirrors foliate: goTo moves the page and pushes the target, and the
      // renderer lets a later jump win: the jump it cut short ends without
      // moving the page, before or after the later one lands.
      const entries: unknown[] = ['A'];
      let index = 0;
      const view = makeFakeView(async (href) => {
        await view.renderer.goTo(view.resolveNavigation(href));
        entries.length = ++index;
        entries[index] = href;
      });
      view.history = Object.assign(new EventTarget(), {
        canGoBack: true,
        canGoForward: false,
        back: vi.fn(),
        forward: vi.fn(),
        clear: vi.fn(),
        replaceState: (x: unknown) => {
          entries[index] = x;
        },
      });
      view.resolveNavigation = ((href: string | number) => ({
        index: 0,
        anchor: href,
      })) as unknown as FoliateView['resolveNavigation'];
      let jumps = 0;
      const loads: (() => void)[] = [];
      view.renderer = Object.assign(new EventTarget(), {
        goTo: async ({ anchor }: { anchor?: unknown }) => {
          const jump = ++jumps;
          await new Promise<void>((resolve) => loads.push(resolve));
          if (jump !== jumps) return;
          const label = String(anchor).split('-')[0]!;
          view.lastLocation = {
            cfi: String(anchor),
            tocItem: { label, href: label, id: 0, index: 0 },
          };
        },
      }) as unknown as FoliateView['renderer'];
      view.lastLocation = { cfi: 'A', tocItem: { label: 'A', href: 'A', id: 0, index: 0 } };
      const showReturn = vi.fn();
      view.addEventListener('reader-jump', showReturn);
      const wrapped = wrappedFoliateView(view);
      const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

      const first = wrapped.goTo('B-1', { step: 'slider' });
      const second = wrapped.goTo('C-1', { step: 'slider' });
      await tick();
      const [endFirst, landSecond] = loads;
      for (const load of cutShortEndsFirst ? [endFirst, landSecond] : [landSecond, endFirst]) {
        load!();
        await tick();
      }
      await Promise.all([first, second]);

      expect(entries).toEqual(['A', 'C-1']);
      expect(view.lastLocation?.cfi).toBe('C-1');
      expect(showReturn.mock.lastCall?.[0].detail).toEqual({ from: 'A', to: 'C' });
    });
  }

  it('dispatches navigate-end even when goTo rejects', async () => {
    const order: string[] = [];
    const view = makeFakeView(() => Promise.reject(new Error('nav failed')));
    view.addEventListener('navigate-start', () => order.push('start'));
    view.addEventListener('navigate-end', () => order.push('end'));
    const wrapped = wrappedFoliateView(view);
    await expect(wrapped.goTo('5')).rejects.toThrow('nav failed');
    expect(order).toEqual(['start', 'end']);
  });

  it('dispatches navigate-end only once the last navigation started has ended', async () => {
    // A jump made while another loads cuts it short, and the earlier one
    // can end first: the loading indicator must stay up for the later one.
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const view = makeFakeView(gate);
    view.goToHistoryState = gate;
    const order: string[] = [];
    view.addEventListener('navigate-start', () => order.push('start'));
    view.addEventListener('navigate-end', () => order.push('end'));
    const wrapped = wrappedFoliateView(view);

    const back = wrapped.goToHistoryState('1');
    const jump = wrapped.goTo('2');
    releases[0]!();
    await back;
    expect(order).toEqual(['start', 'start']);
    releases[1]!();
    await jump;
    expect(order).toEqual(['start', 'start', 'end']);
  });
});
