import { describe, expect, it } from 'vitest';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

const names = (ssml: string) => parseSSMLMarks(ssml).marks.map((mark) => mark.name);

describe('parseSSMLMarks mark attributes', () => {
  it('reads the per-mark voice and origin attributes', () => {
    const { marks } = parseSSMLMarks(
      '<speak><mark name="1" origin="1" voice="voice-lin"/>林岚说道：' +
        '<mark name="1~1" origin="1" voice="voice-tang"/>“走吧。”</speak>',
    );
    expect(marks).toHaveLength(2);
    expect(marks[0]).toMatchObject({
      name: '1',
      originName: '1',
      voice: 'voice-lin',
      text: '林岚说道：',
    });
    expect(marks[1]).toMatchObject({
      name: '1~1',
      originName: '1',
      voice: 'voice-tang',
      text: '“走吧。”',
    });
  });

  it('omits voice and origin when a mark has neither attribute', () => {
    const { marks } = parseSSMLMarks('<speak><mark name="0"/>门开了。</speak>');
    expect(marks[0]).toMatchObject({ name: '0', text: '门开了。' });
    expect(marks[0] && 'voice' in marks[0]).toBe(false);
    expect(marks[0] && 'originName' in marks[0]).toBe(false);
  });
});

describe('splitQuotedAttributionMarks', () => {
  it('cuts a colon lead-in before its opening quote', () => {
    const out = splitQuotedAttributionMarks('<speak><mark name="1"/>林岚说道：“走吧。”</speak>');
    expect(names(out)).toEqual(['1', '1~1']);
    const { marks } = parseSSMLMarks(out);
    expect(marks[0]).toMatchObject({ text: '林岚说道：', originName: '1' });
    expect(marks[1]).toMatchObject({ text: '“走吧。”', originName: '1' });
  });

  it('cuts a comma lead-in whose quote reads as speech', () => {
    const out = splitQuotedAttributionMarks(
      '<speak><mark name="3"/>她抵抗着，“别碰我！！！”</speak>',
    );
    expect(names(out)).toEqual(['3', '3~1']);
  });

  it('leaves a cited quote after a colon untouched', () => {
    const ssml = '<speak><mark name="4"/>名单如下：“林岚，苏棠。”</speak>';
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });

  it('cuts a wedged attribution tag into three runs', () => {
    const out = splitQuotedAttributionMarks(
      '<speak><mark name="2"/>“走吧，”林岚说，“等等。”</speak>',
    );
    expect(names(out)).toEqual(['2', '2~1', '2~2']);
    const { marks } = parseSSMLMarks(out);
    expect(marks.map((mark) => mark.text)).toEqual(['“走吧，”', '林岚说，', '“等等。”']);
    expect(marks.every((mark) => mark.originName === '2')).toBe(true);
  });

  it('leaves a mark with inline tags untouched', () => {
    const ssml = '<speak><mark name="5"/><emphasis>林岚</emphasis>说道：“走吧。”</speak>';
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });
});
