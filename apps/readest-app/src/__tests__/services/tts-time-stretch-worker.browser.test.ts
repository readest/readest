import { afterEach, describe, expect, test, vi } from 'vitest';

import { timeStretch } from '@/services/tts/timeStretch';
import { timeStretchInWorker } from '@/services/tts/timeStretchWorker';

// Two seconds of a tone at 48 kHz, the rate Chromium decodes speech to.
const tone = () => {
  const samples = new Float32Array(96000);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.3 * Math.sin(i / 8);
  return samples;
};

describe('timeStretchInWorker', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('returns what the page would, and leaves the decoded audio intact', async () => {
    // Counts the worker's replies, so a fallback to the page can't pass.
    let replies = 0;
    const PageWorker = Worker;
    vi.stubGlobal(
      'Worker',
      class extends PageWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          this.addEventListener('message', () => replies++);
        }
      },
    );
    const decoded = tone();
    const input = decoded.subarray(1000, 90000);

    const stretched = await timeStretchInWorker(input, 48000, 1.3);

    expect(replies).toBe(1);
    expect(stretched).toEqual(timeStretch(input, 48000, 1.3));
    expect(decoded).toEqual(tone());
  });
});
