# AI Remotion Studio

A local-first AI video studio built exactly on the _AI Remotion studio implementation plan_: **the database owns the timeline and the AI writes only the code for individual track items** — dragging or resizing an item never needs a model call.

- **Processes:** Next.js 16.5 (App Router, strict TypeScript) + one Node worker (agent, preview, render)
- **Video:** Remotion 4.0.551, all `remotion` / `@remotion/*` packages pinned to one exact version
- **Agent:** GitHub Copilot SDK first, AI SDK 7 with Anthropic/OpenAI/DeepSeek/Gemini adapters, plus a deterministic local runtime — all behind one `AgentRuntime` port
- **Database:** SQLite (`better-sqlite3`) + Drizzle, Better Auth for accounts, `liteque` for the job queue
- **State:** TanStack Query for server data, Zustand only for UI state (playhead, zoom, selection)

## Quick start

```bash
pnpm install
cp .env.example .env          # then set BETTER_AUTH_SECRET
pnpm dev                      # the app on http://localhost:3000
pnpm dev:worker               # in a second terminal: agent/preview/render jobs + preview origin
```

Sign up at `/sign-up`, create a project, add a scene, add a prompt item on the timeline, write a prompt (type `@` to mention an asset), press **Generate**, watch the preview and code update. `AGENT_RUNTIME=local` (the default without keys) generates a clean animated component from the prompt through the same write-file → typecheck → compile → git-commit pipeline the model adapters use.

Scripts: `pnpm typecheck`, `pnpm lint`, `pnpm test` (Vitest), `pnpm test:e2e` (Playwright), `pnpm db:generate`, `pnpm db:migrate`, `pnpm build`.

## System install

Use Node.js 20.19 or newer. Run the cross-platform installer from this source checkout:

```sh
npm run install
```

On macOS/Linux, run `sudo npm run install` for a shared install under `/opt/remotionstudio` with the command in `/usr/local/bin`; the app files and service are owned and run by the invoking user, not root. Without `sudo`, it installs for the current user under `~/.local/share/remotionstudio` and adds a launcher under `~/.local/bin`. On Windows, `npm run install` installs for the current user under `%LOCALAPPDATA%\Programs\RemotionStudio`, adds a command shim, and updates the user's PATH; open a new terminal afterward.

The installer seeds a private `.env.production` from the source checkout's `.env.production` when present; otherwise, it creates one with a generated auth secret. On upgrades, non-empty installed settings are preserved and missing or empty settings are filled from the source file. It builds in a temporary workspace with Next.js's default Turbopack bundler, then installs only the standalone app, bundled worker, migrations, production dependencies, and required runtime scripts; source, tests, docs, caches, and development tooling are not included. It defaults to `http://localhost:3210` for the studio and port `3211` for the preview server; these are separate from development port `3000`. Add optional AI or GitHub OAuth credentials to the source `.env.production` and rerun the installer, or set them directly in the installed `.env.production`.

The package's `install` lifecycle hook detects ordinary `npm install` and `npm ci` and skips the system setup; only the explicit `npm run install` command installs the app.

Start the web app and background worker together:

```bash
remotionstudio start
```

This command runs both processes in the foreground; press **Ctrl-C** to stop them. Do not run it with `sudo` or as root. The installer's `REMOTIONSTUDIO_USER`, `REMOTIONSTUDIO_INSTALL_DIR`, and `REMOTIONSTUDIO_BIN_DIR` environment variables can override the default user and installation paths. User projects and the database live under the install directory's `data` folder; the installer does not copy development data into the installation.

## Agent configuration

| `AGENT_RUNTIME`                        | Adapter                        | Credentials            |
| -------------------------------------- | ------------------------------ | ---------------------- |
| `copilot` (default when token present) | `@github/copilot-sdk`          | `COPILOT_GITHUB_TOKEN` |
| `anthropic`                            | AI SDK 7 + `@ai-sdk/anthropic` | `ANTHROPIC_API_KEY`    |
| `local` (default without keys)         | deterministic template         | none                   |

