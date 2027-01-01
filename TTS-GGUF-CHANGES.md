# Local GGUF text-to-speech, speech MCP tools, speech in scenes

Extract `remotion-studio-tts-gguf-overlay.tar.gz` over your existing checkout
(it only adds or replaces the files listed below), then run:

```sh
rm -f scripts/qvac-tts-worker.cjs   # old worker from the previous attempt, if present
npm install                         # installs @qvac/sdk and updates the lockfile
npm run install                     # system installer: npm ci + build
```

## What changed

Local speech (`@qvac/sdk`, GGUF models) runs in a plain Node.js child process
(`scripts/qvac-tts-worker.mjs`) that Next.js never bundles, so the build no
longer calls `require.resolve('bare')` — the cause of the
`Failed to collect page data for /api/mcp` error.

- `scripts/qvac-tts-worker.mjs` — new: text in, WAV out.
- `src/modules/assets/infrastructure/qvac-tts-client.ts` — new: spawns the worker, picks the provider.
- `src/modules/assets/infrastructure/audio-generator.ts` — voice/speed per request, provider info.
- `src/modules/assets/application/speech.ts` — new: synthesize, attach to scene, speak-in-scene.
- `src/modules/assets/application/ports.ts`, `queries.ts` — port types; audio assets are served inline.
- `src/modules/agent/application/audio-job.ts` — the clip is resized to the speech length.
- `src/app/api/projects/[projectId]/speech/route.ts`, `src/app/api/scenes/[sceneId]/speech/route.ts`,
  `src/app/api/scenes/[sceneId]/audio/route.ts`, `src/app/api/speech/status/route.ts` — new routes.
- `src/modules/mcp/server/studio-mcp-server.ts` — tools `tts_status`, `tts_speak`, `tts_attach`,
  `tts_speak_in_scene`, `get_asset_audio`.
- `src/modules/assets/ui/assets-panel.tsx`, `src/app/projects/[projectId]/studio-shell.tsx` — speech box and "add to scene".
- `src/env.ts`, `.env.example`, `README.md` — `AUDIO_TTS_PROVIDER`, `QVAC_TTS_*` settings.
- `src/server/container.ts`, `worker/runner.ts` — wiring.
- `package.json`, `package-lock.json`, `pnpm-lock.yaml` — `@qvac/sdk` 0.28.0.
- Tests: `tests/unit/qvac-tts-client.test.ts`, `tests/integration/speech.test.ts`, `tests/integration/mcp-speech.test.ts`.

## Voice presets (second pass)

- `src/modules/assets/domain/voice-presets.ts` — new: built-in presets `en-female`, `en-male`
  (natural English voices) and `fil-female`, `fil-male` (listed, but unavailable: no local
  GGUF engine speaks Filipino); custom presets via the `TTS_VOICE_PRESETS` JSON variable.
- The `voice` argument of the speech routes and MCP tools accepts a preset id or a raw voice id.
- `src/app/api/speech/status` and the MCP tool `tts_status` list the presets and their availability.
- Assets panel: a preset picker above the speech box.
- `tests/unit/voice-presets.test.ts` — new.
