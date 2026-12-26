// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ generate: vi.fn(), translator: vi.fn() }));
vi.mock('@/services/translators/custom/openaiCompatible', async (original) => ({
  ...(await original<object>()),
  generateChatText: h.generate,
}));
vi.mock('@/services/dictionaries/providers/contextProvider', () => ({
  getAITranslator: h.translator,
}));

import { askGenders } from '@/services/xray/genders';
import { estimateTokens } from '@/services/xray/tokens';
import type { XRayEntity } from '@/services/xray/types';

const person = (name: string, aliases: string[] = []): XRayEntity => ({
  name,
  type: 'character',
  aliases,
  description: `about ${name}`,
  facts: [{ key: 'Home', value: 'Kazan' }],
  quotes: [{ text: 'from the book', cfi: 'a' }],
});

describe('askGenders', () => {
  const { signal } = new AbortController();

  beforeEach(() => {
    h.generate.mockReset();
    h.translator.mockReset().mockResolvedValue({ id: 't', name: 'LLM' });
  });

  it('asks the X-Ray’s AI by name and description, without text of the book', async () => {
    h.generate.mockResolvedValue(
      '{"entities": [{"name": "Anna", "gender": "female"}, {"name": "boris", "gender": "male"}, {"name": "Sasha", "gender": "unknown"}, {"name": "Eve", "gender": "female"}]}',
    );
    const genders = await askGenders(
      [person('Anna', ['Annie']), person('Boris'), person('Sasha')],
      signal,
    );
    expect([...genders]).toEqual([
      ['Anna', 'female'],
      ['Boris', 'male'],
    ]);
    expect(h.translator).toHaveBeenCalledWith('xray');
    const { prompt } = h.generate.mock.calls[0]![1];
    expect(JSON.parse(prompt).characters[0]).toEqual({
      name: 'Anna',
      aliases: ['Annie'],
      description: 'about Anna',
    });
  });

  it('asks about a long list in parts, and keeps the answers of the others when one fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const people = Array.from({ length: 45 }, (_, i) => person(`P${i}`));
    h.generate.mockImplementation(async (_translator, { prompt }) => {
      const { characters } = JSON.parse(prompt) as { characters: { name: string }[] };
      if (characters[0]!.name === 'P20') throw new Error('too long');
      const entities = characters.map(({ name }) => ({ name, gender: 'male' }));
      return JSON.stringify({ entities });
    });
    const genders = await askGenders(people, signal);
    expect(h.generate).toHaveBeenCalledTimes(3);
    expect([genders.size, genders.has('P19'), genders.has('P20'), genders.has('P44')]).toEqual([
      25,
      true,
      false,
      true,
    ]);
  });

  it('asks about fewer at once when much is known of them', async () => {
    // An on-device model has 4,096 tokens for the prompt and its reply.
    h.generate.mockResolvedValue('{"entities": []}');
    const people = Array.from({ length: 20 }, (_, i) => ({
      ...person(`P${i}`),
      description: '她是府里的人。'.repeat(i % 2 ? 30 : 10),
    }));
    await askGenders(people, signal);
    const prompts = h.generate.mock.calls.map(([, { prompt }]) => prompt as string);
    expect(Math.max(...prompts.map(estimateTokens))).toBeLessThanOrEqual(1024);
    expect(
      prompts.flatMap((prompt) =>
        JSON.parse(prompt).characters.map(({ name }: { name: string }) => name),
      ),
    ).toEqual(people.map(({ name }) => name));
  });

  it('asks no more once it is stopped, and keeps the answers it has', async () => {
    const warn = vi.spyOn(console, 'warn').mockClear();
    const controller = new AbortController();
    h.generate.mockImplementation(async (_translator, { prompt }) => {
      const { characters } = JSON.parse(prompt) as { characters: { name: string }[] };
      if (characters[0]!.name === 'P20') {
        controller.abort();
        throw new Error('Aborted');
      }
      return JSON.stringify({
        entities: characters.map(({ name }) => ({ name, gender: 'male' })),
      });
    });
    const people = Array.from({ length: 60 }, (_, i) => person(`P${i}`));
    const genders = await askGenders(people, controller.signal);
    expect(h.generate).toHaveBeenCalledTimes(2);
    expect(genders.size).toBe(20);
    expect(warn).not.toHaveBeenCalled();
  });

  it('knows none when the AI can’t be asked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.generate.mockRejectedValue(new Error('offline'));
    expect((await askGenders([person('Anna')], signal)).size).toBe(0);
    h.translator.mockResolvedValue(undefined);
    expect((await askGenders([person('Anna')], signal)).size).toBe(0);
  });
});
