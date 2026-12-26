import { describe, expect, test } from 'vitest';
import { applyRoleVoices } from '@/services/tts/roleVoices';
import type { TTSCharacter } from '@/services/tts/types';
import { parseSSMLMarks } from '@/utils/ssml';

const cast = (...names: string[]): TTSCharacter[] =>
  names.map((name) => ({ id: name, name, aliases: [], voices: { xx: `voice-${name}` } }));

const NS = 'xmlns="http://www.w3.org/2001/10/synthesis"';

// What each part of the paragraph is read with: [voice, text], the reading
// voice shown as '-'.
const read = (body: string, characters: TTSCharacter[], before = '') => {
  const ssml = `<speak ${NS} xml:lang="en"><mark name="0"/>${body}</speak>`;
  const { marks } = parseSSMLMarks(applyRoleVoices(ssml, characters, 'xx', before));
  return marks.map((mark) => [mark.voice?.replace('voice-', '') ?? '-', mark.text.trim()]);
};

describe('who says a quote', () => {
  // A quote, its tag and the speaker, as each language sets them.
  test.each([
    ['English', '“Let’s go,” said Tom.', '“Let’s go,”', 'said Tom.', 'Tom'],
    ['English, straight quotes', '"Let\'s go," said Tom.', '"Let\'s go,"', 'said Tom.', 'Tom'],
    ['English, single quotes', '‘Let’s go,’ said Tom.', '‘Let’s go,’', 'said Tom.', 'Tom'],
    ['German', '„Wir gehen“, sagte Karl.', '„Wir gehen“', ', sagte Karl.', 'Karl'],
    ['French', '« On y va », dit Jean.', '« On y va »', ', dit Jean.', 'Jean'],
    ['Russian', '«Пойдём», сказал Иван.', '«Пойдём»', ', сказал Иван.', 'Иван'],
    ['Japanese', '「行こう」と太郎は言った。', '「行こう」', 'と太郎は言った。', '太郎'],
    ['Korean', '“가자.” 철수가 말했다.', '“가자.”', '철수가 말했다.', '철수'],
    ['Chinese', '“走吧。”林岚说。', '“走吧。”', '林岚说。', '林岚'],
    ['Arabic', '«هيا بنا»، قال أحمد.', '«هيا بنا»', '، قال أحمد.', 'أحمد'],
  ])('%s', (_language, body, quote, tag, speaker) => {
    expect(read(body, cast(speaker, 'Zoe'))).toEqual([
      [speaker, quote],
      ['-', tag],
    ]);
  });

  test('a tag before the quote', () => {
    expect(read('林岚说道：“走吧。”', cast('林岚', '苏棠'))).toEqual([
      ['-', '林岚说道：'],
      ['林岚', '“走吧。”'],
    ]);
  });

  test('whom a Chinese quote is said to is not who says it', () => {
    const people = cast('贾母', '黛玉');
    expect(read('贾母又问黛玉：“可有玉没有？”', people)).toEqual([
      ['-', '贾母又问黛玉：'],
      ['贾母', '“可有玉没有？”'],
    ]);
    const asked = '又问黛玉：“可有玉没有？”众人不解。';
    expect(read(asked, people)).toEqual([['-', asked]]);
    expect(read('又问黛玉：“可有玉没有？”黛玉道：“没有。”', people)).toEqual([
      ['-', '又问黛玉：“可有玉没有？”黛玉道：'],
      ['黛玉', '“没有。”'],
    ]);
    // Also with the verb after the name.
    for (const tag of ['贾母向黛玉笑道：', '贾母便拉着黛玉的手说：', '贾母忙告诉黛玉道：']) {
      expect(read(`${tag}“来。”`, people)[1]).toEqual(['贾母', '“来。”']);
    }
    for (const body of ['姊妹们告诉黛玉道：“来。”', '贾母不语。姊妹们对黛玉说：“来。”']) {
      expect(read(body, people)).toEqual([['-', body]]);
    }
    expect(read('只见黛玉说道：“来。”', people)[1]).toEqual(['黛玉', '“来。”']);
    expect(read('这回黛玉笑道：“来。”', people)[1]).toEqual(['黛玉', '“来。”']);
    // A name alone is the speaker, as is one after its verb in other languages.
    expect(read('黛玉：“没有。”', people)[1]).toEqual(['黛玉', '“没有。”']);
    expect(read('قال أحمد: «هيا بنا»', cast('أحمد'))[1]).toEqual(['أحمد', '«هيا بنا»']);
  });

  test('nor when it is said to them after the quote, or elsewhere in the paragraph', () => {
    const people = cast('贾母', '黛玉');
    expect(read('“来。”贾母向黛玉说。', people)[0]).toEqual(['贾母', '“来。”']);
    expect(read('“来。”黛玉说。', people)[0]).toEqual(['黛玉', '“来。”']);
    for (const body of [
      '“来。”姊妹们对黛玉说。',
      '贾母不语。“来。”姊妹们对黛玉说。',
      '又问黛玉：“可有玉没有？”又道：“拿来。”',
      // Named twice, as the listener and as the one who speaks: not the other.
      '贾母问黛玉，黛玉道：“没有。”',
      // Nor whoever else is about.
      '贾母不语。“来。”有人又问黛玉。“去。”',
    ]) {
      expect(read(body, people)).toEqual([['-', body]]);
    }
    expect(read('姊妹们问黛玉，黛玉道：“没有。”', people)[1]).toEqual(['黛玉', '“没有。”']);
  });

  test('nor is one waited for in Chinese', () => {
    const people = cast('贾母', '黛玉');
    const both = read('贾母说：“初九。”不等黛玉说话又接了一句，“天天去呢。”', people);
    expect(both.filter(([, text]) => /“/.test(text!))).toEqual([
      ['贾母', '“初九。”'],
      ['贾母', '“天天去呢。”'],
    ]);
    expect(read('贾母待黛玉坐下，方道：“来。”', people)[1]).toEqual(['贾母', '“来。”']);
    const unnamed = '不等黛玉说话，忙道：“来。”';
    expect(read(unnamed, people)).toEqual([['-', unnamed]]);
    // 待 ends other verbs too: whom a quote is said to is still named.
    const welcomed = '贾母不语。有人招待黛玉：“请坐。”';
    expect(read(welcomed, people)).toEqual([['-', welcomed]]);
    // Waited for until they say it: the quote is theirs.
    expect(read('待黛玉喊道：“快走！”众人才回过神来。', people)).toEqual([
      ['-', '待黛玉喊道：'],
      ['黛玉', '“快走！”'],
      ['-', '众人才回过神来。'],
    ]);
    const hurried = '不等黛玉说话忙道：“来。”';
    expect(read(hurried, people)).toEqual([['-', hurried]]);
    // Several can be waited for at once.
    const seated = '等黛玉、贾母坐下，有人说道：“来。”';
    expect(read(seated, people)).toEqual([['-', seated]]);
    // 等 after a name is "and the others", who speak.
    expect(read('黛玉等都笑道：“来。”', people)[1]).toEqual(['黛玉', '“来。”']);
  });

  test('a name spaced otherwise than in the book', () => {
    const jane = { id: 'j', name: 'Mary  Jane', aliases: [], voices: { xx: 'voice-Jane' } };
    expect(read('“Go,” said Mary\nJane.', [jane])[0]).toEqual(['Jane', '“Go,”']);
  });

  test('a name with a full stop in it doesn’t end its tag', () => {
    const tom = { id: 't', name: 'Tom', aliases: ['Mr. Sawyer'], voices: { xx: 'voice-Tom' } };
    const people = [tom, ...cast('Anna')];
    expect(read('“Go,” said Mr. Sawyer. “Stay,” said Anna.', people)).toEqual([
      ['Tom', '“Go,”'],
      ['-', 'said Mr. Sawyer.'],
      ['Anna', '“Stay,”'],
      ['-', 'said Anna.'],
    ]);
    expect(read('Mr. Sawyer said, “Go!” Anna said, “Stay!”', people)).toEqual([
      ['-', 'Mr. Sawyer said,'],
      ['Tom', '“Go!”'],
      ['-', 'Anna said,'],
      ['Anna', '“Stay!”'],
    ]);
  });

  test('a quote of any length', () => {
    const speech = `${'and so on '.repeat(400)}and on,`;
    for (const quote of [`“${speech}”`, `‘${speech}’`]) {
      expect(read(`${quote} said Tom.`, cast('Tom'))[0]).toEqual(['Tom', quote]);
    }
  });

  test('a tag between two quotes', () => {
    expect(read('“Let’s go,” said Tom, “before it rains.”', cast('Tom', 'Anna'))).toEqual([
      ['Tom', '“Let’s go,”'],
      ['-', 'said Tom,'],
      ['Tom', '“before it rains.”'],
    ]);
  });

  test('tags before each quote, after a comma', () => {
    expect(read('Tom said, “Go!” Anna said, “Stay!”', cast('Tom', 'Anna'))).toEqual([
      ['-', 'Tom said,'],
      ['Tom', '“Go!”'],
      ['-', 'Anna said,'],
      ['Anna', '“Stay!”'],
    ]);
    expect(read('林岚说，“走吧。”苏棠说，“不。”', cast('林岚', '苏棠'))).toEqual([
      ['-', '林岚说，'],
      ['林岚', '“走吧。”'],
      ['-', '苏棠说，'],
      ['苏棠', '“不。”'],
    ]);
  });

  test('a comma before the quote and a name after it: either could speak', () => {
    const body = 'When Anna came in, “Go!” said Tom.';
    expect(read(body, cast('Tom', 'Anna'))).toEqual([['-', body]]);
  });

  test('a name two characters share is nobody’s', () => {
    const [tom, thomas] = cast('Tom', 'Thomas');
    const characters = [
      { ...tom!, aliases: ['Tom', 'Tommy'] },
      { ...thomas!, aliases: ['Tom'] },
    ];
    expect(read('“Go,” said Tom.', characters)).toEqual([['-', '“Go,” said Tom.']]);
    expect(read('“Go,” said Tommy.', characters)[0]).toEqual(['Tom', '“Go,”']);
    expect(read('“Go,” said Thomas.', characters)[0]).toEqual(['Thomas', '“Go,”']);
  });

  test('a name inside the quote is not the speaker', () => {
    expect(read('“Tom, wait,” said Anna.', cast('Tom', 'Anna'))[0]).toEqual([
      'Anna',
      '“Tom, wait,”',
    ]);
  });

  test('another name counts as the same character', () => {
    const tom = { id: 't', name: 'Tom', aliases: ['Mr. Sawyer'], voices: { xx: 'voice-Tom' } };
    expect(read('Tom sat down. “Go,” said Mr. Sawyer.', [tom, ...cast('Anna')])).toEqual([
      ['-', 'Tom sat down.'],
      ['Tom', '“Go,”'],
      ['-', 'said Mr. Sawyer.'],
    ]);
  });

  test('the name next to a quote wins over one elsewhere in the paragraph', () => {
    expect(read('Anna looked away. “Go,” said Tom. “Now.”', cast('Tom', 'Anna'))).toEqual([
      ['-', 'Anna looked away.'],
      ['Tom', '“Go,”'],
      ['-', 'said Tom.'],
      ['Tom', '“Now.”'],
    ]);
  });

  test('two speakers in one paragraph', () => {
    expect(read('“走吧！”林岚说。“不！”苏棠喊。', cast('林岚', '苏棠'))).toEqual([
      ['林岚', '“走吧！”'],
      ['-', '林岚说。'],
      ['苏棠', '“不！”'],
      ['-', '苏棠喊。'],
    ]);
  });

  test.each([
    ['two names in the tag', '“Go,” Tom told Anna.'],
    ['nobody known', '“Go,” said the man.'],
    ['no narration', '“Tom, go.”'],
    ['part of a longer word', '“Look,” said the Tomlinsons.'],
    ['a title', 'Tom read “The Times” every day.'],
    ['a word in quotes', '他看着林岚所谓的“帮忙”没有说话。'],
  ])('stays with the reading voice: %s', (_case, body) => {
    const ssml = `<speak ${NS} xml:lang="en"><mark name="0"/>${body}</speak>`;
    expect(applyRoleVoices(ssml, cast('Tom', 'Anna', '林岚'), 'xx')).toBe(ssml);
  });
});

