#!/usr/bin/env python3
"""Writes the word lists of Readest's on-screen Chinese and Japanese keyboards.

    scripts/keyboard-words.py OUT     # OUT/zh-CN.txt, zh-TW.txt, ja.txt, LICENSES.txt

A list is what readest-app's src/utils/inputMethods.ts reads: lines sorted by what is typed (pinyin
without spaces, zhuyin with and without its tones, hiragana), each followed by its words, the
likeliest first, with a two-digit cost before each (about -5 ln p, so costs add up over a sentence):

    nihao 18你好
    n* 29你 35那             (what to offer for n: its likeliest longer words, where there are too
                              many to go through, and in pinyin the words with these initials)

The sources are fetched once, at pinned versions, into words/ (gitignored).
"""
import base64
import collections
import hashlib
import math
import operator
import pathlib
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PINYIN = ('https://android.googlesource.com/platform/packages/inputmethods/PinyinIME/+/'
          '49aebad1c1cfbbcaa9288ffed5161e79e57c3679/%s?format=TEXT')
ZHUYIN = ('https://raw.githubusercontent.com/openvanilla/McBopomofo/'
          'be42b296b2c1b1b88af8d5cc16592ea4b02a35c7/%s')
MOZC = ('https://raw.githubusercontent.com/google/mozc/'
        '12158a2d9f822f9ce259e8bd95925b6d886654f0/src/data/dictionary_oss/%s')

# A word costs this much more than its frequency says, so that one long word beats several short.
WORD = 6
# Words typed by the first letter of each syllable (nh for 你好) come after those typed in full.
INITIALS = 20
INITIALS_PER_KEY = 8
# A prefix of more keys than this gets a line of its likeliest words.
MANY_KEYS = 40
LIKELIEST = 12
# How often McBopomofo's corpus has a zhuyin phrase that is kept.
MIN_COUNT = 3
# Mozc's cost (-500 ln p) of the rarest Japanese words kept; kanji by themselves are kept further.
JA_WORD, JA_KANJI = 8500, 11000

Lists = dict[str, dict[str, int]]


def fetch(url: str, sha256: str) -> bytes:
    path = ROOT / 'words' / sha256
    if not path.exists():
        with urllib.request.urlopen(url, timeout=120) as response:
            data = response.read()
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(data)
    data = path.read_bytes()
    actual = hashlib.sha256(data).hexdigest()
    if actual != sha256:
        path.unlink()
        sys.exit(f'{url}: sha256 {actual}, expected {sha256}')
    return base64.b64decode(data) if url.endswith('?format=TEXT') else data


def add(words: Lists, key: str, word: str, cost: float) -> None:
    cost = max(0, min(99, round(cost)))
    if cost < words[key].get(word, 100):
        words[key][word] = cost


def write(path: pathlib.Path, words: Lists, shortcuts: Lists | None = None) -> None:
    shortcuts = shortcuts or {}
    under = collections.defaultdict(list)
    for key in words:
        for end in range(1, len(key)):
            under[key[:end]].append(key)
    lines = dict(words)
    for prefix in {*under, *shortcuts}:
        keys = under[prefix]
        if len(keys) <= MANY_KEYS and prefix not in shortcuts:
            continue
        best = dict(shortcuts.get(prefix, {}))
        for key in keys:
            for word, cost in words[key].items():
                best[word] = min(cost, best.get(word, 100))
        lines[prefix + '*'] = dict(sorted(best.items(), key=lambda e: e[1])[:LIKELIEST])
    with path.open('w', encoding='utf-8', newline='\n') as out:
        for key in sorted(lines):
            found = sorted(lines[key].items(), key=lambda e: e[1])
            out.write(' '.join([key, *(f'{cost:02}{word}' for word, cost in found)]) + '\n')
    print(f'{path.name}: {len(words)} keys, {path.stat().st_size >> 10} kB')


def pinyin() -> tuple[Lists, Lists]:
    raw = fetch(PINYIN % 'jni/data/rawdict_utf16_65105_freq.txt', SHA['pinyin']).decode('utf-16')
    rows = [line.split(' ', 3) for line in raw.splitlines() if line]
    total = sum(float(row[1]) for row in rows)
    words: Lists = collections.defaultdict(dict)
    by_initials = collections.defaultdict(list)
    for word, frequency, traditional, syllables in rows:
        # m, n, ng: a lone consonant would split every pinyin typed halfway
        if traditional == '1' or not any(vowel in syllables for vowel in 'aeiouv'):
            continue
        cost = WORD - 5 * math.log(float(frequency) / total)
        add(words, syllables.replace(' ', ''), word, cost)
        if len(word) > 1:
            by_initials[''.join(s[0] for s in syllables.split())].append((cost, word))
    shortcuts: Lists = collections.defaultdict(dict)
    for key, found in by_initials.items():
        for cost, word in sorted(found)[:INITIALS_PER_KEY]:
            add(shortcuts, key, word, cost + INITIALS)
    return words, shortcuts


