import type { InkPoint } from './model';
import type { PageRect } from './coords';
import {
  queryPenCapabilities,
  startRawDrawing,
  stopRawDrawing,
  type StartRawDrawingRequest,
  type PenStrokeBatch,
} from '@/utils/bridge';

/** How the native pen draws, besides where; widths and excludes in CSS px. */
export type BooxPen = Omit<StartRawDrawingRequest, keyof PageRect>;

export type BooxBatchListener = (points: InkPoint[], kind: 'move' | 'end', erase: boolean) => void;

/** Settles once the starts sent so far have run. */
let starting: Promise<unknown> = Promise.resolve();

const sendStart = (request: StartRawDrawingRequest) => {
  const started = startRawDrawing(request);
  starting = Promise.allSettled([starting, started]).then(() => {});
  return started;
};

/**
 * BOOX raw-drawing backend. The SDK paints the stroke on the e-ink panel
 * while the pen moves, then hands the whole stroke over on pen-up; region,
 * points and widths cross the bridge in CSS px.
 */
export class BooxHandwritingBackend {
  private toPage: ((x: number, y: number) => InkPoint) | null = null;
  private listener: BooxBatchListener | null = null;
  private unlisten: (() => void) | null = null;
  /** What to draw with; null when stopped. */
  private request: StartRawDrawingRequest | null = null;

  onBatch(listener: BooxBatchListener) {
    this.listener = listener;
  }

  async start(region: PageRect, toPage: (x: number, y: number) => InkPoint, pen: BooxPen) {
    this.toPage = toPage;
    this.request = { ...region, ...pen };
    if (!this.unlisten) {
      const { addPluginListener } = await import('@tauri-apps/api/core');
      const handle = await addPluginListener<PenStrokeBatch>(
        'native-bridge',
        'pen-stroke-batch',
        (batch) => this.handleBatch(batch),
      );
      // Stopped meanwhile.
      if (!this.request) return void handle.unregister();
      this.unlisten = () => void handle.unregister();
    }
    // Not the arguments: the pen may have changed while the listener registered.
    await sendStart(this.request);
  }

  /** Re-issue the session with a new region or pen; a no-op when stopped. */
  async update(region: PageRect, pen: BooxPen) {
    if (!this.request) return;
    this.request = { ...region, ...pen };
    if (this.unlisten) await sendStart(this.request);
  }

  async stop() {
    this.unlisten?.();
    this.unlisten = null;
    this.toPage = null;
    this.request = null;
    // The device can run two commands sent together out of order.
    await starting;
    // Started again meanwhile.
    if (this.request) return;
    await stopRawDrawing();
  }

  private handleBatch(batch: PenStrokeBatch) {
    const toPage = this.toPage;
    if (!toPage) return;
    const points = batch.points.map((p): InkPoint => {
      const [x, y] = toPage(p.x, p.y);
      return p.pressure > 0 ? [x, y, p.pressure] : [x, y];
    });
    const kind = batch.kind === 'DRAW_END' || batch.kind === 'ERASE_END' ? 'end' : 'move';
    const erase = batch.kind === 'ERASE_MOVE' || batch.kind === 'ERASE_END';
    this.listener?.(points, kind, erase);
  }
}

export { queryPenCapabilities };
