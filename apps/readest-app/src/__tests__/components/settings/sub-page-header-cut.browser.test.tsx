/**
 * A sub-page named by content, such as a book's title on its statistics page,
 * can be far longer than the parent's name. The breadcrumb then cuts the title
 * and keeps the parent readable, where a page's own short name is kept whole.
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SubPageHeader from '@/components/settings/SubPageHeader';
import '@/styles/globals.css';

afterEach(() => cleanup());

const TITLE = 'A Christmas Carol in Prose; Being a Ghost Story of Christmas';
const isCut = (el: HTMLElement) => el.scrollWidth > el.clientWidth;

it('cuts a long title and keeps the parent whole when the label is content', () => {
  render(
    <div className='settings-content' style={{ width: 480 }}>
      <SubPageHeader
        parentLabel='Statistics by Book'
        currentLabel={TITLE}
        cutCurrentLabel
        onBack={() => {}}
      />
    </div>,
  );
  const parent = screen.getByText('Statistics by Book');
  const current = screen.getByText(TITLE);
  expect([isCut(parent), isCut(current)]).toEqual([false, true]);
  // the whole title on hover
  expect(current.title).toBe(TITLE);
});

it('cuts a title at its own end in a right-to-left interface', () => {
  render(
    <div className='settings-content' dir='rtl' style={{ width: 480 }}>
      <SubPageHeader
        parentLabel='الإحصاءات حسب الكتاب'
        currentLabel={TITLE}
        cutCurrentLabel
        onBack={() => {}}
      />
    </div>,
  );
  // an English title keeps its start, "A Christmas…", in view
  const current = screen.getByText(TITLE);
  const range = document.createRange();
  range.setStart(current.firstChild!, 0);
  range.setEnd(current.firstChild!, 1);
  const first = range.getBoundingClientRect();
  const box = current.getBoundingClientRect();
  expect(first.left >= box.left && first.right <= box.right).toBe(true);
});

it('keeps a page’s own name whole, cutting the parent, by default', () => {
  render(
    <div className='settings-content' style={{ width: 300 }}>
      <SubPageHeader
        parentLabel='Reading Statistics'
        currentLabel='Statistics by Book'
        onBack={() => {}}
      />
    </div>,
  );
  expect(isCut(screen.getByText('Statistics by Book'))).toBe(false);
});

it('cuts a parent that is content at its own end in a right-to-left interface', () => {
  render(
    <div className='settings-content' dir='rtl' style={{ width: 300 }}>
      <SubPageHeader
        parentLabel={TITLE}
        currentLabel='اختر الصوت'
        parentIsContent
        onBack={() => {}}
      />
    </div>,
  );
  const parent = screen.getByText(TITLE);
  expect(isCut(parent)).toBe(true);
  const range = document.createRange();
  range.setStart(parent.firstChild!, 0);
  range.setEnd(parent.firstChild!, 1);
  const first = range.getBoundingClientRect();
  const box = parent.getBoundingClientRect();
  expect(first.left >= box.left && first.right <= box.right).toBe(true);
});