**Speech (text-to-speech), local or hosted:** `AUDIO_TTS_PROVIDER` picks the speech provider. `auto` (default) uses the OpenAI-compatible endpoint when `AUDIO_TTS_BASE_URL`, `AUDIO_TTS_API_KEY` and `AUDIO_TTS_MODEL` are set, and otherwise the **local GGUF engine** (`@qvac/sdk`, the QVAC SDK), which needs no API key: set `QVAC_TTS_MODEL` to a `.gguf` file or leave it empty to download the default Supertonic model once (≈250 MB, cached under `~/.qvac/models`). `QVAC_TTS_ENGINE`, `QVAC_TTS_LANGUAGE`, `QVAC_TTS_VOICE` and `QVAC_TTS_SPEED` tune it; `qvac` or `openai` force one provider. The local engine runs in a short-lived Node.js child process (`scripts/qvac-tts-worker.mjs`) that is never bundled by Next.js, so the build needs no `bare` binary.

**Login-method policy (AI settings):** which models a user can run is decided by how they sign in.

- _GitHub sign-in_ (`GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`): connected to Copilot **automatically** — the OAuth token stored by Better Auth is verified against the Copilot runtime and every model of the subscription becomes selectable. There is no manual connect button anymore.
- _Email & password:_ the user brings their own key for **Anthropic, OpenAI, DeepSeek or Gemini**; models are listed live with that key (never hardcoded) and the selection runs through AI SDK 7. Keys are stored AES-256-GCM encrypted, never returned to the client.

A user's own connection always takes precedence over the server's `AGENT_RUNTIME`.

