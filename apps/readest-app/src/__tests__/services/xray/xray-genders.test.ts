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
  beforeEach(() => {
    h.generate.mockReset();
    h.translator.mockReset().mockResolvedValue({ id: 't', name: 'LLM' });
  });

  it('asks the X-Ray’s AI by name and description, without text of the book', async () => {
    h.generate.mockResolvedValue(
      '{"entities": [{"name": "Anna", "gender": "female"}, {"name": "boris", "gender": "male"}, {"name": "Sasha", "gender": "unknown"}, {"name": "Eve", "gender": "female"}]}',
    );
    const genders = await askGenders([person('Anna', ['Annie']), person('Boris'), person('Sasha')]);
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
    const genders = await askGenders(people);
    expect(h.generate).toHaveBeenCalledTimes(3);
    expect([genders.size, genders.has('P19'), genders.has('P20'), genders.has('P44')]).toEqual([
      25,
      true,
      false,
      true,
    ]);
  });

  it('knows none when the AI can’t be asked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.generate.mockRejectedValue(new Error('offline'));
    expect((await askGenders([person('Anna')])).size).toBe(0);
    h.translator.mockResolvedValue(undefined);
    expect((await askGenders([person('Anna')])).size).toBe(0);
  });
});
