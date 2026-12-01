import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { PacerController, PacerWordDetail } from '@/services/pacer/PacerController';
import { FoliateView } from '@/types/view';

// One paragraph per entry, in section 0. Uses the window's own document, as
// paragraph ends are found from computed styles.
function makePacer(paragraphs: string[], layout = 'reflowable') {
  const doc = document;
  doc.body.innerHTML = paragraphs.map((p) => `<p>${p}</p>`).join('');
  const view = {
    book: { rendition: { layout } },
    renderer: { primaryIndex: 0, getContents: () => [{ doc, index: 0 }] },
    resolveCFI: (cfi: string) => ({
      index: 0,
      // Test CFIs name a word by its text: 'at:Three' starts at that word.
      // 'unresolvable' resolves to nothing, as a PDF page's CFI can.
      anchor: (d: Document) => {
        if (cfi === 'unresolvable') return null;
        const range = d.createRange();
        const text = d.body.querySelectorAll('p')[1]!.firstChild!;
        const start = text.textContent!.indexOf(cfi.slice(3));
        range.setStart(text, start);
        range.setEnd(text, start);
        return range;
      },
    }),
  } as unknown as FoliateView;

  const pacer = new PacerController(view);
  const shown: string[] = [];
  pacer.addEventListener('pacer-word', (e) => {
    shown.push((e as CustomEvent<PacerWordDetail>).detail.range.toString());
  });
  return { pacer, shown };
}

describe('PacerController', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('highlights each word in turn at the set speed', () => {
    const { pacer, shown } = makePacer(['One two three']);
    pacer.setWpm(300); // 200 ms a word
    pacer.start();
    expect(shown).toEqual(['One']);

    vi.advanceTimersByTime(199);
    expect(shown).toEqual(['One']);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual(['One', 'two']);
    vi.advanceTimersByTime(200);
    expect(shown).toEqual(['One', 'two', 'three']);
  });

  test('pauses longer after punctuation', () => {
    const { pacer, shown } = makePacer(['Stop. Go']);
    pacer.setWpm(300);
    pacer.start();
    vi.advanceTimersByTime(200);
    expect(shown).toEqual(['Stop.']);
    vi.advanceTimersByTime(100);
    expect(shown).toEqual(['Stop.', 'Go']);
  });

  test('keeps the speed between 40 and 1000 wpm, in steps of 5', () => {
    const { pacer } = makePacer(['One']);
    pacer.setWpm(10);
    expect(pacer.state.wpm).toBe(40);
    pacer.setWpm(5000);
    expect(pacer.state.wpm).toBe(1000);
    pacer.setWpm(252);
    expect(pacer.state.wpm).toBe(250);
  });

  test('a new speed applies from the next word', () => {
    const { pacer, shown } = makePacer(['One two three four']);
    pacer.setWpm(300);
    pacer.start();
    vi.advanceTimersByTime(200);
    pacer.setWpm(600); // 100 ms a word, from 'three'
    vi.advanceTimersByTime(200);
    expect(shown).toEqual(['One', 'two', 'three']);
    vi.advanceTimersByTime(100);
    expect(shown).toEqual(['One', 'two', 'three', 'four']);
  });

  test('pause holds the highlight and resume continues from it', () => {
    const { pacer, shown } = makePacer(['One two three']);
    pacer.setWpm(300);
    pacer.start();
    pacer.pause();
    vi.advanceTimersByTime(1000);
    expect(shown).toEqual(['One']);
    expect(pacer.state.playing).toBe(false);

    pacer.resume();
    vi.advanceTimersByTime(200);
    expect(shown.slice(-2)).toEqual(['One', 'two']);
  });

  test('highlights chunks that end with the sentence', () => {
    const { pacer, shown } = makePacer(['One two three. Four']);
    pacer.setWpm(300);
    pacer.setChunkSize(2);
    pacer.start();
    expect(shown).toEqual(['One two']);
    vi.advanceTimersByTime(400);
    expect(shown).toEqual(['One two', 'three.']);
  });

  test('back one sentence goes to the start of the previous sentence, one further each time', () => {
    const { pacer, shown } = makePacer(['One two. Three four. Five six seven']);
    pacer.setWpm(300);
    pacer.start();
    vi.advanceTimersByTime(200 + 300 + 200 + 300 + 200); // One, two., Three, four., Five
    expect(shown.at(-1)).toBe('six');

    pacer.backSentence();
    expect(shown.at(-1)).toBe('Three');
    vi.advanceTimersByTime(200); // reading on, to 'four.'
    pacer.backSentence();
    expect(shown.at(-1)).toBe('One');
    pacer.backSentence();
    expect(shown.at(-1)).toBe('One');
  });

  test('a sentence also starts at a new paragraph', () => {
    const { pacer, shown } = makePacer(['Title', 'One two']);
    pacer.setWpm(300);
    pacer.start();
    vi.advanceTimersByTime(400); // Title, One
    expect(shown.at(-1)).toBe('two');
    pacer.backSentence();
    expect(shown.at(-1)).toBe('Title');
  });

  test('a PDF line is not a paragraph', () => {
    // A PDF's text layer puts each line in a box of its own.
    const { pacer, shown } = makePacer(['One two', 'three. Four five'], 'pre-paginated');
    pacer.setWpm(300);
    pacer.start();
    vi.advanceTimersByTime(200 + 200 + 300 + 200); // One, two, three., Four
    expect(shown.at(-1)).toBe('five');
    pacer.backSentence();
    expect(shown.at(-1)).toBe('One');
  });

  test('starts at the word at a position', () => {
    const { pacer, shown } = makePacer(['One two', 'Three four']);
    pacer.start('at:four');
    expect(shown).toEqual(['four']);
  });

  test('starts at the first word when the position resolves to nothing', () => {
    const { pacer, shown } = makePacer(['One two', 'Three four']);
    pacer.start('unresolvable');
    expect(shown).toEqual(['One']);
  });

  test('asks for the next section when the words run out', () => {
    const { pacer } = makePacer(['One two']);
    const onNext = vi.fn();
    pacer.addEventListener('pacer-request-next-page', onNext);
    pacer.setWpm(300);
    pacer.start();
    vi.advanceTimersByTime(200);
    expect(onNext).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  test('stop ends playback and tells listeners to clear the highlight', () => {
    const { pacer, shown } = makePacer(['One two three']);
    const onStop = vi.fn();
    pacer.addEventListener('pacer-stop', onStop);
    pacer.start();
    pacer.stop();
    vi.advanceTimersByTime(5000);
    expect(shown).toEqual(['One']);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(pacer.state.playing).toBe(false);
  });
});
