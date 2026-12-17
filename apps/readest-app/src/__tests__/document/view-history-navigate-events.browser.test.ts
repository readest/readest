// readest/readest#8113: Back and Forward surface navigate-start and
// navigate-end like any other jump, so the reader shows its loading indicator
// while the earlier chapter loads instead of a blank page.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { wrappedFoliateView, type FoliateView } from '@/types/view';

describe('Back and Forward through the wrapped view', () => {
  beforeAll(async () => {
    await import('foliate-js/view.js');
  });

  it('dispatches navigate-start and navigate-end around the jump', async () => {
    const view = wrappedFoliateView(document.createElement('foliate-view') as FoliateView);
    let release!: () => void;
    const goTo = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    view.renderer = { goTo } as unknown as FoliateView['renderer'];
    view.resolveNavigation = ((target: string) => ({
      index: Number(target),
    })) as unknown as FoliateView['resolveNavigation'];
    const events: string[] = [];
    view.addEventListener('navigate-start', () => events.push('start'));
    view.addEventListener('navigate-end', () => events.push('end'));
    const history = view.history as FoliateView['history'] & { pushState: (s: string) => void };
    history.pushState('1');
    history.pushState('2');

    for (const move of [() => history.back(), () => history.forward()]) {
      events.length = 0;
      move();
      expect(events).toEqual(['start']);
      await vi.waitFor(() => expect(goTo).toHaveBeenCalled());
      expect(events).toEqual(['start']);
      release();
      await vi.waitFor(() => expect(events).toEqual(['start', 'end']));
      goTo.mockClear();
    }
  });
});
