import { TbLayoutBoard } from 'react-icons/tb';
import { useTranslation } from '@/hooks/useTranslation';
import { useReaderStore } from '@/store/readerStore';
import type { Insets } from '@/types/misc';
import { usePanelShown } from '../hooks/usePanelShown';
import { closePanel } from '../utils/comicPanels';
import { getFloatingRowOffset } from '../utils/ttsMiniPlayerPosition';

/** Goes back to the whole page from a panel of a comic. In the row JumpReturn shows in. */
export default function WholePageButton({
  bookKey,
  gridInsets,
}: {
  bookKey: string;
  gridInsets: Insets;
}) {
  const _ = useTranslation();
  const view = useReaderStore((s) => s.getView(bookKey));
  const viewState = useReaderStore((s) => s.viewStates[bookKey]);
  const isToolbarShown = useReaderStore((s) => s.hoveredBookKey === bookKey);
  // An open phone toolbar panel rises over this spot.
  const panelOpen = useReaderStore((s) => s.hoveredBookKey === bookKey && !!s.bottomBarTab);
  const isPanelShown = usePanelShown(view?.renderer);

  if (!view || !isPanelShown || viewState?.drawingEnabled || panelOpen) return null;

  return (
    <div
      className='clear-navigation-buttons pointer-events-none absolute z-20 in-data-under-toolbar:z-0 flex justify-end px-4 transition-[bottom] duration-300'
      style={{
        left: gridInsets.left,
        right: gridInsets.right,
        bottom:
          gridInsets.bottom / 4 +
          getFloatingRowOffset(viewState?.viewSettings, {
            ttsEnabled: viewState?.ttsEnabled,
            barVisible: isToolbarShown,
          }),
      }}
    >
      <button
        type='button'
        title={_('Show Whole Page')}
        aria-label={_('Show Whole Page')}
        onClick={() => view.renderer.getContents().some(({ doc }) => closePanel(doc))}
        className='bg-base-200 hover:bg-base-300 eink-bordered pointer-events-auto flex h-12 w-12 cursor-pointer items-center justify-center rounded-full shadow-lg transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-base-content'
      >
        <TbLayoutBoard size={22} />
      </button>
    </div>
  );
}
