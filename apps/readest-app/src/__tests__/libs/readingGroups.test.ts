import { describe, expect, it } from 'vitest';
import { extractInviteToken } from '@/libs/readingGroups';

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';

describe('extractInviteToken', () => {
  it.each([
    [TOKEN],
    [`  ${TOKEN}  `],
    [`https://web.readest.com/g/${TOKEN}`],
    [`https://web.readest.com/g/${TOKEN}/`],
    [`https://web.readest.com/g/${TOKEN}?utm_source=chat`],
  ])('reads the token from %s', (input) => {
    expect(extractInviteToken(input)).toBe(TOKEN);
  });

  it.each([
    [''],
    ['hello'],
    [`${TOKEN}x`],
    ['https://web.readest.com/g/short'],
  ])('rejects %s', (input) => {
    expect(extractInviteToken(input)).toBeNull();
  });
});
