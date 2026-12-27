/**
 * Uploads a demo audio clip with a varied envelope to the demo project and
 * places it on the scene's audio track, so the waveform is visible.
 */
import fs from 'node:fs/promises';

const SR = 8000;

const sample = (t: number): number => {
  // quiet intro → swell → pause → loud beat → fade out
  if (t < 0.8) return Math.sin(2 * Math.PI * 220 * t) * 0.15;
  if (t < 2.2) return Math.sin(2 * Math.PI * 330 * t) * (0.3 + 0.6 * (t - 0.8));
  if (t < 2.6) return 0;
  if (t < 4.0) return Math.sin(2 * Math.PI * 440 * t) * 0.9;
  return Math.sin(2 * Math.PI * 220 * t) * Math.max(0, 0.8 - 0.5 * (t - 4));
};

const buildWav = (): ArrayBuffer => {
  const seconds = 4.8;
  const samples = Math.floor(SR * seconds);
  const dataLength = samples * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SR, true);
  view.setUint32(28, SR * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataLength, true);
  for (let i = 0; i < samples; i += 1) {
    view.setInt16(44 + i * 2, Math.round(sample(i / SR) * 32767), true);
  }
  return buffer;
};

const main = async (): Promise<void> => {
  // Parse the curl cookie jar; HttpOnly rows are prefixed with '#HttpOnly_'.
  const jar = (await fs.readFile('/tmp/demo-cookies.txt', 'utf8')).trim().split('\n');
  const cookies = jar
    .filter((line) => line.trim().split('\t').length >= 6)
    .map((line) => {
      const parts = line.trim().split('\t');
      return `${parts[parts.length - 2]}=${parts[parts.length - 1]}`;
    })
    .join('; ');
  const ids = Object.fromEntries(
    (await fs.readFile('/tmp/demo-ids.txt', 'utf8'))
      .split(/\s+/)
      .filter((token) => token.includes('='))
      .map((token) => token.split('=')),
  );

  const sceneRes = await fetch(`http://localhost:3000/api/scenes/${ids.SCENE_ID}`, {
    headers: { cookie: cookies },
  });
  const scene = (await sceneRes.json()) as {
    timeline: { tracks: { id: string; type: string }[] };
  };
  const audioTrack = scene.timeline.tracks.find((t) => t.type === 'audio');

  const form = new FormData();
  form.append('file', new File([buildWav()], 'narration.wav', { type: 'audio/wav' }));
  const uploadRes = await fetch(`http://localhost:3000/api/projects/${ids.PROJECT_ID}/assets`, {
    method: 'POST',
    headers: { cookie: cookies },
    body: form,
  });
  const upload = (await uploadRes.json()) as { assetId?: string; message?: string };
  console.log('upload:', JSON.stringify(upload));

  if (upload.assetId && audioTrack) {
    const itemRes = await fetch(`http://localhost:3000/api/tracks/${audioTrack.id}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookies },
      body: JSON.stringify({
        source: 'asset',
        assetId: upload.assetId,
        startFrame: 15,
        durationInFrames: 90,
      }),
    });
    console.log('item:', JSON.stringify(await itemRes.json()));
  }
};

void main();
