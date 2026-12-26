// Fake Web Audio primitives for jsdom tests. The fake clock is manual:
// advanceTo(t) fires due onended callbacks in end-time order, awaiting
// microtasks between each so schedulers and waiters can react, matching how
// the real audio clock interleaves with the JS task queue.

import type {
  TTSAudioBuffer,
  TTSAudioBufferSourceNode,
  TTSAudioContext,
  TTSAudioGainNode,
} from '@/services/tts/WebAudioPlayer';

export class FakeAudioBuffer implements TTSAudioBuffer {
  constructor(
    public samples: Float32Array,
    public readonly sampleRate: number,
  ) {}
  get length() {
    return this.samples.length;
  }
  get duration() {
    return this.samples.length / this.sampleRate;
  }
  getChannelData(_channel: number): Float32Array {
    return this.samples;
  }
  copyToChannel(source: Float32Array, _channel: number): void {
    this.samples.set(source.subarray(0, this.samples.length));
  }
}

export class FakeSourceNode implements TTSAudioBufferSourceNode {
  buffer: TTSAudioBuffer | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  offset = 0;
  stopped = false;
  stoppedAt: number | null = null;
  connected = false;
  endedFired = false;

  constructor(private ctx: FakeAudioContext) {}

  connect(_destination: unknown): void {
    this.connected = true;
  }
  start(when = 0, offset = 0): void {
    this.startedAt = Math.max(when, this.ctx.currentTime);
    this.offset = offset;
    this.ctx.sources.push(this);
  }
  stop(when = 0): void {
    this.stoppedAt = Math.max(when, this.ctx.currentTime);
    this.stopped = true;
    this.onended?.();
  }
  get endTime(): number {
    return (this.startedAt ?? 0) + (this.buffer?.duration ?? 0) - this.offset;
  }
}

export class FakeGainNode implements TTSAudioGainNode {
  // [value, time] of each scheduled change, in call order.
  changes: Array<[number, number]> = [];
  gain = {
    value: 1,
    cancelScheduledValues: (time: number) => {
      this.changes = this.changes.filter(([, at]) => at < time);
    },
    setValueAtTime: (value: number, time: number) => this.changes.push([value, time]),
    linearRampToValueAtTime: (value: number, time: number) => this.changes.push([value, time]),
  };
  connect(_destination: unknown): void {}
}

export class FakeAudioContext implements TTSAudioContext {
  // Constructed instances, newest last — client tests stub the global
  // AudioContext with this class and need a handle on the context the shared
  // singleton created internally.
  static instances: FakeAudioContext[] = [];

  currentTime = 0;
  outputLatency = 0;
  state = 'running';
  destination = {};
  onstatechange: (() => void) | null = null;
  sources: FakeSourceNode[] = [];
  gains: FakeGainNode[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  sampleRate: number;
  // Overridable resume behavior for interruption-refusal tests.
  resumeImpl: (() => void) | null = null;
  // Holds resume() pending until it settles, as a real context waking takes time.
  resumeGate: Promise<void> | null = null;
  decodeImpl: (data: ArrayBuffer) => Promise<TTSAudioBuffer> = async (data) =>
    new FakeAudioBuffer(new Float32Array(data.byteLength), this.sampleRate);

  // Tests pass a bare sample rate; code under test, standing in for the real
  // constructor, passes AudioContextOptions.
  constructor(options: number | AudioContextOptions = 24000) {
    this.sampleRate = typeof options === 'number' ? options : (options.sampleRate ?? 24000);
    FakeAudioContext.instances.push(this);
  }

  async resume(): Promise<void> {
    this.resumeCalls++;
    if (this.resumeGate) await this.resumeGate;
    if (this.resumeImpl) {
      this.resumeImpl();
    } else {
      this.state = 'running';
    }
    this.onstatechange?.();
  }
  async suspend(): Promise<void> {
    this.suspendCalls++;
    this.state = 'suspended';
    this.onstatechange?.();
  }
  async close(): Promise<void> {
    this.closeCalls++;
    this.state = 'closed';
    this.onstatechange?.();
  }
  createBufferSource(): FakeSourceNode {
    return new FakeSourceNode(this);
  }
  createGain(): FakeGainNode {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }
  createBuffer(_channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(new Float32Array(length), sampleRate);
  }
  decodeAudioData(data: ArrayBuffer): Promise<TTSAudioBuffer> {
    return this.decodeImpl(data);
  }

  setState(state: string): void {
    this.state = state;
    this.onstatechange?.();
  }

  async advanceTo(t: number): Promise<void> {
    for (;;) {
      const due = this.sources
        .filter((s) => s.startedAt !== null && !s.stopped && !s.endedFired && s.endTime <= t)
        .sort((a, b) => a.endTime - b.endTime)[0];
      if (!due) break;
      this.currentTime = Math.max(this.currentTime, due.endTime);
      due.endedFired = true;
      due.onended?.();
      await Promise.resolve();
      await Promise.resolve();
    }
    this.currentTime = Math.max(this.currentTime, t);
    await Promise.resolve();
    await Promise.resolve();
  }
}

export const makeBuffer = (seconds: number, sampleRate = 24000): FakeAudioBuffer =>
  new FakeAudioBuffer(new Float32Array(Math.round(seconds * sampleRate)), sampleRate);

// Stands in for the global AudioContext that startAudioKeepAlive() builds its
// tone on. `sounding` is true while a started oscillator has not been stopped.
export class FakeToneContext {
  static oscillators: Array<{ started: boolean; stopped: boolean }> = [];
  static get sounding(): boolean {
    return FakeToneContext.oscillators.some((o) => o.started && !o.stopped);
  }

  state = 'running';
  destination = {};
  async resume(): Promise<void> {}
  async close(): Promise<void> {
    this.state = 'closed';
  }
  createOscillator() {
    const osc = {
      frequency: { value: 0 },
      started: false,
      stopped: false,
      connect() {},
      disconnect() {},
      start: () => {
        osc.started = true;
      },
      stop: () => {
        osc.stopped = true;
      },
    };
    FakeToneContext.oscillators.push(osc);
    return osc;
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
}
