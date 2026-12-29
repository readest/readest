import type { Renderer } from '@/types/view';
import type { SpreadTurnKind } from '@/utils/pageSpread';
import { CapturedPageTurn, type CapturedTurnHost, type CapturedTurnStyle } from './capturedTurn';

export interface NativePaperCommand {
  op:
    | 'capture'
    | 'abortCapture'
    | 'cover'
    | 'idle'
    | 'start'
    | 'move'
    | 'animate'
    | 'complete'
    | 'cancel'
    | 'finish'
    | 'invalidate'
    | 'dispose';
  owner: number;
  generation: number;
  key?: string;
  requestId?: number;
  turnId?: number;
  released?: boolean;
  destination?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  forward?: boolean;
  rtl?: boolean;
  progress?: number;
  grabY?: number;
  /** Where on the page the finger went down, 0 at its top. */
  row?: number;
  commit?: boolean;
  velocity?: number;
  columns?: number;
  flip?: boolean;
  slide?: boolean;
  /** The two-sided curl is on, which shows three pages at once. */
  twoSided?: boolean;
  /** This turn is a two-sided one, which uncovers the page `facing` its destination. */
  spread?: SpreadTurnKind;
  facing?: string;
  /** How far the finger had gone when it took the page, in page widths. */
  origin?: number;
  keepCover?: boolean;
  allowActive?: boolean;
}
export interface NativePaperResult {
  ready?: boolean;
  touchTracked?: boolean;
  cancelled?: boolean;
  coverHeld?: boolean;
  canPipelineCapture?: boolean;
  keys?: string[];
}
type Rect = { x: number; y: number; width: number; height: number };
type Session = { id: number; released: boolean; progress: number; grabY: number; row: number };
type Scene = {
  session: Session;
  style: CapturedTurnStyle;
  forward: boolean;
  navigated: boolean;
  started: boolean;
  touchTracked: boolean;
  /** Started while the previous turn or its warm-up still ran. */
  burst: boolean;
  /** Native can take a capture while this scene settles. */
  canPipelineCapture: boolean;
};
// The native scene outlives a page reload. Start each page load at its own
// owner, or a reloaded reader inherits the old page's generation and every
// capture is refused. Kept within a 32-bit Int for the Kotlin side.
let nextOwner = Math.floor(Math.random() * 0x40000000);
let nativeOwner: NativePageTurn | null = null;

/** Android and iOS own pixels, texture residency, finger tracking and frame delivery.
 * The web side only prepares page positions and commits reading progress. */
export class NativePageTurn extends CapturedPageTurn {
  #owner = ++nextOwner;
  #generation = 0;
  #keys = new Set<string>();
  #dead = false;
  #session: Session | null = null;
  #scene: Scene | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #warming: Promise<boolean> | null = null;
  #warmingKey: string | null = null;
  /** 0 while the page on screen is captured, which leaves the viewport alone. */
  #warmingDelta: number | null = null;
  #warmingStopAfterKey: string | null = null;
  /** The facing page to warm for a turn on or back, named before a preview moves the view. */
  #warmingFacing: { on: string | null; back: string | null } = { on: null, back: null };
  #warmingHandoffToTurnId: number | null = null;
  #abort: AbortController | null = null;
  #lookaheadAbort: AbortController | null = null;
  #moveRaf = 0;
  #request = 0;
  #turn = 0;
  #frozenHost: HTMLElement | null = null;
  #cancellations = new Set<Promise<unknown>>();
  #invalidations: Promise<unknown> = Promise.resolve();
  #invalidationHeld = false;
  #restoring = false;
  #touchRetained = false;
  #coverHeld = false;
  #lastForward = true;
  #twoSided = false;

  constructor(
    private host: CapturedTurnHost,
    private native: {
      renderer: Renderer;
      enabled: () => boolean;
      call: (command: NativePaperCommand) => Promise<NativePaperResult>;
    },
  ) {
    super(host);
  }

