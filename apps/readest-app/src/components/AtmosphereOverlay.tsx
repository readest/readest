'use client';

import { useEffect, useRef } from 'react';
import { useAtmosphereStore } from '@/store/atmosphereStore';
import { useThemeStore } from '@/store/themeStore';

// iOS gives a finger drag over a video to the video, even with `pointer-events: none`,
// so the page under it can't scroll. An iPad can call itself a Mac. Safari before 15.4
// has no frame callbacks to draw the video with, and keeps the video.
const needsCanvas = () =>
  /iphone|ipad|macintosh/i.test(navigator.userAgent) &&
  navigator.maxTouchPoints > 1 &&
  'requestVideoFrameCallback' in HTMLVideoElement.prototype;

const AtmosphereOverlay = () => {
  const active = useAtmosphereStore((s) => s.active);
  const isDarkMode = useThemeStore((s) => s.isDarkMode);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const isInitialMount = useRef(true);

  const audioSrc = isDarkMode ? '/assets/forest-crickets.mp3' : '/assets/forest-birds.mp3';
  const usesCanvas = active && needsCanvas();

  useEffect(() => {
    const video = videoRef.current;
    const audio = audioRef.current;

    if (active) {
      document.body.classList.add('atmosphere');
      video?.play()?.catch(() => {});
      if (!isInitialMount.current) {
        audio?.play()?.catch(() => {});
      }
    } else {
      document.body.classList.remove('atmosphere');
    }
    isInitialMount.current = false;
  }, [active]);

  useEffect(() => {
    const video = videoRef.current;
    const context = canvasRef.current?.getContext('2d');
    if (!video || !context) return;
    let handle: number;
    const drawNextFrame = () => {
      handle = video.requestVideoFrameCallback(() => {
        context.drawImage(video, 0, 0);
        drawNextFrame();
      });
    };
    drawNextFrame();
    return () => video.cancelVideoFrameCallback(handle);
  }, [usesCanvas]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !active) return;
    audio.src = audioSrc;
    audio.play()?.catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioSrc]);

  return (
    <>
      {active && (
        <video
          ref={videoRef}
          id={usesCanvas ? undefined : 'atmosphere-overlay'}
          hidden={usesCanvas}
          src='/assets/komorebi.mp4'
          loop
          muted
          playsInline
          preload='none'
        />
      )}
      {usesCanvas && <canvas ref={canvasRef} id='atmosphere-overlay' width={1280} height={720} />}
      {active && (
        // biome-ignore lint/a11y/useMediaCaption: ambient background audio, no spoken content
        <audio ref={audioRef} id='forest-audio' src={audioSrc} loop preload='none' />
      )}
    </>
  );
};

export default AtmosphereOverlay;
