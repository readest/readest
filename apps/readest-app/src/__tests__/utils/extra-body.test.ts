import { describe, expect, it } from 'vitest';
import { fillPlaceholders, parseExtraBody, withExtraBody } from '@/utils/extraBody';

describe('parseExtraBody', () => {
  it('reads a JSON object, and nothing typed as no fields', () => {
    expect(parseExtraBody('{"a": 1}')).toEqual({ a: 1 });
    expect(parseExtraBody(' \n')).toEqual({});
    expect(parseExtraBody(undefined)).toEqual({});
  });

  it.each(['{"a": 1', 'a: 1', '[1]', '"a"', '1', 'null'])('refuses %s', (text) => {
    expect(parseExtraBody(text)).toBeNull();
  });
});

describe('fillPlaceholders', () => {
  it('fills strings at any depth and leaves the rest as it is', () => {
    expect(
      fillPlaceholders(
        { id: '{{voice}}', list: ['a-{{voice}}', 2], deep: { on: true, none: null }, x: '{{y}}' },
        { voice: '$& "v"' },
      ),
    ).toEqual({
      id: '$& "v"',
      list: ['a-$& "v"', 2],
      deep: { on: true, none: null },
      x: '{{y}}',
    });
  });
});

describe('withExtraBody', () => {
  it('sends a field under another name', () => {
    expect(
      withExtraBody(
        { input: 'Hi', voice: 'v1' },
        '{"voice": null, "voice_id": "{{voice}}", "delivery_method": "audio"}',
        { voice: 'v1' },
      ),
    ).toEqual({ input: 'Hi', voice_id: 'v1', delivery_method: 'audio' });
  });

  it('changes nothing without extra fields', () => {
    expect(withExtraBody({ a: null, b: 1 }, undefined, {})).toEqual({ a: null, b: 1 });
  });
});
