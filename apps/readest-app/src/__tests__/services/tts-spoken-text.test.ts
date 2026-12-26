// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { getSpokenText } from '@/services/tts/spokenText';
import { computeWordOffsets } from '@/services/tts/wordHighlight';

const speak = (text: string, lang = 'ro') => getSpokenText(text, lang)?.text ?? text;

describe('getSpokenText', () => {
  test.each([
    ['L-am văzut pe dl. Popescu cu dra. Pop.', 'L-am văzut pe domnul Popescu cu domnișoara Pop.'],
    ['„Dna. Ionescu și dl Pop”', '„Doamna Ionescu și domnul Pop”'],
    ['Str. Mihai Eminescu nr. 5, ap. 12', 'Strada Mihai Eminescu numărul 5, apartamentul 12'],
    ['Biserica Sf. Nicolae și Sf. Maria', 'Biserica Sfântul Nicolae și Sfânta Maria'],
    ['Sf. Luca, Sf. Treime', 'Sfântul Luca, Sfânta Treime'],
    ['Sf. MARIA, Sf. TREIME, Sf. LUCA', 'Sfânta MARIA, Sfânta TREIME, Sfântul LUCA'],
    [
      'În 44 î.Hr. și în 100 d. Hr. a fost',
      'În 44 înainte de Hristos și în 100 după Hristos a fost',
    ],
    ['mere, pere etc.', 'mere, pere etcetera.'],
    ['mere, pere ş.a.m.d. Apoi', 'mere, pere și așa mai departe Apoi'],
    ['În sec. XX, cap. IV', 'În secolul XX, capitolul 4'],
    ['Capitolul XII', 'Capitolul 12'],
    ['PARTEA I', 'PARTEA întâi'],
    ['XIV', '14'],
    ['Nr. crt. este prima coloană', 'Numărul curent este prima coloană'],
    ['Capitolul XCII', 'Capitolul 92'],
    ['XC', '90'],
    ['Construit în anul MCMXC, vezi cap. CXII', 'Construit în anul 1990, vezi capitolul 112'],
    ['Scrisoarea dv. și a d-voastră', 'Scrisoarea dumneavoastră și a dumneavoastră'],
    ['art. 5 alin. (2) lit. a) din lege', 'articolul 5 alineatul (2) litera a) din lege'],
    [
      'dl.Popescu, str.Mihai Eminescu nr.5, Sf.Ana',
      'domnul Popescu, strada Mihai Eminescu numărul 5, Sfânta Ana',
    ],
    ['Pe 22.12.1989 a nins.', 'Pe 22 decembrie 1989 a nins.'],
    ['Cînd a sosit pîinea, sînt sigur.', 'Când a sosit pâinea, sunt sigur.'],
    ['ªtiinþa ºi viaþa în þarã', 'Știința și viața în țară'],
    ['Voi sînteţi ca ţînţarii, şi hotărîţi.', 'Voi sunteţi ca ţânţarii, şi hotărâţi.'],
    ['Sf. Împărtăşanie, Şt. Pop, ş.a.', 'Sfânta Împărtăşanie, Ștefan Pop, și altele.'],
    ['Vezi cap.XII și vol.IV', 'Vezi capitolul 12 și volumul 4'],
    ['Stă în jud. VL, com. MICA', 'Stă în județul VL, comuna MICA'],
    ['A venit col. MIC cu col. I. Pop', 'A venit colonel MIC cu colonel I. Pop'],
    ['Opere, vol. I-V', 'Opere, volumul I-V'],
    ['S-a născut pe 3.5.1950.', 'S-a născut pe 3 mai 1950.'],
    ['Dna prof. Ionescu și dl dr. Pop', 'Doamna profesor Ionescu și domnul doctor Pop'],
    [
      'prof. univ. dr. Ion Pop, lt. col. Ene',
      'profesor universitar doctor Ion Pop, locotenent colonel Ene',
    ],
    ['str. 1 Decembrie 1918 nr. 3', 'strada 1 Decembrie 1918 numărul 3'],
    [
      'Sf. Evanghelie, Sf. Apostoli, Sf. Trei Ierarhi',
      'Sfânta Evanghelie, Sfinții Apostoli, Sfinții Trei Ierarhi',
    ],
    ['De\n      ex. în 44 î.\n    Hr. a fost', 'De exemplu în 44 înainte de Hristos a fost'],
  ])('%s', (source, spoken) => {
    expect(speak(source)).toBe(spoken);
  });

  test.each([
    'Dădu din cap. Apoi plecă.',
    'Operă de art. Gata.',
    'Procurorii DNA au venit.',
    'Pune 5 dl de lapte.',
    'Neîntrerupt, reînviat, subînțeles, a coborî, a hotărî.',
    'Regele Carol I în secolul al XIX-lea.',
    'I',
    'VI-lea',
    'CV',
    'MIX',
    'Partea C',
    'Cererea dvs. de ieri.',
    'Versiunea 1.2.2024.5',
    'Americanul X a citit romanul V. de Pynchon.',
    'Popescu și col. (2010), col. 3, col. IV, Univ. București, 5 lt. de vin.',
    'Echipa de la nº 5 din São Paulo.',
    'Lângă Þingvellir.',
    'Dădu din cap. I-a spus.',
    'Handbuch, Bd. 6, Berlin.',
  ])('leaves "%s" alone', (source) => {
    expect(getSpokenText(source, 'ro')).toBeNull();
  });

  test('spells out for Romanian only, whichever code the book uses', () => {
    expect(speak('dl. Pop', 'ro-RO')).toBe('domnul Pop');
    expect(speak('dl. Pop', 'rum')).toBe('domnul Pop');
    expect(getSpokenText('Sf. Pop, cap. 3, etc.', 'en')).toBeNull();
  });

  test('composes decomposed letters in any language', () => {
    expect(speak('Știința'.normalize('NFD'))).toBe('Știința');
    expect(speak('café'.normalize('NFD'), 'fr')).toBe('café');
    expect(getSpokenText('café', 'fr')).toBeNull();
    for (const [text, lang] of [
      ['γυναίκα', 'el'],
      ['зелёный чай', 'ru'],
      ['がっこう', 'ja'],
      ['한글 읽기', 'ko'],
    ] as const) {
      expect(speak(text.normalize('NFD'), lang)).toBe(text);
    }
  });

  // Normalizing takes these apart or reorders their marks, instead of composing.
  test.each([
    ['ल\u095C\u093Eई', 'hi'],
    ['ব\u09DC\u09BF', 'bn'],
    ['ש\u05C1\u05B8', 'he'],
  ])('leaves "%s" alone in %s', (source, lang) => {
    expect(source.normalize()).not.toBe(source);
    expect(getSpokenText(source, lang)).toBeNull();
  });

  // Word highlighting looks the reported words up in the text on the page.
  const highlighted = (source: string) => {
    const spoken = getSpokenText(source, 'ro')!;
    const words = spoken.text.match(/[\p{L}\p{N}-]+/gu)!;
    const reported = words.map((text, i) => ({ offset: i * 10, duration: 10, text }));
    const boundaries = spoken.toSourceBoundaries(reported);
    const offsets = computeWordOffsets(
      source,
      boundaries.map((b) => b.text),
    );
    return { boundaries, words: offsets.map((o) => o && source.slice(o.start, o.end)) };
  };

  test('reports the words as the page has them', () => {
    expect(highlighted('Vezi cap. XII, scris de dl. Pop la capitolul nou.').words).toEqual([
      'Vezi',
      'cap.',
      'XII',
      'scris',
      'de',
      'dl.',
      'Pop',
      'la',
      'capitolul',
      'nou',
    ]);
    expect(highlighted('La dl.Pop, nr.5').words).toEqual(['La', 'dl.', 'Pop', 'nr.', '5']);
    const nfd = 'Știința dlui, dl. Țară'.normalize('NFD');
    expect(highlighted(nfd).words).toEqual(
      ['Știința', 'dlui', 'dl.', 'Țară'].map((w) => w.normalize('NFD')),
    );
  });

  // The audio cache takes sentences that differ only in whitespace as one.
  test('finds an abbreviation the page has with another space in it', () => {
    const { boundaries } = highlighted('Vezi, de\u00a0ex. aici.');
    const page = 'Vezi, de ex. aici.';
    const offsets = computeWordOffsets(
      page,
      boundaries.map((b) => b.text),
    );
    expect(offsets.map((o) => o && page.slice(o.start, o.end))).toEqual(['Vezi', 'de ex.', 'aici']);
    expect(computeWordOffsets('de ex. și de\u00a0ex.', ['de\u00a0ex.', 'și', 'de ex.'])).toEqual([
      { start: 0, end: 6 },
      { start: 7, end: 9 },
      { start: 10, end: 16 },
    ]);
  });

  test('keeps several spoken words on their one abbreviation', () => {
    const { boundaries, words } = highlighted('Mere ș.a.m.d. au fost.');
    expect(words).toEqual(['Mere', 'ș.a.m.d.', 'au', 'fost']);
    expect(boundaries[1]).toMatchObject({ offset: 10, duration: 40 });
  });
});
