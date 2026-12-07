import { timeStretch } from '../services/tts/timeStretch';
import type { TimeStretchRequest, TimeStretchResponse } from '../services/tts/timeStretchWorker';

const workerContext: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

workerContext.onmessage = (event: MessageEvent<TimeStretchRequest>) => {
  const { id, samples, sampleRate, tempo } = event.data;
  const response: TimeStretchResponse = { id, samples: timeStretch(samples, sampleRate, tempo) };
  workerContext.postMessage(response, [response.samples.buffer]);
};
