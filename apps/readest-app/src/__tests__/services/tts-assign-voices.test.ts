import { afterEach, describe, expect, test } from 'vitest';
import { assignVoices } from '@/services/tts/assignVoices';
import { TTSUtils } from '@/services/tts/TTSUtils';
import type { TTSCharacter, TTSVoice, TTSVoicesGroup } from '@/services/tts/types';

type Gender = 'female' | 'male';
const who = (name: string, gender?: Gender, voice?: string): TTSCharacter => ({
  id: name,
  name,
  aliases: [],
  voices: voice ? { en: voice } : {},
  ...(gender && { gender }),
});
const voice = (id: string, gender?: Gender, disabled = false): TTSVoice => ({
  id,
  name: id,
  lang: 'en-US',
  disabled,
  ...(gender && { gender }),
});
const group = (...voices: TTSVoice[]): TTSVoicesGroup => ({
  id: 'g',
  name: 'G',
  engine: 'edge-tts',
  voices,
});

const assign = (
  characters: TTSCharacter[],
  groups: TTSVoicesGroup[],
  reading: (string | undefined)[] = [],
) =>
  assignVoices(characters, 'en', groups, reading).map(({ name, voices }) => [name, voices['en']]);

const VOICES = group(
  voice('Aria', 'female'),
  voice('Guy', 'male'),
  voice('Jenny', 'female'),
  voice('Eric', 'male'),
);