describe('dialogue set with dashes', () => {
  test.each([
    ['Russian', '— Пойдём, — сказал Иван. — Пора.', 'Иван', ['Пойдём,', 'сказал Иван.', 'Пора.']],
    ['Spanish', '—Vamos —dijo Juan—. Es tarde.', 'Juan', ['Vamos', 'dijo Juan', '. Es tarde.']],
    ['Polish', '– Chodźmy – powiedział Jan.', 'Jan', ['Chodźmy', 'powiedział Jan.']],
  ])('%s', (_language, body, speaker, [speech, tag, more]) => {
    const parts = read(body, cast(speaker, 'Zoe')).map(([voice, text]) => [
      voice,
      text!.replace(/^[—–]\s*|\s*[—–]$/g, ''),
    ]);
    expect(parts).toEqual([[speaker, speech], ['-', tag], ...(more ? [[speaker, more]] : [])]);
  });

  test('a dash inside a line of speech is not a tag', () => {
    const ssml = `<speak ${NS}><mark name="0"/>— Я — Иван.</speak>`;
    expect(applyRoleVoices(ssml, cast('Иван'), 'xx')).toBe(ssml);
  });
});

describe('the paragraph around it', () => {
  test('a quote over several sentences and inline tags stays one speaker’s', () => {
    const body =
      '“Go. <mark name="1"/>It’s <lang xml:lang="fr">très</lang> late &amp; dark,” said Tom.';
    expect(read(body, cast('Tom', 'Anna'))).toEqual([
      ['Tom', '“Go.'],
      ['Tom', 'It’s'],
      ['Tom', 'très'],
      ['Tom', 'late & dark,”'],
      ['-', 'said Tom.'],
    ]);
  });

  test('reading from the middle of a paragraph knows what came before', () => {
    expect(read('Run!” said Tom.', cast('Tom', 'Anna'), '“Go. ')).toEqual([
      ['Tom', 'Run!”'],
      ['-', 'said Tom.'],
    ]);
  });

  test('words in another language are read in the character’s voice for it', () => {
    const body = 'Tom said: “<lang xml:lang="fr-FR">Bonjour.</lang> Hello.”';
    const [tom] = cast('Tom');
    const voices = { fr: 'voice-Jean' };
    expect(read(body, [{ ...tom!, voices: { ...tom!.voices, ...voices } }])).toEqual([
      ['-', 'Tom said:'],
      ['Jean', 'Bonjour.'],
      ['Tom', 'Hello.”'],
    ]);
    // And only there without a voice for the paragraph's.
    expect(read(body, [{ ...tom!, voices }])).toEqual([
      ['-', 'Tom said: “'],
      ['Jean', 'Bonjour.'],
      ['-', 'Hello.”'],
    ]);
  });

  test('a character without a voice in this language is read with the reading voice', () => {
    const characters = [{ ...cast('Tom')[0]!, voices: { fr: 'v' } }, ...cast('Anna')];
    const ssml = `<speak ${NS}><mark name="0"/>“Go,” said Tom.</speak>`;
    expect(applyRoleVoices(ssml, characters, 'xx')).toBe(ssml);
  });

  test('a voice id reaches the engine as it is, whatever the text clean-up replaces', () => {
    const voice = 'my "voice" <a> – b·c&d';
    const characters = [{ ...cast('Tom')[0]!, voices: { xx: voice } }];
    const ssml = applyRoleVoices(
      `<speak ${NS}><mark name="0"/>“Go,” said Tom.</speak>`,
      characters,
      'xx',
    ).replace(/[–—]/g, ',');
    expect(parseSSMLMarks(ssml).marks[0]!.voice).toBe(voice);
  });
});