**Project autopilot + memory.md:** every project carries a project-level prompt (set at creation or in the studio's project dialog). One agent reads it together with the project's `memory.md`, plans _every_ scene and track item in one JSON plan, creates them and queues a generation job per item — then appends what it learned to `memory.md` so the next run builds on it. Runs as a background job; also available over MCP (`autopilot_project`).

**Voice presets:** the `voice` of a speech request (UI picker, `POST …/speech`, MCP `tts_speak*`) can be a preset id instead of a raw voice id. Built in: `en-female` and `en-male` (natural English voices; Supertonic `F1` / `M1` locally, `nova` / `onyx` on the OpenAI-compatible endpoint) plus `fil-female` and `fil-male`, which are listed but marked unavailable: **no local GGUF engine speaks Filipino yet** (none of the QVAC engines include Tagalog), so asking for them returns that reason instead of a wrong-sounding clip. Every Supertonic voice is usable directly too: `F1`–`F5` (female) and `M1`–`M5` (male). Add presets of your own — for example Filipino voices from a hosted provider that offers them — with `TTS_VOICE_PRESETS`, a JSON array of `{ "id", "label", "language", "gender", "provider": "openai" | "qvac" | "any", "voice", "speed?", "engine?", "model?" }`; an entry with a built-in id replaces it. `tts_status` (MCP) and `GET /api/speech/status` list the presets and whether the active provider can speak each one.

**Speech in scenes:** the Assets panel has a _Text to speech_ box — type the narration, press **Generate speech for this scene**, and the clip lands on the scene's audio track with a length matching the recording. Every audio asset (uploaded or generated) has a **+** button that places it on the audio track after the last clip. A prompt item on an audio track still works: **Generate** speaks its prompt and resizes the clip to the audio. `GET /api/speech/status` reports the active provider.

**Built-in MCP server:** the whole app is exposed as MCP tools at `POST /api/mcp` (Streamable HTTP, stateless) — projects, scenes, items, generation jobs, memory, autopilot and speech: `tts_status` (which provider, model, voice), `tts_speak` (text → audio asset, optionally returned inline as an MCP audio block with `returnAudio`), `tts_attach` (place any audio asset on a scene's audio track), `tts_speak_in_scene` (both in one call) and `get_asset_audio` (an asset's recording as an audio block). Any MCP client (Claude Desktop, Cursor, …) connects with the personal token from AI settings: `Authorization: Bearer mcp_…`.

**MCP-only production (no model key needed):** an external agent can take a project from brief to finished MP4 with MCP tools alone. `write_item_code` stores client-authored React/Remotion code for a video clip (`src/items/<itemId>/index.tsx` plus optional `.ts`/`.tsx` files in the same folder), recompiles the timeline and queues one verification job (`author: "mcp"`) that runs the exact pipeline a model-written clip goes through — typecheck, still render, timeline compile, git commit — without a model provider. On failure the submitted files are kept for correction: read the diagnostics (with file and line) via `get_job_log`, fix the code and resubmit; `idempotencyKey` makes retries safe. Inspect frames with `render_still` + `get_still` (the still comes back as an MCP image block), then `render_project` → `wait_for_job` → `get_render` → `download_render` (the MP4 inline as a resource block, plus a signed URL on the preview origin that expires in an hour). Because `generate_item` without a model provider falls back to the local template runtime, which would overwrite authored clip code, it refuses video items in that case and points to `write_item_code`. Tool errors are actionable — `{ code, message, details?, retryable }`.

## What is implemented

- **Auth:** Better Auth (email+password, ≥10 chars), rate limiting, `ALLOW_SIGNUP` toggle that closes registration, sign-out clears client state via full navigation.
- **Ownership (IDOR):** every query scopes through `project.userId`; scenes/tracks/items/assets/jobs are checked through their project; missing and foreign records are indistinguishable (404). A two-user security test tries every handler with the other user's IDs — in URLs and in bodies.
- **Timeline:** `@xzdarcy/react-timeline-editor` with frame conversion, grid snap, overlap prevention, drag/resize commits on release; item components read `useVideoConfig()` so a resize rescales the animation.
- **Built-in effects:** a catalog of every Remotion effect family — springs, eased exits, parallax, staggers, motion blur (`@remotion/motion-blur`), film grain/wobble/glitch (`@remotion/noise`), path draw-on (`@remotion/paths`), camera moves, typography reveals, vignette/letterbox/scanlines/duotone, audio fades — selectable per prompt item (≤6, validated against the catalog, changing them marks the item stale). Selected effects are injected into the writing agent's brief with usage snippets so the generated code really implements them.
- **Audio mixer (Kdenlive-style):** every track gets a channel strip in the mixer (toolbar → sliders icon): a gain fader (0–150%, dB readout), mute and solo with proper solo semantics — when any track is soloed, every other track's audio is silenced while video keeps playing. A master strip controls the preview player's volume and mute. Track gain multiplies into every clip's volume at compile time; agent-generated items read the mixer state through an app-owned `src/audio.ts` (`useTrackVolume()`) injected via React context, and the writing agent is instructed to use it for any sound it produces.
- **Clip waveforms:** audio uploads are decoded server-side (pure-JS `audio-decode`, ~25 peaks/s, computed for uploads and generated TTS alike) and drawn as a waveform inside the timeline item, aligned to the clip's trim window. `scripts/backfill-waveforms.ts` adds them to assets uploaded before the feature.
- **Kdenlive-style track layout:** the timeline mirrors Kdenlive's layout, built with shadcn/ui + Tailwind — a Master row (preview volume + mute) aligned with a full `HH:MM:SS:FF` timecode ruler, green `V1/V2…` and teal `A1/A2…` track badges with per-track mute/solo/lock controls, video tracks stacked newest-first above audio tracks, and clips styled like Kdenlive: light image clips draw real thumbnail filmstrips (`/api/assets/:id/content`), video clips get a filmstrip pattern, audio clips show the green-on-teal waveform, and selection is an amber border. The playhead, drag/resize and zoom keep using the battle-tested timeline engine underneath.
- **Track lock:** the padlock on a track header blocks every edit — item create/move/resize/delete are refused server-side with a 409, and drags are refused outright in the editor.
- **Track transitions:** all 20 `@remotion/transitions` presentations (fade, slide, wipe, cube, flip, clock wipe, book flip, iris, dissolve, ripple, crosswarp, cross zoom, zoom blur, zoom in-out, dreamy zoom, film burn, linear blur, blur slide, push cut, swap) selectable per video track; consecutive items compile into a real `TransitionSeries`, non-adjacent items fall back to plain `<Sequence>`s.
- **Timeline compiler:** `timeline.generated.tsx` + `Root.tsx` are generated from the database (app-owned; the agent cannot edit them). Nested scenes import the referenced scene's timeline inside a `<Sequence>`; cycles and cross-project references are rejected; fps must match.
- **Agent orchestrator:** job queue → item `generating` → context build → model loop with the 10 safe tools → typecheck (real `tsc`, import allowlist: `remotion`, `@remotion/*`, `react`, relative files) → still render → repair loop (≤3) → compile → git commit (or restore last commit on failure) → `ready`. Cancellation via `/api/jobs/:id/cancel` is cooperative.
- **Tools:** `list_files`, `read_file`, `search_files`, `write_file`, `edit_file`, `create_directory`, `move_path`, `delete_path`, `get_scene_context`, `typecheck_scene`, `render_still` — writes confined to `src/items/<itemId>/`, every path resolved with `realpath` and rejected outside the project (symlink escapes included).
- **Preview:** the worker builds each scene with esbuild (import-guarded) into a bundle that mounts `@remotion/player` in a sandboxed iframe on a separate origin (`PREVIEW_PORT`), with short-lived signed URLs bound to the project and CORS headers; play/seek/frame sync via `postMessage`.
- **Code viewer:** Preview | Code toggle, file tree (react-arborist), read-only Monaco with highlighting and copy; only `.ts`/`.tsx`/`.json` are served, through the same path guard as the agent tools.
- **Assets:** uploads validated by magic bytes (`file-type`), audio duration probed (`music-metadata`), size cap, SVG/unknown types rejected; prompt mentions stored as `@[name](asset:<id>)` with a join table rewritten in one transaction; deleting a mentioned asset is blocked with a usage list.
- **Rendering:** `bundle()` + `selectComposition()` + `renderMedia()` in the worker, one render at a time, progress via job events; whole-project export renders a generated composition that plays the scenes in `position` order (same fps required).
- **SSE:** `/api/jobs/:id/events` with better-sse, resuming from `Last-Event-ID`, job → project → owner checked before streaming.

## Project layout

```
src/
  app/                    # Next.js pages and api/ route handlers (thin)
  modules/
    auth/ projects/ scenes/ timeline/ assets/ agent/ render/
      domain/             # entities, value objects, rules (pure TS)
      application/        # commands/ queries/ ports (one handler per use case)
      infrastructure/     # Drizzle, filesystem, Copilot, Remotion adapters
      ui/                 # components and hooks for the feature
  shared/                 # errors, zod helpers, shadcn-style UI components
  server/container.ts     # composition root: wires ports to adapters
worker/index.ts           # liteque runner + preview origin
worker/runner.ts          # job dispatch (shared with tests)
drizzle/                  # committed migrations
tests/                    # unit (domain), integration (pipeline), security (two-user, path traversal)
```

The database uses `studio.db`; liteque keeps its own `studio.db.queue.db` beside it (both use Drizzle migration journals, which conflict in one file — the plan's `job`/`job_event` tables stay the status/progress record the UI reads).

## Security notes

- Generated code is typechecked, import-restricted, previewed in a sandboxed iframe on a separate origin and committed to per-project git. **For hosting beyond your own team, run the typecheck/bundle/render steps in a container without secrets and network** (the plan's Phase 6 hardening) and re-check the Remotion license.
- The server is local-only; all state-changing API routes check `Origin`; CSP and security headers are set in `next.config.ts`.

## Remotion license

Remotion is free for individuals and companies up to 3 people. Larger companies need a paid license, and automation is $0.01/render with a $100 monthly minimum — confirm the terms at https://www.remotion.dev/docs/license/pricing before selling this tool.

## Open questions (from the plan)

- Speech is solved (local GGUF engine or OpenAI-compatible endpoint behind the `AudioGenerator` port); music and sound effects still need their own provider.
- Whether outsiders sign up on your instance — if so, containerize untrusted code and renders.
