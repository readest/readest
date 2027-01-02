import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';
import { useTTSControl } from '@/app/reader/hooks/useTTSControl';
import { useSpeakerSync } from '@/app/reader/hooks/useSpeakerSync';
import { useTTSDownloads } from '@/app/reader/hooks/useTTSDownloads';
import { Insets } from '@/types/misc';
import { eventDispatcher } from '@/utils/event';
import TTSMiniPlayer from './TTSMiniPlayer';
import TTSPlayerSheet from './TTSPlayerSheet';
import { useSpeakerSearch } from './useSpeakerSearch';
import { useMiniPlayerAutoHide } from './useMiniPlayerAutoHide';

interface TTSControlProps {
  bookKey: string;
  gridInsets: Insets;
}

const TTSControl: React.FC<TTSControlProps> = ({ bookKey, gridInsets }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { safeAreaInsets } = useThemeStore();
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const settings = useSettingsStore((s) => s.settings);
  // The value, not the settings object: a save changes that object in place.
  const keepScreenAwake = useSettingsStore(
    ({ settings }) => settings.screenWakeLock || settings.ttsScreenWakeLock,
  );
  useBookViewState(bookKey);

  const [showPlayerSheet, setShowPlayerSheet] = useState(false);
  const [miniPlayerHovered, setMiniPlayerHovered] = useState(false);
  const [shouldMountBackButton, setShouldMountBackButton] = useState(false);
  const [isBackButtonVisible, setIsBackButtonVisible] = useState(false);

  const tts = useTTSControl({
    bookKey,
    onRequestHidePanel: () => setShowPlayerSheet(false),
  });
  useScreenWakeLock(keepScreenAwake && tts.isPlaying, appService?.hasWindow, appService?.isIOSApp);

  const downloads = useTTSDownloads(
    bookKey,
    tts.getController,
    showPlayerSheet,
    tts.ttsClientsInited,
  );
  const activeSectionIndex = tts.ttsSectionIndex;
  // Here, not in the player: it goes on when the player is closed.
  const speakerSearch = useSpeakerSearch(bookKey, tts.isTTSActive, activeSectionIndex, tts);
  const speakersVersion = useSpeakerSync(
    bookKey,
    !!speakerSearch && (speakerSearch.chapter.running || speakerSearch.book.running),
  );

  const viewSettings = getViewSettings(bookKey);
  const isEink = viewSettings?.isEink ?? false;
  const playerStyle = viewSettings?.ttsPlayerStyle ?? 'full';
  const hasTimeline = tts.ttsClientsInited && tts.handleSupportsPlaybackInfo();
  const audioTransport = tts.ttsClientsInited && tts.audioTransport;
  // Recorded narration can trade the paragraph steps for a time skip, in both
  // players, once the reader has set an interval (#8083).
  const savedSkip = settings.ttsNarrationSkipSeconds;
  const skipInterval =
    tts.ttsClientsInited &&
    tts.supportsNarrationTimeSkip &&
    savedSkip &&
    Number.isSafeInteger(savedSkip) &&
    savedSkip >= 1
      ? savedSkip
      : undefined;
  // A paired audiobook knows only the chapter playing, so it has no passage to
  // highlight (#6060). Both players offer Highlight on the same terms (#8498).
  const handleHighlight = tts.getController()?.supportsPassageHighlight
    ? tts.handleHighlight
    : undefined;
  const miniPlayerMounted = tts.showIndicator && !showPlayerSheet;
  const buffering = !tts.ttsClientsInited || tts.buffering;
  const miniPlayerVisible = useMiniPlayerAutoHide(
    bookKey,
    playerStyle,
    miniPlayerMounted,
    buffering,
    miniPlayerHovered,
  );
  // A card unmounted under the pointer (the sheet replaced it) never reports
  // pointerleave: drop the hold, or the card would never auto-hide again.
  useEffect(() => {
    if (!miniPlayerMounted) setMiniPlayerHovered(false);
  }, [miniPlayerMounted]);

  // Paragraph Mode covers the page and follows the voice by itself, with its own
  // pill in this one's place. The page behind it can fall behind.
  const showBackButton = tts.showBackToCurrentTTSLocation && !viewSettings?.paragraphMode?.enabled;

  useEffect(() => {
    if (showBackButton) {
      setShouldMountBackButton(true);
      const fadeInTimeout = setTimeout(() => {
        setIsBackButtonVisible(true);
      }, 10);
      return () => clearTimeout(fadeInTimeout);
    } else {
      setIsBackButtonVisible(false);
      const unmountTimeout = setTimeout(() => {
        setShouldMountBackButton(false);
      }, 300);
      return () => clearTimeout(unmountTimeout);
    }
  }, [showBackButton]);

  // The full player opens whenever the mini player shows, even while the
  // clients initialize: it fills in its voices once they are ready.
  const handleExpand = () => {
    tts.refreshTtsLang();
    setShowPlayerSheet(true);
  };

  const handleStop = () => {
    eventDispatcher.dispatch('tts-stop', { bookKey });
  };

  return (
    <>
      {shouldMountBackButton && (
        <div
          className={clsx(
            'absolute left-1/2 top-0 z-50 -translate-x-1/2',
            'transition-opacity duration-300',
            isBackButtonVisible ? 'opacity-100' : 'opacity-0',
            safeAreaInsets?.top ? '' : 'py-1',
          )}
          style={{
            top: `${safeAreaInsets?.top || 0}px`,
          }}
        >
          <button
            onClick={tts.handleBackToCurrentTTSLocation}
            className={clsx(
              'not-eink:bg-base-300 eink-bordered whitespace-nowrap rounded-full px-4 py-2 font-sans text-sm shadow-lg',
              safeAreaInsets?.top ? 'h-11' : 'h-9',
            )}
          >
            {_('Back to Read Aloud')}
          </button>
        </div>
      )}
      {/* One surface at a time: the sheet replaces the mini player while open.
          Mounts on showIndicator alone so the card appears the moment the
          session starts, before the TTS clients finish initializing. */}
      {miniPlayerMounted && (
        <TTSMiniPlayer
          bookKey={bookKey}
          isPlaying={tts.isPlaying}
          buffering={buffering}
          isEink={isEink}
          visible={miniPlayerVisible}
          hasTimeline={hasTimeline}
          audioTransport={audioTransport}
          stepsByPage={tts.stepsByPage}
          timeoutTimestamp={tts.timeoutTimestamp}
          chapterRemainingSec={tts.chapterRemainingSec}
          gridInsets={gridInsets}
          onTogglePlay={tts.handleTogglePlay}
          onBackward={tts.handleBackward}
          onForward={tts.handleForward}
          skipInterval={skipInterval}
          onSeekRelative={tts.handleSeekRelative}
          onStop={handleStop}
          onExpand={handleExpand}
          onHighlight={handleHighlight}
          onGetPlaybackInfo={tts.handleGetPlaybackInfo}
          onPointerHoverChange={setMiniPlayerHovered}
        />
      )}
      {showPlayerSheet && (
        <TTSPlayerSheet
          bookKey={bookKey}
          isOpen={showPlayerSheet}
          clientsReady={tts.ttsClientsInited}
          ttsLang={tts.ttsLang}
          isPlaying={tts.isPlaying}
          hasTimeline={hasTimeline}
          audioTransport={audioTransport}
          stepsByPage={tts.stepsByPage}
          timeoutOption={tts.timeoutOption}
          timeoutTimestamp={tts.timeoutTimestamp}
          chapterRemainingSec={tts.chapterRemainingSec}
          onClose={() => setShowPlayerSheet(false)}
          onTogglePlay={tts.handleTogglePlay}
          onBackward={tts.handleBackward}
          onForward={tts.handleForward}
          onHighlight={handleHighlight}
          loopState={tts.loopState}
          onToggleLoop={tts.handleToggleLoop}
          onGetLyricLoopRange={tts.handleGetLyricLoopRange}
          onSetRate={tts.handleSetRate}
          onGetVoices={tts.handleGetVoices}
          onSetVoice={tts.handleSetVoice}
          onGetVoiceId={tts.handleGetVoiceId}
          voiceId={tts.voiceId}
          onSelectTimeout={tts.handleSelectTimeout}
          onSeek={tts.handleSeekTo}
          onSeekRelative={tts.handleSeekRelative}
          onSeekPreview={tts.handleSeekPreview}
          onGetPlaybackInfo={tts.handleGetPlaybackInfo}
          supportsLyrics={tts.supportsLyrics}
          supportsNarrationTimeSkip={tts.supportsNarrationTimeSkip}
          skipInterval={skipInterval}
          buffering={tts.buffering}
          onGetLyrics={tts.handleGetLyrics}
          onGetActiveIndex={tts.handleGetLyricActiveIndex}
          onGetLyricPage={tts.handleGetLyricPage}
          onPlayFromLyric={tts.handlePlayFromLyric}
          downloads={downloads}
          activeSectionIndex={activeSectionIndex}
          speakerSearch={speakerSearch}
          speakersVersion={speakersVersion}
        />
      )}
    </>
  );
};

export default TTSControl;
