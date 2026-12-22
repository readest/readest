import type { FoliateView } from '@/types/view';

export const splitKey = (hash: string) => 'comic-halves:' + hash;

// Both halves belong to one section. Changing sides keeps the original CFI,
// selection, overlays and decoded image.
export function bindComicFocus(view: FoliateView, hash: string) {
  const renderer = view.renderer;
  const key = splitKey(hash);
  let previous = -1;
  let second = false;
  let frame: HTMLElement | undefined;
  let pending = 0;
  const clear = () => {
    if (!frame) return;
    frame.style.removeProperty('scale');
    frame.style.removeProperty('translate');
    frame.style.removeProperty('clip-path');
    frame = undefined;
  };
  const fitFrame = () => {
    clear();
    const index = renderer.primaryIndex;
    if (renderer.scrolled || index < 0 || !localStorage.getItem(key)) return;
    const current = renderer.getContents().find((c) => c.index === index);
    const box = current?.doc?.defaultView?.frameElement?.parentElement;
    if (!box || box.clientWidth <= box.clientHeight || !renderer.clientHeight) {
      previous = index;
      return;
    }
    if (index !== previous) {
      second = previous < 0 ? localStorage.getItem(key) === String(index) : index < previous;
      previous = index;
    }
    localStorage.setItem(key, second ? String(index) : 'first');
    const right = (view.book.dir === 'rtl') !== second;
    const rect = box.getBoundingClientRect();
    const area = renderer.getBoundingClientRect();
    const zoom = Math.min((area.width * 2) / rect.width, area.height / rect.height);
    const x = area.left + area.width / 2 - rect.left - rect.width / 2;
    const y = area.top + area.height / 2 - rect.top - rect.height / 2;
    box.style.scale = String(zoom);
    box.style.translate = x + ((right ? -1 : 1) * rect.width * zoom) / 4 + 'px ' + y + 'px';
    box.style.clipPath = right ? 'inset(0 0 0 50%)' : 'inset(0 50% 0 0)';
    frame = box;
  };
  const schedule = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(fitFrame);
  };
  const step = (forward: boolean) => {
    if (!frame || previous !== renderer.primaryIndex || renderer.scrolled || second === forward)
      return false;
    second = forward;
    fitFrame();
    return true;
  };
  const { next, prev, beginPageTurn } = renderer;
  renderer.next = async (...args) => {
    if (!step(true)) await next.apply(renderer, args);
  };
  renderer.prev = async (...args) => {
    if (!step(false)) await prev.apply(renderer, args);
  };
  if (beginPageTurn)
    renderer.beginPageTurn = (forward) =>
      frame ? Promise.resolve(false) : beginPageTurn.call(renderer, forward);
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
  resize?.observe(renderer);
  renderer.addEventListener('relocate', schedule);
  view.addEventListener('comic-focus', schedule);
  return () => {
    cancelAnimationFrame(pending);
    resize?.disconnect();
    clear();
    renderer.next = next;
    renderer.prev = prev;
    if (beginPageTurn) renderer.beginPageTurn = beginPageTurn;
    renderer.removeEventListener('relocate', schedule);
    view.removeEventListener('comic-focus', schedule);
  };
}
