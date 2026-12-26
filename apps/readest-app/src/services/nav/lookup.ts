import { CFI, TOCItem } from '@/libs/document';
import { getCfiSpinePrefix } from '@/utils/cfi';

export const findParentPath = (toc: TOCItem[], href: string): TOCItem[] => {
  for (const item of toc) {
    if (item.href === href) {
      return [item];
    }
    if (item.subitems) {
      const path = findParentPath(item.subitems, href);
      if (path.length) {
        return [item, ...path];
      }
    }
  }
  return [];
};

const findInSubitems = (item: TOCItem, cfi: string): TOCItem | null => {
  if (!item.subitems?.length) return null;
  return findTocItemBS(item.subitems, cfi);
};

export const findTocItemBS = (toc: TOCItem[], cfi: string): TOCItem | null => {
  if (!cfi) return null;
  let left = 0;
  let right = toc.length - 1;
  let result: TOCItem | null = null;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const item = toc[mid]!;
    const currentCfi = toc[mid]!.cfi || '';
    const comparison = CFI.compare(currentCfi, cfi);
    if (comparison === 0) {
      return findInSubitems(item, cfi) ?? item;
    } else if (comparison < 0) {
      result = findInSubitems(item, cfi) ?? item;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  // The articles of an RSS feed aren't in the order of their CFIs, so the search
  // can miss. In a sorted TOC it never misses an item of the same section.
  const section = getCfiSpinePrefix(cfi);
  if (getCfiSpinePrefix(result?.cfi) === section) return result;
  const item = toc.find(
    (item) =>
      item.cfi && getCfiSpinePrefix(item.cfi) === section && CFI.compare(item.cfi, cfi) <= 0,
  );
  return item ?? result;
};
