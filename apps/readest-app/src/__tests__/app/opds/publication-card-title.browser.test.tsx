import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicationCard } from '@/app/opds/components/PublicationCard';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/components/CachedImage', () => ({ CachedImage: () => null }));
await import('@/styles/globals.css');
afterEach(cleanup);

// GroupCarousel's horizontal list keeps its cards on one line (nowrap).
const renderCard = (
  title: string,
  dir: 'ltr' | 'rtl',
  author = 'Author',
  series?: { name: string; position: number },
) => {
  render(
    <div dir={dir} style={{ width: 120, whiteSpace: 'nowrap' }}>
      <PublicationCard
        publication={{
          metadata: { title, author: [{ name: author, links: [] }], belongsTo: { series } },
          links: [],
          images: [],
        }}
        baseURL='https://catalog.example.com/opds'
        onClick={vi.fn()}
        resolveURL={(href) => href}
        onGenerateCachedImageUrl={async (url) => url}
      />
    </div>,
  );
  return [screen.getByText(title), screen.getByText(author)] as const;
};

const expectStartVisible = (line: HTMLElement) => {
  const first = document.createRange();
  first.setStart(line.firstChild!, 0);
  first.setEnd(line.firstChild!, 1);
  const box = line.getBoundingClientRect();
  expect(line.scrollWidth).toBeGreaterThan(line.clientWidth);
  expect(first.getBoundingClientRect().left).toBeGreaterThanOrEqual(box.left - 0.5);
  expect(first.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5);
};

// A catalog title or author in the other script than the UI's is cut at its
// own end, as library titles are, and still lines up with the UI.
describe('OPDS publication card titles', () => {
  it.each([
    ['rtl', "A Room of One's Own and Three Guineas", 'Virginia Woolf & Leonard Woolf'],
    ['ltr', 'غرفة تخص المرء وحده ومقالات أخرى', 'فرجينيا وولف وليونارد وولف وفانيسا بيل'],
  ] as const)('keeps the start of a title and author visible in a %s grid', async (dir, title, author) => {
    await page.viewport(390, 844);
    const [heading, byline] = renderCard(title, dir, author);
    expectStartVisible(heading);
    expectStartVisible(byline);
  });

  it.each([
    ['rtl', 'The Waves', 'right'],
    ['ltr', 'الأمواج', 'left'],
  ] as const)('aligns a short title with a %s grid', async (dir, title, side) => {
    await page.viewport(390, 844);
    const [heading] = renderCard(title, dir);
    const text = document.createRange();
    text.selectNodeContents(heading);
    const box = heading.getBoundingClientRect();

    expect(text.getBoundingClientRect().width).toBeLessThan(box.width - 30);
    expect(text.getBoundingClientRect()[side]).toBeCloseTo(box[side], 0);
  });

  it.each([
    ['ltr', 'A Song of Ice and Fire and Other Long Chronicles'],
    ['rtl', 'A Song of Ice and Fire and Other Long Chronicles'],
    ['ltr', 'أغنية من الجليد والنار والرماد وقصص أخرى طويلة من الشمال'],
    ['rtl', 'أغنية من الجليد والنار والرماد وقصص أخرى طويلة من الشمال'],
  ] as const)('cuts a long series name in a %s grid, never its number (#9431)', async (dir, name) => {
    await page.viewport(390, 844);
    renderCard('Volume', dir, 'Author', { name, position: 11 });
    const card = screen.getByRole('button').getBoundingClientRect();
    const number = document.createRange();
    const text = screen.getByText(/#11$/).lastChild as Text;
    number.setStart(text, text.data.indexOf('#11'));
    number.setEnd(text, text.data.length);
    const box = number.getBoundingClientRect();

    expect(box.left).toBeGreaterThanOrEqual(card.left - 0.5);
    expect(box.right).toBeLessThanOrEqual(card.right + 0.5);
    expectStartVisible(screen.getByText(name));
  });
});
