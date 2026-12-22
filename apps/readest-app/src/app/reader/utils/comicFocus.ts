import { saveViewSettings } from '@/helpers/settings';
import { useReaderStore } from '@/store/readerStore';
import type { EnvConfigType } from '@/services/environment';
import type { TranslationFunc } from '@/hooks/useTranslation';
import { originalPageRect } from './pageMargins';
import type { FoliateView } from '@/types/view';

export const splitKey = (hash: string) => 'comic-halves:' + hash;

// Both halves belong to one section. Changing sides keeps the original CFI,
// selection, overlays and decoded image.
export function bindComicFocus(
  view: FoliateView,
  hash: string,
  bookKey: string,
  env: EnvConfigType,
  _: TranslationFunc,
) {
  const renderer = view.renderer;
  const key = splitKey(hash);
  const live = document.createElement('div');
  live.className = 'sr-only';
  live.setAttribute('role', 'status');
  document.body.append(live);
  const guide = () => useReaderStore.getState().getViewSettings(bookKey)?.comicPanels;
  let previous = -1;
  let guided = false;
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
    const state = guide();
    guided = !!state?.enabled && !!state.pages[index]?.length;
    if (renderer.scrolled || index < 0 || (!guided && !localStorage.getItem(key))) {
      previous = index;
      live.textContent = '';
      return;
    }
    const current = renderer.getContents().find((c) => c.index === index);
    const box = current?.doc?.defaultView?.frameElement?.parentElement;
    const element = current?.doc?.defaultView?.frameElement;
    if (box && element && guided && state && box.clientWidth && renderer.clientHeight) {
      const panels = state.pages[index]!;
      const position =
        state.page === index
          ? Math.min(state.position, panels.length - 1)
          : previous > index
            ? panels.length - 1
            : 0;
      const panel = panels[position]!;
      const image = originalPageRect(element);
      const rect = box.getBoundingClientRect();
      const area = renderer.getBoundingClientRect();
      const zoom = Math.min(
        area.width / (panel.w * image.width),
        area.height / (panel.h * image.height),
      );
      const cx = rect.left + rect.width / 2,
        cy = rect.top + rect.height / 2;
      const x =
        area.left +
        area.width / 2 -
        cx +
        (cx - image.left - (panel.x + panel.w / 2) * image.width) * zoom;
      const y =
        area.top +
        area.height / 2 -
        cy +
        (cy - image.top - (panel.y + panel.h / 2) * image.height) * zoom;
      box.style.scale = String(zoom);
      box.style.translate = x + 'px ' + y + 'px';
      frame = box;
      previous = index;
      if (state.page !== index || position !== state.position)
        saveViewSettings(
          env,
          bookKey,
          'comicPanels',
          { ...state, page: index, position },
          true,
          false,
        );
      const label = [
        view.book.sections[index]?.id.split('/').at(-2) ??
          (typeof view.book.metadata.title === 'string'
            ? view.book.metadata.title
            : view.lastLocation?.tocItem?.label),
        _('Page {{number}}', { number: index + 1 }),
        _('Panel {{n}} of {{count}}', { n: position + 1, count: panels.length }),
      ]
        .filter(Boolean)
        .join(', ');
      if (live.textContent !== label) live.textContent = label;
      return;
    }
    live.textContent = '';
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
    if (!frame || previous !== renderer.primaryIndex || renderer.scrolled) return false;
    if (guided) {
      const state = guide();
      if (!state?.enabled) return false;
      const position = state.position + (forward ? 1 : -1);
      if (!state.pages[previous]?.[position]) return false;
      saveViewSettings(env, bookKey, 'comicPanels', { ...state, position }, true, false);
      fitFrame();
      return true;
    }
    if (second === forward) return false;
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
    live.remove();
    resize?.disconnect();
    clear();
    renderer.next = next;
    renderer.prev = prev;
    if (beginPageTurn) renderer.beginPageTurn = beginPageTurn;
    renderer.removeEventListener('relocate', schedule);
    view.removeEventListener('comic-focus', schedule);
  };
}
