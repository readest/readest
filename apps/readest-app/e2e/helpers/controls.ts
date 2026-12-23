import type { Locator } from '@playwright/test';

/**
 * The controls shown in `surface` that a pointer can't reach: off the screen,
 * or with something else on top of their middle. Runs the browser's own hit
 * test, which is what a stray z-index, inset or overlay strip breaks. A surface
 * that shows no control is a problem too: nothing was checked.
 */
export const unreachableControls = (surface: Locator): Promise<string[]> =>
  surface.evaluate((root) => {
    const problems: string[] = [];
    let checked = 0;
    const controls = 'button, [role="button"], [role="menuitem"], input, select, textarea, a[href]';
    for (const el of root.querySelectorAll<HTMLElement>(controls)) {
      const box = el.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const shown =
        box.width > 4 &&
        box.height > 4 &&
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        getComputedStyle(el).pointerEvents !== 'none' &&
        !el.closest('[inert], [aria-hidden="true"]');
      if (!shown) continue;
      // Scrolled out of view inside its panel: a scroll away, not out of reach.
      let scrolledAway = false;
      for (let p = el.parentElement; p && p !== root.parentElement; p = p.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(p);
        const clip = p.getBoundingClientRect();
        const scrolls = /auto|scroll/;
        if (scrolls.test(overflowX) && (x < clip.left || x > clip.right)) scrolledAway = true;
        if (scrolls.test(overflowY) && (y < clip.top || y > clip.bottom)) scrolledAway = true;
      }
      if (scrolledAway) continue;
      checked += 1;
      const name = `${el.getAttribute('aria-label') || el.title || el.textContent?.trim().slice(0, 30)}`;
      const at = `at ${Math.round(x)},${Math.round(y)}`;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) {
        problems.push(`"${name}" is off the screen ${at}`);
        continue;
      }
      const hit = document.elementFromPoint(x, y);
      const reaches = hit && (el.contains(hit) || hit.closest('label')?.contains(el));
      if (!reaches) {
        problems.push(`"${name}" ${at} is under ${hit?.tagName}.${hit?.className}`.slice(0, 160));
      }
    }
    return checked ? problems : ['no control is shown'];
  });