def zhuyin() -> Lists:
    def rows(name: str) -> list[list[str]]:
        text = fetch(ZHUYIN % f'Source/Data/{name}', SHA[name]).decode()
        return [line.split() for line in text.splitlines() if line and line[0] != '#']

    counts = {row[0]: int(row[1]) for row in rows('phrase.occ')}
    total = sum(counts.values())
    main_reading = {row[0]: row[1] for row in rows('heterophony1.list')}
    readings = [(row[0], row[1:]) for row in rows('BPMFMappings.txt')]
    readings += [(row[0], [row[1]]) for row in rows('BPMFBase.txt') if row[-1] == 'big5']
    words: Lists = collections.defaultdict(dict)
    for word, syllables in readings:
        count = counts.get(word, 0)
        if '_' in syllables[0] or word == syllables[0]:
            continue
        if len(word) > 1 and count < MIN_COUNT:
            continue
        # the counts are by character: another reading than its main one is rarer
        if len(word) == 1 and main_reading.get(word, syllables[0]) != syllables[0]:
            count /= 20
        cost = WORD - 5 * math.log((count + 0.5) / total)
        toned = ''.join(syllables)
        add(words, toned, word, cost)
        add(words, ''.join(c for c in toned if c not in 'ˊˇˋ˙'), word, cost)
    return words


def class_costs() -> list[float]:
    """-500 ln p of each of Mozc's word classes. Mozc gives a word's cost within its class only, and
    how likely each class is after each other: where that settles is how common a class is."""
    size, *costs = map(int, fetch(MOZC % 'connection_single_column.txt', SHA['mozc-classes']).split())
    rows = []
    for i in range(size):
        row = [math.exp(-cost / 500) for cost in costs[i * size : (i + 1) * size]]
        total = sum(row)
        rows.append([p / total for p in row])
    after = list(zip(*rows))
    common = [1 / size] * size
    for _ in range(8):
        common = [sum(map(operator.mul, common, column)) for column in after]
    return [-500 * math.log(p) for p in common]


def japanese() -> Lists:
    classes = class_costs()
    words: Lists = collections.defaultdict(dict)
    for i, sha256 in enumerate(SHA['mozc']):
        for line in fetch(MOZC % f'dictionary{i:02}.txt', sha256).decode().splitlines():
            reading, word_class, _, cost, word = line.split('\t')[:5]
            if ' ' in word or not all('ぁ' <= c <= 'ゖ' or c == 'ー' for c in reading):
                continue
            total = int(cost) + classes[int(word_class)]
            if total <= (JA_KANJI if len(word) == 1 else JA_WORD):
                add(words, reading, word, WORD + total / 100)
    return words


SHA = {
    'pinyin': '40037fa60dc5ff5b3b94a572a9cadf5fd107830903895172fcb70edd5917cebb',
    'pinyin-license': '5d22aca63a1393cc148f542ac923b9824b8a2a044ab1d3218859868524547a42',
    'phrase.occ': '00984578d38b756fa85a7129c545d88dbe5c7ab4f3ae6b1d86cc6722ae2c83cc',
    'heterophony1.list': 'dd56ab4cdfc2980dcb239d3a1bf20d0017cffe49276bf06b4fd33d696942fcd5',
    'BPMFMappings.txt': 'e4aa254ab190ead8578b55cbf3ebf759628de00a38a83f20eddbf12b8ba10ab5',
    'BPMFBase.txt': '0acea11158afb2d4bf6e81729b427c3807c377c9656f6438221ac510ccae29bd',
    'zhuyin-license': '72ed32193b0c629def66df63791b2fb125946b593a3251380e6b949488f47b72',
    'mozc': [
        '5b81c3daccdb4cd61606d61f136ed1f553df64ffde3f3ebcb586e389fb298f83',
        '1cc98c17fb138adacfa380074519923b3509fa6b153eb2bb71ca0889e090c80a',
        '5541d559213a80dfd63c81b1e6976f20d5321342103cdb1e3b8aeb727fb4f99f',
        '2f40116c3fc09edea0989f2856f556a34d25f1cc239b56e7243e175c30290a8f',
        '1b08889c527afc3dad403f89452d1fc60187fed8131eb1101ffadb0ecb82bc9a',
        '614b4b8246173e68d80bfaae897dfb4990eac3ee9c8bb2eedc3c1f2a3d681d00',
        'f22dd6184e46e49ec302b42746626af3d4e0ecd269b3b96316e57343af777c34',
        'd05ecfb3d4e4ae721637dba56ff63057255ebb8e350b0e2996796df9323a5755',
        'b5446c22b68efed2f8b070abd8b127d352a74c21398e59ab40dbf5b4f8ae8906',
        '1258bf824c44186917a6501884f336b7c04aad1983e7d7e60573800ef39aa886',
    ],
    'mozc-classes': '07aa59453223ecbff74739b5219da7bfdc6a3691a6f8a13a56fc2d4d509432c5',
    'mozc-license': '6b1de66bc6fa30e0b45dc45b8c8f6c57bd78aff923c261a3efffac8eb86f7bac',
}

if __name__ == '__main__':
    out = pathlib.Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    write(out / 'zh-CN.txt', *pinyin())
    write(out / 'zh-TW.txt', zhuyin())
    write(out / 'ja.txt', japanese())
    licenses = [
        ('zh-CN.txt: Android PinyinIME', fetch(PINYIN % 'NOTICE', SHA['pinyin-license'])),
        ('zh-TW.txt: McBopomofo', fetch(ZHUYIN % 'LICENSE.txt', SHA['zhuyin-license'])),
        ('ja.txt: Mozc', fetch(MOZC % 'README.txt', SHA['mozc-license'])),
    ]
    (out / 'LICENSES.txt').write_text(
        '\n\n'.join(f'== {name}\n\n{text.decode().strip()}' for name, text in licenses) + '\n')
