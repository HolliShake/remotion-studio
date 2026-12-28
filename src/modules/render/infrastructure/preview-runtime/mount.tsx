/*
 * Runs inside the sandboxed preview iframe: mounts `@remotion/player` for a
 * scene timeline and syncs play, seek and frame with the studio through
 * postMessage. This file is bundled by esbuild and must not use path aliases.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Player, type PlayerRef } from '@remotion/player';

export interface PreviewConfig {
  sceneId: string;
  projectId: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
}

export const mountPreview = (Timeline: React.FC, config: PreviewConfig): void => {
  // staticFile('assets/…') resolves against the preview origin's project mount.
  (window as unknown as { remotion_staticBase?: string }).remotion_staticBase =
    `/p/${config.projectId}`;

  const playerRef = React.createRef<PlayerRef>();
  let lastPostedFrame = -1;
  let lastPostedPlaying = false;
  // Master volume/mute, driven by the studio's audio mixer through
  // player:cmd messages (set-volume / mute / unmute).
  let masterVolume = 1;
  let masterMuted = false;

  const post = (message: unknown): void => {
    window.parent.postMessage(message, '*');
  };

  const player = (
    <Player
      ref={playerRef}
      component={Timeline}
      durationInFrames={config.durationInFrames}
      compositionWidth={config.width}
      compositionHeight={config.height}
      fps={config.fps}
      controls
      doubleClickToFullscreen
      acknowledgeRemotionLicense
      style={{ width: '100%', height: '100%', backgroundColor: '#000' }}
    />
  );

  createRoot(document.getElementById('root') as HTMLElement).render(player);

  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as {
      type?: string;
      cmd?: string;
      frame?: number;
      volume?: number;
    } | null;
    if (!data || data.type !== 'player:cmd') return;
    const ref = playerRef.current;
    if (data.cmd === 'play') ref?.play();
    else if (data.cmd === 'pause') ref?.pause();
    else if (data.cmd === 'toggle') ref?.toggle();
    else if (data.cmd === 'seek' && typeof data.frame === 'number') {
      ref?.seekTo(Math.max(0, Math.min(data.frame, config.durationInFrames - 1)));
    } else if (data.cmd === 'set-volume' && typeof data.volume === 'number') {
      masterVolume = Math.max(0, Math.min(1.5, data.volume));
      if (!masterMuted) ref?.setVolume(masterVolume);
    } else if (data.cmd === 'mute') {
      masterMuted = true;
      ref?.mute();
    } else if (data.cmd === 'unmute') {
      masterMuted = false;
      ref?.unmute();
      if (masterVolume !== 1) ref?.setVolume(masterVolume);
    }
  });

  window.setInterval(() => {
    const ref = playerRef.current;
    if (!ref) return;
    const frame = ref.getCurrentFrame();
    const playing = ref.isPlaying();
    if (frame !== lastPostedFrame || playing !== lastPostedPlaying) {
      lastPostedFrame = frame;
      lastPostedPlaying = playing;
      post({ type: 'player:state', frame, playing, durationInFrames: config.durationInFrames });
    }
  }, 100);

  post({ type: 'player:ready', durationInFrames: config.durationInFrames, fps: config.fps });
};