  /** Require a layered style, an enabled native layout, and page identities. Without
   * previews (fixed layout), each new page is captured after navigating under the cover. */
  #eligible(style: CapturedTurnStyle) {
    return style !== 'push' && this.native.enabled() && !!this.native.renderer.getPageTurnKey;
  }
  /** Report whether this turn uses the native queue rather than captured-page fallback. */
  canQueueNativeTurn(style: CapturedTurnStyle | null) {
    return style !== null && this.#eligible(style);
  }
  /** Tag each bridge command with the reader owner and current pixel generation. */
  #call(args: Omit<NativePaperCommand, 'owner' | 'generation'>) {
    return this.native.call({ ...args, owner: this.#owner, generation: this.#generation });
  }
  /** Read the current content bounds, rejecting empty capture regions. */
  #rect(): Rect | null {
    const rect = this.host.getContentRect();
    return rect && rect.width > 0 && rect.height > 0
      ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      : null;
  }
  /** Resolve a page identity within the current paginator layout. A fixed-layout
   * page keeps its name at every zoom, but not its pixels. */
  #key(delta = 0) {
    const { renderer } = this.native;
    const key = renderer.getPageTurnKey?.(delta) ?? null;
    return key && renderer.scaleFactor !== undefined ? `${key}@${renderer.scaleFactor}` : key;
  }
  /** The two-sided turn this one is, or null for the one-sided styles. */
  #spread(style: CapturedTurnStyle, forward: boolean) {
    return style === 'curl' ? (this.host.getSpreadTurn?.(forward) ?? null) : null;
  }
  /** Reject capture after disposal or while the host blocks interaction. */
  #allowed() {
    return !this.#dead && this.host.isCaptureAllowed?.() !== false;
  }
  /** Commit the reading position; the attribute makes the host wait for the whole navigation. */
  async #navigate(forward: boolean) {
    this.native.renderer.setAttribute('data-native-paper-commit', '');
    try {
      await this.host.navigate(forward);
    } finally {
      this.native.renderer.removeAttribute('data-native-paper-commit');
    }
  }
  /** Invalidate the previous reader's native page identities before taking ownership, and this
   * reader's own once it turns pages on the other surface, which starts without them. */
  #claim() {
    if (nativeOwner && nativeOwner !== this) nativeOwner.invalidateNativePages();
    nativeOwner = this;
    const twoSided = this.host.isTwoSided?.() ?? false;
    if (this.#twoSided === twoSided) return;
    this.#twoSided = twoSided;
    this.invalidateNativePages();
  }
  /** Hide the turning cell's WebView once the native sheet covers it at `start`. */
  #freezeWebView() {
    if (this.#frozenHost) return;
    const host = this.host.getHostElement?.();
    if (!host) return;
    this.#frozenHost = host;
    host.dataset['nativeTurnFrozen'] = 'true';
  }
  /** Restore the turning cell's WebView before navigation commits and cover removal. */
  #thawWebView() {
    const host = this.#frozenHost;
    if (!host) return;
    this.#frozenHost = null;
    delete host.dataset['nativeTurnFrozen'];
  }
  /** Abort idle previews so input can restore and use the live paginator.
   * Already-uploaded resident keys are kept in sync with native `result.keys`. */
  #stopWarm() {
    if (this.#abort && !this.#abort.signal.aborted) {
      this.#abort.abort();
    }
  }

  /** Capture one keyed native texture, restoring temporary host chrome after completion. */
  async #capture(key: string, rect: Rect, signal?: AbortSignal, allowActive = false) {
    await this.#invalidations;
    if (this.#keys.has(key)) return true;
    if (!this.#allowed() || signal?.aborted) return false;
    const generation = this.#generation;
    const requestId = ++this.#request;
    const cancel = () => {
      const ack = this.#call({ op: 'abortCapture', requestId }).catch(() => {});
      this.#cancellations.add(ack);
      void ack.finally(() => this.#cancellations.delete(ack));
    };
    signal?.addEventListener('abort', cancel, { once: true });
    let restore: void | (() => void | Promise<void>) = undefined;
    try {
      restore = await this.host.preparePixelCapture?.();
      if (signal?.aborted || generation !== this.#generation || !this.#allowed()) return false;
      // Android picks its paper surface for this column count before the upload.
      const columns = this.host.getColumnCount?.() ?? 1;
      const result = await this.#call({
        op: 'capture',
        key,
        requestId,
        columns,
        ...(this.#twoSided ? { twoSided: true } : {}),
        ...rect,
        ...(allowActive ? { allowActive: true } : {}),
      });
      signal?.removeEventListener('abort', cancel);
      // Even if this capture was aborted mid-flight, an upload that already completed on
      // native may have evicted an older texture, so drop what native no longer holds.
      // Native's list never adds a page back: one retaken as stale (`refreshCurrentPage`)
      // stays out, and the aborted upload is dropped by its own `abortCapture`.
      if (generation === this.#generation && result.keys && !this.#invalidationHeld) {
        const resident = new Set(result.keys);
        for (const page of this.#keys) if (!resident.has(page)) this.#keys.delete(page);
      }
      if (
        generation !== this.#generation ||
        signal?.aborted ||
        !this.#allowed() ||
        result.ready === false
      )
        return false;
      this.#keys.add(key);
      const bank = this.#twoSided ? 4 : 3;
      while (this.#keys.size > bank) this.#keys.delete(this.#keys.values().next().value!);
      return true;
    } finally {
      signal?.removeEventListener('abort', cancel);
      await restore?.();
    }
  }

  override get active() {
    return !!this.#scene || super.active;
  }

  /** Warm the current and adjacent native sheets under a cover without committing navigation. */
  override prepareCapture(style: CapturedTurnStyle = 'curl'): Promise<boolean> {
    if (!this.#eligible(style)) return super.prepareCapture(style);
    this.#claim();
    if (this.#dead || this.#scene || this.#session) return Promise.resolve(false);
    // An aborted warm-up, as after an invalidation, takes no more pages: warm
    // again once it has lowered its cover, unless the reader has closed, a
    // turn has started, or Read Aloud or Auto Scroll has started meanwhile.
    if (this.#warming) {
      if (!this.#abort?.signal.aborted) return this.#warming;
      const turn = this.#turn;
      return this.#warming.then(
        () =>
          !this.#dead &&
          this.#turn === turn &&
          this.host.isPreviewAllowed?.() !== false &&
          this.prepareCapture(style),
      );
    }
    const rect = this.#rect();
    const key = this.#key();
    if (!rect || !key || !this.#allowed()) return Promise.resolve(false);
    const currentOnly = this.#touchRetained;
    const primary = this.#lastForward ? 1 : -1;
    const facing = {
      on: this.#spread(style, true)?.facing ?? null,
      back: this.#spread(style, false)?.facing ?? null,
    };
    // A page facing a neighbour is two pages away.
    const deltas =
      !currentOnly && this.native.renderer.previewPage
        ? [primary, -primary].flatMap((delta) =>
            (delta > 0 ? facing.on : facing.back) ? [delta, 2 * delta] : [delta],
          )
        : [];
    const missingAdjacent = deltas.some((delta) => {
      const adjacent = this.#key(delta);
      return !!adjacent && !this.#keys.has(adjacent);
    });
    if (this.#keys.has(key) && !missingAdjacent) return Promise.resolve(true);
    const abort = new AbortController();
    this.#abort = abort;
    this.#warmingFacing = facing;
    const run = (async () => {
      this.#warmingDelta = 0;
      if (!(await this.#capture(key, rect, abort.signal))) return false;
      this.#warmingDelta = null;
      // A turn that started meanwhile goes on from this page itself.
      if (abort.signal.aborted || this.#touchRetained || this.#warmingHandoffToTurnId !== null)
        return !abort.signal.aborted;
      const toWarm = deltas.filter((delta) => {
        const adjacent = this.#key(delta);
        return !!adjacent && !this.#keys.has(adjacent);
      });
      if (toWarm.length === 0) return true;
      const coverResult = await this.#call({ op: 'cover', key, ...rect });
      if (coverResult.ready === false) return false;
      let covered = true;
      try {
        for (const delta of toWarm) {
          if (abort.signal.aborted || this.#touchRetained || !this.#allowed()) break;
          const adjacent = this.#key(delta);
          if (!adjacent || this.#keys.has(adjacent)) continue;
          this.#warmingKey = adjacent;
          this.#warmingDelta = delta;
          try {
            await this.native.renderer.previewPage!(
              delta > 0,
              () => this.#capture(adjacent, rect, abort.signal),
              abort.signal,
              Math.abs(delta),
            );
          } finally {
            this.#warmingKey = null;
            this.#warmingDelta = null;
          }
          if (this.#warmingStopAfterKey !== null && this.#warmingStopAfterKey === adjacent) break;
        }
      } catch (error) {
        covered = false;
        throw error;
      } finally {
        await Promise.allSettled([...this.#cancellations]);
        const handoffCover =
          covered &&
          this.#warmingHandoffToTurnId !== null &&
          this.#warmingHandoffToTurnId === this.#turn &&
          !this.#invalidationHeld &&
          !this.#dead &&
          this.#allowed() &&
          this.#keys.has(key);
        if (handoffCover) {
          this.#coverHeld = true;
        } else {
          await this.#call({ op: 'idle' });
        }
      }
      return !abort.signal.aborted;
    })()
      .catch(() => {
        this.#keys.clear();
        return false;
      })
      .finally(() => {
        if (this.#warming === run) {
          this.#warming = null;
          this.#warmingKey = null;
          this.#warmingDelta = null;
          this.#warmingStopAfterKey = null;
          this.#warmingHandoffToTurnId = null;
        }
        if (this.#abort === abort) this.#abort = null;
        this.#releaseInvalidation();
      });
    this.#warming = run;
    return run;
  }

  /** Return a previewed page to the live paginator on contact. A capture of the
   * current page leaves the viewport alone, so it keeps running. */
  override retainPreparedCapture() {
    this.#touchRetained = true;
    if (this.#warmingKey) this.#stopWarm();
    super.retainPreparedCapture();
  }
  /** Release touch retention so subsequent idle warm-ups can preview neighbours again. */
  override releasePreparedCapture() {
    this.#touchRetained = false;
    super.releasePreparedCapture();
  }
  /** Cancel incomplete preparation while retaining reusable settled captures. */
  override invalidatePendingPreparedCapture() {
    this.#stopWarm();
    super.invalidatePendingPreparedCapture();
  }
  /** Invalidate preparation and cancel an active scene when interaction becomes blocked. */
  override invalidatePreparedCapture() {
    this.#stopWarm();
    if (this.#scene && !this.#allowed()) {
      // Native `cancel` hides its sheet, so the reader must show again.
      this.#thawWebView();
      void this.#call({ op: 'cancel', turnId: this.#scene.session.id }).catch(() => {});
    }
    super.invalidatePreparedCapture();
  }
  /** Retake the page on screen at the next warm-up. Its pixels changed after its
   * sheet was taken, as when a PDF page draws its sharp layer only once shown. */
  refreshCurrentPage() {
    this.#stopWarm();
    const key = this.#key();
    if (key) this.#keys.delete(key);
  }
  /** Advance the pixel generation and serialize invalidation of resident native textures.
   * Native invalidation lifts the cover and deletes its sheet, so it waits while a warm-up or
   * turn may hold them: the live page under the cover can be parked on a neighbouring page. */
  invalidateNativePages() {
    this.#abort?.abort();
    this.#lookaheadAbort?.abort();
    this.#generation++;
    this.#keys.clear();
    this.#coverHeld = false;
    this.#invalidationHeld = true;
    this.#releaseInvalidation();
  }
  /** Send the invalidation held back by a warm-up or turn once neither remains. */
  #releaseInvalidation() {
    if (!this.#invalidationHeld || this.#warming || this.#scene || this.#restoring) return;
    this.#invalidationHeld = false;
    this.#keys.clear();
    if (this.#dead) return;
    this.#invalidations = Promise.allSettled([
      this.#invalidations,
      this.#call({ op: 'invalidate' }),
    ]);
  }

  /** Queue a scene, preparing missing sheets and rechecking boundaries before navigation. */
  override beginDrag(
    forward: boolean,
    rtl: boolean,
    style: CapturedTurnStyle = 'curl',
    origin = 0,
  ): Promise<boolean> {
    if (!this.#eligible(style)) return super.beginDrag(forward, rtl, style);
    this.#claim();
    // A turn that starts while the previous turn or its warm-up still runs is
    // part of a burst, which the warm-up after each turn cannot keep up with.
    const burst = !!this.#scene || !!this.#warming;
    this.#lastForward = forward;
    // The turn takes over the touch, so warm-ups after it preview neighbours again.
    this.#touchRetained = false;
    if (this.#scene && !this.#session)
      void this.#call({ op: 'complete', turnId: this.#scene.session.id }).catch(() => {});
    if (this.#session) void this.endDrag(false).catch(() => {});
    const session: Session = {
      id: ++this.#turn,
      released: false,
      progress: 0,
      grabY: 0.5,
      row: 0.5,
    };
    this.#session = session;
    if (this.#warming) {
      const wantedDelta = forward ? 1 : -1;
      this.#warmingHandoffToTurnId = session.id;
      if (this.#warmingKey && Math.sign(this.#warmingDelta ?? 0) === wantedDelta) {
        const facing = forward ? this.#warmingFacing.on : this.#warmingFacing.back;
        this.#warmingStopAfterKey = facing && !this.#keys.has(facing) ? facing : this.#warmingKey;
      } else if (this.#warmingDelta !== 0) {
        this.#stopWarm();
      }
    }
    const run = this.#queue.then(async () => {
      await this.#warming;
      if (!this.#allowed()) return false;
      if (forward ? this.native.renderer.atEnd : this.native.renderer.atStart) return false;
      const rect = this.#rect();
      const key = this.#key();
      if (!rect || !key) return false;
      const scene: Scene = {
        session,
        style,
        forward,
        navigated: false,
        started: false,
        touchTracked: false,
        burst,
        canPipelineCapture: false,
      };
      this.#scene = scene;
      try {
        await this.host.onBeforeCapture?.(style);
        let destination = this.#key(forward ? 1 : -1);
        const spread = this.#spread(style, forward);
        const facing = spread?.facing ?? null;
        const resident =
          !!destination &&
          this.#keys.has(key) &&
          this.#keys.has(destination) &&
          (!facing || this.#keys.has(facing));
        if (!(await this.#capture(key, rect))) return false;
        if (!resident) {
          if (!this.#coverHeld) {
            const covered = await this.#call({ op: 'cover', key, turnId: session.id, ...rect });
            if (covered.ready === false) throw new Error('Native paper ownership changed');
          }
          await this.host.onCovered?.(style, true);
        }
        if (!this.#allowed()) return false;
        if (destination && !this.#keys.has(destination) && this.native.renderer.previewPage) {
          const target = destination;
          await this.native.renderer.previewPage(forward, () => this.#capture(target, rect));
        }
        if (!destination || !this.#keys.has(destination)) {
          // A not-yet-loaded section is prepared under the native current sheet.
          await this.#navigate(forward);
          scene.navigated = true;
          // A section in the other writing mode names no pages (#7829): its
          // sheet is keyed for this turn only.
          destination = this.#key() ?? `turn:${session.id}`;
          if (destination === key) {
            // A boundary clamp is not a page turn. In particular, do not
            // roll a cancelled no-op forwards or cache a fictitious sheet.
            scene.navigated = false;
            return false;
          }
          await this.#capture(destination, rect);
        }
        if (facing && !this.#keys.has(facing)) {
          await this.native.renderer.previewPage?.(
            forward,
            () => this.#capture(facing, rect),
            undefined,
            scene.navigated ? 1 : 2,
          );
        }
        if (!destination || !this.#keys.has(destination) || !this.#allowed()) return false;
        const startProgress = session.progress;
        const startGrabY = session.grabY;
        const result = await this.#call({
          op: 'start',
          turnId: session.id,
          released: session.released,
          key,
          destination,
          forward,
          rtl,
          progress: startProgress,
          grabY: startGrabY,
          // Native has not seen where the touch that created it went down.
          row: session.row,
          // A spread turns its outer column as a leaf hinged at the spine.
          columns: this.host.getColumnCount?.() ?? 1,
          // The native scene may still curl, e.g. a spread.
          flip: this.host.isPageFlip?.() ?? false,
          slide: style === 'slide',
          origin,
          // Without the page it uncovers, a leaf would show blank paper: curl one-sided.
          ...(spread && (!facing || this.#keys.has(facing))
            ? { spread: spread.kind, ...(facing ? { facing } : {}) }
            : {}),
        });
        if (result.ready === false) throw new Error('Native paper scene was not started');
        if (this.#dead || this.#scene !== scene || !this.#allowed()) return false;
        this.#coverHeld = false;
        this.#freezeWebView();
        scene.started = true;
        scene.touchTracked = result.touchTracked === true;
        scene.canPipelineCapture = result.canPipelineCapture === true;
        if (
          !scene.touchTracked &&
          !session.released &&
          (session.progress !== startProgress || session.grabY !== startGrabY)
        ) {
          this.moveDrag(session.progress, session.grabY, session.row);
        }
        if (resident) await this.host.onCovered?.(style, true);
        return true;
      } catch (error) {
        await this.#restore(scene);
        throw error;
      } finally {
        if (this.#scene === scene && !this.#allowed()) await this.#restore(scene);
      }
    });
    const ready = run.then(
      async (started) => {
        if (!started && this.#scene?.session === session) await this.#restore(this.#scene);
        if (!started && this.#session === session) this.#session = null;
        if (!started && this.#coverHeld && this.#turn === session.id && !this.#session) {
          this.#coverHeld = false;
          await this.#call({ op: 'idle' }).catch(() => {});
        }
        return started;
      },
      (error) => {
        if (this.#session === session) this.#session = null;
        throw error;
      },
    );
    this.#queue = ready.catch(() => {});
    return ready;
  }

  /** Coalesce JavaScript drag poses only when native touch tracking is unavailable. */
  override moveDrag(progress: number, grabY: number, row = 0.5) {
    const session = this.#session;
    if (!session) {
      super.moveDrag(progress, grabY, row);
      return;
    }
    session.progress = Math.max(0, Math.min(1, progress));
    session.grabY = grabY;
    session.row = row;
    const scene = this.#scene;
    if (
      !scene ||
      scene.session !== session ||
      !scene.started ||
      scene.touchTracked ||
      this.#moveRaf
    )
      return;
    this.#moveRaf = requestAnimationFrame(() => {
      this.#moveRaf = 0;
      if (this.#scene === scene)
        void this.#call({
          op: 'move',
          turnId: session.id,
          progress: session.progress,
          grabY: session.grabY,
          row: session.row,
        }).catch(() => {});
    });
  }

  /** Serialize settlement, commit or roll back navigation, then await native handoff. */
  override endDrag(commit: boolean, velocity = 0): Promise<void> {
    const session = this.#session;
    if (!session) return super.endDrag(commit, velocity);
    session.released = true;
    this.#session = null;
    const run = this.#queue.then(async () => {
      const scene = this.#scene;
      if (!scene || scene.session !== session || this.#dead) return;
      cancelAnimationFrame(this.#moveRaf);
      this.#moveRaf = 0;
      try {
        const settling = this.#call({
          op: 'animate',
          turnId: session.id,
          commit,
          velocity,
          progress: session.progress,
          grabY: session.grabY,
        });
        // Input can already be queued while this scene is still preparing.
        // Shorten that scene's tail too, preserving a visible native animation.
        if (this.#turn > session.id)
          void this.#call({ op: 'complete', turnId: session.id }).catch(() => {});
        // Only a burst outpaces the warm-up after each turn: a turn that
        // started while another one ran, or one with the next already queued.
        const lookahead =
          commit &&
          scene.canPipelineCapture &&
          (scene.burst || this.#turn > session.id) &&
          !scene.navigated &&
          !this.#invalidationHeld &&
          this.#allowed() &&
          this.native.renderer.previewPage &&
          this.host.isPreviewAllowed?.() !== false
            ? this.#lookahead(scene)
            : null;
        // A failed navigation is rethrown below, once the settle has ended.
        void lookahead?.catch(() => {});
        let result: NativePaperResult;
        try {
          result = await settling;
        } catch (error) {
          this.#lookaheadAbort?.abort();
          await lookahead?.catch(() => {});
          throw error;
        }
        this.#thawWebView();
        const confirmed = commit && !result.cancelled && this.#allowed();
        if (!confirmed || this.#invalidationHeld) this.#lookaheadAbort?.abort();
        await lookahead;
        if (confirmed && !scene.navigated) await this.#navigate(scene.forward);
        // A disposed reader keeps the page its settle navigated to.
        if (!confirmed && scene.navigated && !this.#dead) await this.#navigate(!scene.forward);
        // The final reading position is settled. A later presentation error
        // must not undo a committed turn or repeat an already completed rollback.
        scene.navigated = false;
        if (confirmed) this.#lastForward = scene.forward;
        if (!confirmed) await this.host.onCancelled?.(scene.style);
        // When another turn is already queued behind this one, keep the native
        // cover up instead of dropping it and re-covering for the next page.
        const keepCover =
          confirmed &&
          !this.#invalidationHeld &&
          this.#allowed() &&
          (this.#turn > session.id || this.#session !== null);
        const finishResult = await this.#call({
          op: 'finish',
          turnId: session.id,
          ...(keepCover ? { keepCover: true } : {}),
        });
        this.#coverHeld = keepCover && !this.#invalidationHeld && finishResult.coverHeld === true;
      } catch (error) {
        await this.#restore(scene);
        throw error;
      } finally {
        if (this.#scene === scene) this.#scene = null;
        this.#releaseInvalidation();
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  /** Commit a burst turn's navigation under its settling sheet and capture the
   * page after next, so the next turn starts from resident sheets. A failed
   * capture leaves that page to the next turn; a failed navigation rejects. */
  async #lookahead(scene: Scene) {
    const abort = new AbortController();
    this.#lookaheadAbort = abort;
    const { signal } = abort;
    try {
      // `start` hid the cell's WebView, which would leave nothing to capture.
      this.#thawWebView();
      await this.#navigate(scene.forward);
      scene.navigated = true;
      const rect = this.#rect();
      const next = this.#key(scene.forward ? 1 : -1);
      if (signal.aborted || !rect || !next || this.#keys.has(next) || !this.#allowed()) return;
      await this.native.renderer.previewPage!(
        scene.forward,
        () => this.#capture(next, rect, signal, true),
        signal,
      ).catch(() => {});
    } finally {
      if (this.#lookaheadAbort === abort) this.#lookaheadAbort = null;
    }
  }

  /** Roll back a failed cold turn and release its cover without reusing stale texture keys. */
  async #restore(scene: Scene) {
    if (this.#scene !== scene) return;
    this.#scene = null;
    // A held cover still carries the turn id that raised it, so native drops
    // this scene's `finish`; it is lowered with `idle` instead.
    const coverHeld = this.#coverHeld;
    this.#coverHeld = false;
    this.#thawWebView();
    this.#restoring = true;
    // A native failure can destroy the EGL context and its whole texture bank.
    this.#keys.clear();
    try {
      if (scene.navigated && !this.#dead) await this.#navigate(!scene.forward);
      await this.host.onCancelled?.(scene.style);
    } finally {
      await this.#call({ op: 'finish', turnId: scene.session.id }).catch(() => {});
      if (coverHeld) await this.#call({ op: 'idle' }).catch(() => {});
      this.#restoring = false;
      this.#releaseInvalidation();
    }
  }

  /** Enqueue a complete tap begin/end pair before subsequent input can overtake it. */
  override async turn(forward: boolean, rtl: boolean, style: CapturedTurnStyle = 'curl') {
    if (!this.#eligible(style)) return super.turn(forward, rtl, style);
    if (this.#dead) return false;
    // Enqueue the whole tap before yielding. A later tap/swipe must follow
    // this begin/end pair rather than cancel its still-preparing session.
    const beginning = this.beginDrag(forward, rtl, style);
    const [started] = await Promise.all([beginning, this.endDrag(true)]);
    return started;
  }

  /** Abort captures and release this reader's native scene and fallback resources. */
  override dispose() {
    if (this.#dead) return;
    this.#dead = true;
    if (nativeOwner === this) nativeOwner = null;
    this.#abort?.abort();
    this.#lookaheadAbort?.abort();
    cancelAnimationFrame(this.#moveRaf);
    this.#thawWebView();
    this.#keys.clear();
    this.#scene = null;
    this.#session = null;
    void this.#call({ op: 'dispose' }).catch(() => {});
    super.dispose();
  }
}
