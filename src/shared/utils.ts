import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

/** Formats a frame count as `m:ss` or `h:mm:ss` at the given fps. */
export const formatFramesAsTimecode = (frame: number, fps: number): string => {
  const totalSeconds = Math.floor(frame / fps);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
};

/** Kdenlive-style ruler timecode: always HH:MM:SS:FF. */
export const formatFramesAsFullTimecode = (frame: number, fps: number): string => {
  const totalSeconds = Math.floor(frame / fps);
  const ff = String(Math.floor(frame % fps)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  const mm = String(Math.floor(totalSeconds / 60) % 60).padStart(2, '0');
  const hh = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
  return `${hh}:${mm}:${ss}:${ff}`;
};

/** Duration in frames for `ms` milliseconds at `fps`. */
export const msToFrames = (ms: number, fps: number): number => Math.round((ms / 1000) * fps);
