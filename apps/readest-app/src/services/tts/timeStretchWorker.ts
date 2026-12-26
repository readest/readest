import { timeStretch } from './timeStretch';

export type TimeStretchRequest = {
  id: number;
  samples: Float32Array;
  sampleRate: number;
  tempo: number;
};
export type TimeStretchResponse = { id: number; samples: Float32Array };

// Stretching a sentence takes tens to hundreds of milliseconds, once per
// sentence at any speed other than 1x. In a worker it no longer holds up
// input, the word highlight or scrolling while Read Aloud plays. One worker
// serves every sentence; if workers are unavailable or it fails, the page
// stretches the sentence itself.
let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, (samples: Float32Array | null) => void>();

const getWorker = () => {
  if (worker !== undefined) return worker;
  worker = null;
  if (typeof Worker === 'undefined') return worker;
  try {
    const created = new Worker(new URL('../../workers/time-stretch.worker.ts', import.meta.url), {
      type: 'module',
    });
    created.onmessage = (event: MessageEvent<TimeStretchResponse>) => {
      pending.get(event.data.id)?.(event.data.samples);
      pending.delete(event.data.id);
    };
    created.onerror = () => {
      created.terminate();
      worker = null;
      for (const resolve of pending.values()) resolve(null);
      pending.clear();
    };
    worker = created;
  } catch (error) {
    console.warn('Time-stretch worker unavailable, stretching on the page:', error);
  }
  return worker;
};

export const timeStretchInWorker = async (
  input: Float32Array,
  sampleRate: number,
  tempo: number,
): Promise<Float32Array> => {
  const stretcher = getWorker();
  if (stretcher) {
    const id = nextId++;
    // A copy to transfer: the input is a view of the decoded audio.
    const samples = input.slice();
    const stretched = await new Promise<Float32Array | null>((resolve) => {
      pending.set(id, resolve);
      const request: TimeStretchRequest = { id, samples, sampleRate, tempo };
      stretcher.postMessage(request, [samples.buffer]);
    });
    if (stretched) return stretched;
  }
  return timeStretch(input, sampleRate, tempo);
};
