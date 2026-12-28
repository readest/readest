import { expect, it } from 'vitest';
import { mountAdditionalFonts } from '@/styles/fonts';
import { addFallbackFonts } from '@/utils/style';
import type { ViewSettings } from '@/types/book';

// jsdom doesn't read style properties written in capitals.
it('mounts a font that old markup names in capitals (#9714)', () => {
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = `<p style="FONT-FAMILY: 'Huiwen-MinchoGBK'">\u5317</p>`;

  void mountAdditionalFonts(doc, true, {
    serifFont: 'Bitter',
    sansSerifFont: 'Roboto',
    defaultCJKFont: 'LXGW WenKai GB Screen',
    userStylesheet: '',
    userUIStylesheet: '',
  });
  const hrefs = Array.from(doc.head.querySelectorAll('link'), (link) => link.href);
  iframe.remove();
  expect(hrefs.filter((href) => href.includes('/font/dist/'))).toEqual([
    expect.stringContaining('Huiwen-MinchoGBK'),
  ]);
});

// jsdom keeps the family of a `font` shorthand that has var() in it.
it('mounts a font named in a shorthand that the fallback fonts follow', () => {
  const settings = {
    serifFont: 'Bitter',
    sansSerifFont: 'Roboto',
    defaultCJKFont: 'LXGW WenKai GB Screen',
    fallbackFonts: ['KingHwa_OldSong'],
    userStylesheet: '',
    userUIStylesheet: '',
  };
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  const doc = iframe.contentDocument!;
  const css = addFallbackFonts(`font: 16px 'Huiwen-MinchoGBK'`, settings as ViewSettings);
  expect(css).toContain('var(');
  doc.body.innerHTML = `<p style="${css}">\u5317</p>`;

  void mountAdditionalFonts(doc, true, settings);
  const hrefs = Array.from(doc.head.querySelectorAll('link'), (link) => link.href);
  iframe.remove();
  for (const font of ['Huiwen-MinchoGBK', 'KingHwa_OldSong']) {
    expect(hrefs).toContainEqual(expect.stringContaining(font));
  }
});
