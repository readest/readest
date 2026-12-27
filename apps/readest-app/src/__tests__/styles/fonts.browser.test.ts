import { expect, it } from 'vitest';
import { mountAdditionalFonts } from '@/styles/fonts';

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
