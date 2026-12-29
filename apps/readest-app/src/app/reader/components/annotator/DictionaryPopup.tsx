'use client';

import React from 'react';

import Popup from '@/components/Popup';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { Position } from '@/utils/sel';
import { usePopupBox } from '@/app/reader/hooks/usePopupBox';
import ResizeGrip from '../ResizeGrip';
import {
  useDictionaryResults,
  DictionaryResultsHeader,
  DictionaryResultsBody,
  lookupToPin,
  type UseDictionaryResultsArgs,
  type VocabularyCapture,
} from './DictionaryResultsView';
import type { DictionarySelectionContext } from '@/services/dictionaries/types';

interface DictionaryPopupProps {
  word: string;
  lang?: string;
  selection?: DictionarySelectionContext;
  /** Save this lookup to the vocabulary builder and show the Learning / Mastered chips. */
  capture?: VocabularyCapture;
  /** Ask the AI context dictionary alone (the Context Dictionary tool, #7497). */
  contextOnly?: boolean;
  /** Ask the X-Ray alone (the X-Ray tool). */
  xrayOnly?: boolean;
  position: Position;
  trianglePosition: Position;
  popupWidth: number;
  popupHeight: number;
  onDismiss?: () => void;
  /**
   * Invoked when the user clicks the header gear. The host (Annotator)
   * decides how to navigate — typically by opening the SettingsDialog and
   * deep-linking to the dictionaries sub-page.
   */
  onManage?: () => void;
  /** Move the lookup on screen into the Notebook's Dictionary tab (#7730). */
  onPin?: (lookup: UseDictionaryResultsArgs) => void;
}

const DictionaryPopup: React.FC<DictionaryPopupProps> = ({
  word,
  lang,
  selection,
  capture,
  contextOnly,
  xrayOnly,
  position,
  trianglePosition,
  popupWidth,
  popupHeight,
  onDismiss,
  onManage,
  onPin,
}) => {
  const state = useDictionaryResults({ word, lang, selection, capture, contextOnly, xrayOnly });
  const handlePin = () =>
    onPin?.(lookupToPin({ word, lang, selection, capture, contextOnly, xrayOnly }, state));
  const padding = useResponsiveSize(10);
  const { box, gripProps, moveProps } = usePopupBox({
    top: padding,
    right: padding,
    bottom: padding,
    left: padding,
  });
  return (
    <Popup
      width={popupWidth}
      height={popupHeight}
      position={position}
      trianglePosition={box ? undefined : trianglePosition}
      additionalStyle={box ? { left: box.x, top: box.y, width: box.w, height: box.h } : undefined}
      className='select-text'
      // Escape and Android Back close the search field first.
      onDismiss={state.isSearching ? state.goBack : onDismiss}
    >
      {/* `overflow-hidden rounded-lg` clips the body's section backgrounds /
          borders to the Popup's rounded shape. */}
      <div className='flex h-full flex-col overflow-hidden rounded-lg pt-4'>
        <DictionaryResultsHeader
          headerClassName='-mt-2'
          dragHandleProps={moveProps}
          currentWord={state.currentWord}
          canGoBack={state.canGoBack}
          goBack={state.goBack}
          isSearching={state.isSearching}
          onStartSearch={state.startSearch}
          onSearch={state.search}
          onManage={onManage}
          onPin={onPin && handlePin}
          onSpeak={state.speakWord}
          speaking={state.isSpeaking}
          vocabularyLang={state.vocabularyLang}
          manualVocabularyOccurrence={state.manualVocabularyOccurrence}
        />
        {/* pb-5 ends the body's scrollbar above the resize grip and its hit
            area, which would otherwise cover its down arrow. */}
        <div className='min-h-0 flex-1 pb-5'>
          <DictionaryResultsBody {...state} />
        </div>
      </div>
      <ResizeGrip {...gripProps} data-dictionary-popup-resize />
    </Popup>
  );
};

export default DictionaryPopup;