describe('giving characters voices', () => {
  afterEach(() => localStorage.clear());

  test('one each, of their gender', () => {
    const cast = [who('Tom', 'male'), who('Anna', 'female'), who('Ivan', 'male')];
    expect(assign(cast, [VOICES])).toEqual([
      ['Tom', 'Guy'],
      ['Anna', 'Aria'],
      ['Ivan', 'Eric'],
    ]);
  });

  test('another one once their gender is known, unless the reader picked it', () => {
    const given = assignVoices([who('Tom'), who('Anna')], 'en', [VOICES], []);
    expect(given.map(({ voices }) => voices['en'])).toEqual(['Aria', 'Guy']);
    const known = [
      { ...given[0]!, gender: 'male' as const },
      { ...given[1]!, gender: 'female' as const },
      who('Ivan', 'male', 'Jenny'),
    ];
    const nobodyNew = () => false;
    const replaced = assignVoices(known, 'en', [VOICES], [], nobodyNew);
    // Jenny is Ivan's by the reader's choice. Anna gets the one Tom gives back.
    expect(replaced.map(({ voices }) => voices['en'])).toEqual(['Eric', 'Aria', 'Jenny']);
  });

  test('each other’s, when no other voice is left for them', () => {
    const two = group(voice('Aria', 'female'), voice('Guy', 'male'));
    const given = assignVoices([who('Tom'), who('Anna')], 'en', [two], []);
    const known = [
      { ...given[0]!, gender: 'male' as const },
      { ...given[1]!, gender: 'female' as const },
    ];
    expect(assign(known, [two])).toEqual([
      ['Tom', 'Guy'],
      ['Anna', 'Aria'],
    ]);
    // Not while one of them is the reading voice.
    expect(assign(known, [two], ['Aria'])).toEqual([
      ['Tom', 'Aria'],
      ['Anna', 'Guy'],
    ]);
  });

  test('one given back before one of unknown gender, whoever comes first', () => {
    const voices = group(voice('Aria', 'female'), voice('Guy', 'male'), voice('Nova'));
    const given = assignVoices([who('Tom')], 'en', [voices], []);
    const known = [who('Anna', 'female'), { ...given[0]!, gender: 'male' as const }];
    expect(assign(known, [voices])).toEqual([
      ['Anna', 'Aria'],
      ['Tom', 'Guy'],
    ]);
    // Not while it is the reading voice.
    expect(assign(known, [voices], ['Aria'])).toEqual([
      ['Anna', 'Nova'],
      ['Tom', 'Guy'],
    ]);
  });

  test('neither the reading voice nor one a character has', () => {
    const cast = [who('Tom', 'male', 'Guy'), who('Ivan', 'male'), who('Anna', 'female')];
    expect(assign(cast, [VOICES], ['Aria', undefined])).toEqual([
      ['Tom', 'Guy'],
      ['Ivan', 'Eric'],
      ['Anna', 'Jenny'],
    ]);
  });

  test('one for a voice this engine doesn’t have, not for one it can’t use now', () => {
    const voices = group(...VOICES.voices, voice('Paid', 'male', true));
    const cast = [who('Tom', 'male', 'other:Bob'), who('Ivan', 'male', 'Paid')];
    expect(assign(cast, [voices])).toEqual([
      ['Tom', 'Guy'],
      ['Ivan', 'Paid'],
    ]);
  });

  test('none is lost while there is no list of voices', () => {
    const cast = [who('Tom', 'male', 'Guy')];
    expect(assignVoices(cast, 'en', [], [])).toBe(cast);
  });

  test('only those asked for, but never a voice of the others', () => {
    const cast = [who('Tom', 'male', 'Guy'), who('Ivan', 'male'), who('Sam', 'male')];
    const given = assignVoices(cast, 'en', [VOICES], [], ({ name }) => name === 'Sam');
    expect(given.map(({ voices }) => voices['en'])).toEqual(['Guy', undefined, 'Eric']);
  });

  test('those who are heard most first, while the list stays as it is', () => {
    const cast = [who('Ivan', 'male'), who('Sasha'), who('Tom', 'male'), who('Max', 'male')];
    const voices = [group(voice('Guy', 'male'), voice('Eric', 'male'))];
    const heard = new Map([
      ['Ivan', 1],
      ['Sasha', 9],
      ['Max', 7],
    ]);
    const given = assignVoices(cast, 'en', voices, [], () => true, heard);
    // Sasha of unknown gender still takes what the others leave.
    expect(given.map(({ name, voices }) => [name, voices['en']])).toEqual([
      ['Ivan', 'Eric'],
      ['Sasha', undefined],
      ['Tom', undefined],
      ['Max', 'Guy'],
    ]);
  });

  test('favorites first', () => {
    const cast = [who('Anna', 'female'), who('Tom', 'male')];
    TTSUtils.toggleFavoriteVoice('edge-tts', 'Jenny');
    // Of another engine: not this voice.
    TTSUtils.toggleFavoriteVoice('web-speech', 'Eric');
    expect(assign(cast, [VOICES])).toEqual([
      ['Anna', 'Jenny'],
      ['Tom', 'Guy'],
    ]);
  });

  test('a character of unknown gender takes what the others leave', () => {
    const cast = [who('Sam'), who('Anna', 'female'), who('Eva', 'female')];
    expect(assign(cast, [VOICES])).toEqual([
      ['Sam', 'Guy'],
      ['Anna', 'Aria'],
      ['Eva', 'Jenny'],
    ]);
  });

  test('a voice of unknown gender does for anyone, one of the other gender for nobody', () => {
    const cast = [who('Anna', 'female'), who('Eva', 'female'), who('Mia', 'female')];
    const voices = group(voice('Guy', 'male'), voice('Nova'), voice('Aria', 'female'));
    expect(assign(cast, [voices])).toEqual([
      ['Anna', 'Aria'],
      ['Eva', 'Nova'],
      ['Mia', undefined],
    ]);
  });

  test('a voice listed twice is still one voice', () => {
    const voices = group(voice('Guy', 'male'), voice('Guy', 'male'), voice('Eric', 'male'));
    expect(assign([who('Tom'), who('Sam')], [voices])).toEqual([
      ['Tom', 'Guy'],
      ['Sam', 'Eric'],
    ]);
  });

  test('only voices the reader can use', () => {
    const groups = [{ ...VOICES, disabled: true }, group(voice('Paid', 'male', true))];
    const cast = [who('Tom', 'male')];
    expect(assignVoices(cast, 'en', groups, [])).toBe(cast);
  });

  test('voices for other languages stay', () => {
    const cast = [{ ...who('Tom', 'male'), voices: { fr: 'Henri' } }];
    expect(assignVoices(cast, 'en', [VOICES], [])[0]!.voices).toEqual({
      fr: 'Henri',
      en: 'Guy',
    });
  });
});
