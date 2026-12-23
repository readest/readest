/** Turns a shelf of `data-page-row` rows one page, by whole rows. */
export const turnRowPage = (scroller: Element, direction: number) => {
  const viewport = scroller.getBoundingClientRect();
  const top = scroller.scrollTop;
  const height = scroller.clientHeight;
  const anchors: { top: number; bottom: number }[] = [];
  let headingTop: number | undefined;
  for (const row of scroller.querySelectorAll<HTMLElement>('[data-page-row]')) {
    const bounds = row.getBoundingClientRect();
    const rowTop = bounds.top - viewport.top + top;
    if (row.dataset['pageRow'] === 'heading' || row.dataset['pageRow'] === 'divider') {
      headingTop ??= rowTop;
    } else {
      anchors.push({ top: headingTop ?? rowTop, bottom: bounds.bottom - viewport.top + top });
      headingTop = undefined;
    }
  }
  // Repeat a partly visible row on the next page. Group headings/dividers
  // with their first row rather than leaving a heading alone at the bottom.
  // A single oversized row (for example a large-cover carousel) still needs
  // to be traversable. Never skip its middle or get stuck on its heading.
  let next: number;
  if (direction > 0) {
    const cut = anchors.filter((row) => row.bottom > top + height + 1);
    // Beside a masonry tile taller than the page, start at the next tile it
    // cut off, so that one shows in full.
    next =
      cut[0] && cut[0].top > top + 1
        ? cut[0].top
        : Math.min(cut.find((row) => row.top > top + 1)?.top ?? Infinity, top + height);
  } else {
    const target = anchors.find((row) => row.top >= top - height - 1 && row.top < top - 1);
    // Masonry tiles sit beside each other, so starting at the first one can
    // cut off another at the bottom that the top of this page cut off too.
    // End the page low enough to show that one in full. Grid rows never
    // sit side by side, so grids page as before.
    const beside = (row: (typeof anchors)[number]) =>
      anchors.some(
        (other) => other !== row && other.top < row.bottom - 1 && other.bottom > row.top + 1,
      );
    const cutAbove = anchors.filter(
      (row) =>
        row.top < top - 1 && row.bottom > top + 1 && row.bottom - row.top <= height && beside(row),
    );
    next = target
      ? Math.max(target.top, ...cutAbove.map((row) => row.bottom - height))
      : top - height;
  }
  scroller.scrollTo({ top: Math.max(0, next), behavior: 'instant' });
};
