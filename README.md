# AI Remotion Studio

A local-first AI video studio built exactly on the _AI Remotion studio implementation plan_: **the database owns the timeline and the AI writes only the code for individual track items** — dragging or resizing an item never needs a model call.

[![Projects](docs/screenshots/projects.png)](docs/screenshots/projects.png)

- **Processes:** Next.js 16.5 (App Router, strict TypeScript) + one Node worker (agent, preview, render)
- **Video:** Remotion 4.0.551, all `remotion` / `@remotion/*` packages pinned to one exact version
- **Agent:** GitHub Copilot SDK first, AI SDK 7 with Anthropic/OpenAI/DeepSeek/Gemini adapters, plus a deterministic local runtime — all behind one `AgentRuntime` port
- **Database:** SQLite (`better-sqlite3`) + Drizzle, Better Auth for accounts, `liteque` for the job queue
- **State:** TanStack Query for server data, Zustand only for UI state (playhead, zoom, selection)

## Screenshots

| The studio — timeline, preview, prompt panel                          | Orchestrator activity — thinking, editing, milestones                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [![Studio](docs/screenshots/studio.png)](docs/screenshots/studio.png) | [![Activity](docs/screenshots/activity-feed.png)](docs/screenshots/activity-feed.png) |

| Generated code viewer                                                         | Project prompt · memory.md · Autopilot                                                        |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [![Code](docs/screenshots/code-viewer.png)](docs/screenshots/code-viewer.png) | [![Project prompt](docs/screenshots/project-prompt.png)](docs/screenshots/project-prompt.png) |

| AI settings — bring your own key                                                     |     |
| ------------------------------------------------------------------------------------ | --- |
| [![AI settings](docs/screenshots/ai-settings.png)](docs/screenshots/ai-settings.png) |     |

All screenshots are real captures from the running app (demo project, local runtime) and live in [`docs/screenshots/`](docs/screenshots/).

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

On a first install, the installer copies `.env.production` from the source checkout when present; otherwise it creates a private config with a generated auth secret. On reinstall, non-empty settings already in the installed config are preserved, while missing or empty settings are imported from the source `.env.production`. It then installs dependencies, ensures Remotion's headless Chrome browser is available, and builds the app. The installer preserves its browser cache across dependency reinstalls, and Remotion downloads the browser only if the matching version is missing. The installer defaults to `http://localhost:3210` for the studio and port `3211` for the preview server; these are separate from development port `3000`.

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
| `copilot-sim`                          | simulated Copilot chat runtime | none                   |
| `anthropic`                            | AI SDK 7 + `@ai-sdk/anthropic` | `ANTHROPIC_API_KEY`    |
| `local` (default without keys)         | deterministic template         | none                   |

**Simulated GitHub Copilot (`AGENT_RUNTIME=copilot-sim`):** the full Copilot experience without a subscription — `GET /api/copilot/models` lists a real-looking model catalog (gpt-4.1, claude-sonnet-4.5, o4-mini, gemini-2.5-pro…), `PATCH /api/copilot/connection` selects a model (creating the simulated connection any user can use), and generation runs a chat-style runtime through the same orchestrator: it reads the scene context, narrates its turns in the activity feed, writes the item through `write_file`, and typechecks and render-verifies like the process rules demand. It generates **real 3D clips** — `@remotion/three` + `three.js` scenes driven by `useCurrentFrame()` — whenever the brief calls for 3D, and kinetic-typography clips otherwise. `COPILOT_SIM_MODEL` pins the default model. A user's real connection (GitHub OAuth or provider key) always wins over the simulated one.

**Audio generation:** prompt-based audio items can use an OpenAI-compatible TTS endpoint (`AUDIO_TTS_PROVIDER=openai-compatible`, `AUDIO_TTS_BASE_URL`, `AUDIO_TTS_API_KEY`, `AUDIO_TTS_MODEL`, `AUDIO_TTS_VOICE`) or local Chatterbox Turbo GGUFs through [`@qvac/tts-ggml`](https://www.npmjs.com/package/@qvac/tts-ggml). The package's native addon runs in a persistent Bare helper process, keeping model inference separate from the app's Node.js worker. Download the two model files explicitly (weights are not fetched during app installation):

```sh
npm run tts:models:download
```

The downloader shows per-file byte progress, completion percentage, and transfer rate while each model is arriving.

Then configure the app's environment and restart the worker:

```dotenv
AUDIO_TTS_PROVIDER=qvac-ggml
QVAC_TTS_MODEL_DIR=./data/tts-models/chatterbox
QVAC_TTS_LANGUAGE=en
QVAC_TTS_USE_GPU=false
# Optional voice cloning: mono WAV reference audio, at least 5 seconds.
# QVAC_TTS_REFERENCE_AUDIO=./data/tts-models/reference.wav
```

The worker loads the Chatterbox model once and reuses it for subsequent audio jobs. `studio_status` reports local audio generation as available only when both `chatterbox-t3-turbo.gguf` and `chatterbox-s3gen.gguf` are non-empty files. Review the model's terms before use, particularly for commercial projects. Without either configured provider or the required local model files, audio jobs report a clear setup error.

**Login-method policy (AI settings):** which models a user can run is decided by how they sign in.

- _GitHub sign-in_ (`GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`): connected to Copilot **automatically** — the OAuth token stored by Better Auth is verified against the Copilot runtime and every model of the subscription becomes selectable. There is no manual connect button anymore.
- _Email & password:_ the user brings their own key for **Anthropic, OpenAI, DeepSeek or Gemini**; models are listed live with that key (never hardcoded) and the selection runs through AI SDK 7. Keys are stored AES-256-GCM encrypted, never returned to the client.

A user's own connection always takes precedence over the server's `AGENT_RUNTIME`.

**Project autopilot + memory.md:** every project carries a project-level prompt (set at creation or in the studio's project dialog). One agent reads it together with the project's `memory.md`, plans _every_ scene and track item in one JSON plan, creates them and queues a generation job per item — then appends what it learned to `memory.md` so the next run builds on it. Runs as a background job; also available over MCP (`autopilot_project`).

**Built-in MCP server:** the whole app is exposed as MCP tools at `POST /api/mcp` (Streamable HTTP, stateless) — 40 tools covering projects, scenes, tracks, clips, assets, clip code, generation, rendering and download, so an external agent can take a project from empty to a finished MP4 through this one endpoint. Any MCP client (Claude Desktop, Cursor, …) connects with the personal token from AI settings: `Authorization: Bearer mcp_…`.

| Area               | Tools                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects & memory  | `list_projects`, `get_project`, `create_project`, `update_project`, `update_project_prompt`, `delete_project`, `read_memory`, `write_memory`                                                   |
| Scenes & files     | `create_scene`, `get_scene`, `update_scene`, `delete_scene`, `list_scene_files`, `read_scene_file`                                                                                             |
| Timeline           | `create_track_item` (prompt, asset or scene-reference clip), `update_item`, `update_item_prompt`, `update_item_effects`, `update_item_settings`, `delete_item`, `update_track`, `list_effects` |
| Assets             | `upload_asset` (base64; audio, images, video, WOFF2 fonts — content-checked), `list_assets`, `delete_asset`                                                                                    |
| Clip code & stills | `write_item_code`, `render_still`, `get_still`                                                                                                                                                 |
| Generation & jobs  | `generate_item`, `autopilot_project`, `assemble_final_cut`, `get_job` (with events), `wait_for_job` (long poll), `list_jobs`, `cancel_job`, `recover_jobs`                                     |
| Render             | `render_scene`, `render_project`, `get_render`, `download_render` (the MP4 as base64; `get_render` also returns a Bearer-authenticated download URL)                                           |

**Clips authored by the MCP client.** Without a model key the deterministic runtimes only produce templates. `write_item_code` lets the MCP client — itself a capable model — write a video item's component (`index.tsx` plus optional sibling files). The studio never trusts it blindly: the job runs the same typecheck (with the import allowlist), still render, timeline compile and git commit as every generated clip. A failing clip is reported once with the compiler or render errors in `get_job` and the client resubmits; the studio never retries or "repairs" authored code in place. The same path guards apply as for the writing agent: files stay inside the item folder and only `.ts`, `.tsx`, `.json` and `.css` are accepted.

**Whole-project export.** `render_project` (and `POST /api/projects/:id/render`) exports the Final Cut scene when the autopilot or `assemble_final_cut` created one — otherwise every scene in `position` order. Exporting both would play the project twice.

A complete example — a 56-second teaser for the studio itself, built entirely over MCP (fonts and music uploaded as assets, 13 authored clips across 7 scenes, assembled into a Final Cut and rendered) — lives in `scripts/teaser/`.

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
- **One Remotion project per studio project:** each workspace folder is itself a Remotion (+ three.js) project — root `package.json`, `remotion.config.ts`, and a project-level `src/Root.tsx` that holds **every scene as a `<Composition>` view** (kept in sync by the compiler; scenes without sources are skipped, deletions unregister). Each project installs the official Remotion Agent Skills into `.agents/skills`; the built-in writing agent loads the official `remotion-markup` skill into its system prompt and can read linked guidance as needed. Creating a project requires network access for the official skill installer. `npx remotion studio` from the project folder opens all scenes; still/render jobs keep using the per-scene entry for isolation.
- **Agent orchestrator:** job queue → item `generating` → context build → model loop with the 10 safe tools → typecheck (real `tsc`, import allowlist: `remotion`, `@remotion/*`, `react`, relative files) → still render → repair loop (≤3) → compile → git commit (or restore last commit on failure) → `ready`. Cancellation via `/api/jobs/:id/cancel` is cooperative.
- **Tools:** `list_files`, `read_file`, `search_files`, `write_file`, `edit_file`, `create_directory`, `move_path`, `delete_path`, `get_scene_context`, `typecheck_scene`, `render_still` — writes confined to `src/items/<itemId>/`, every path resolved with `realpath` and rejected outside the project (symlink escapes included).
- **Preview:** the worker builds each scene with esbuild (import-guarded) into a bundle that mounts `@remotion/player` in a sandboxed iframe on a separate origin (`PREVIEW_PORT`), with short-lived signed URLs bound to the project and CORS headers; play/seek/frame sync via `postMessage`.
- **Code viewer:** Preview | Code toggle, file tree (react-arborist), read-only Monaco with highlighting and copy; only `.ts`/`.tsx`/`.json` are served, through the same path guard as the agent tools.
- **Assets:** uploads validated by magic bytes (`file-type`), audio duration probed (`music-metadata`), size cap, SVG/unknown types rejected; prompt mentions stored as `@[name](asset:<id>)` with a join table rewritten in one transaction; deleting a mentioned asset is blocked with a usage list.
- **Rendering:** `bundle()` + `selectComposition()` + `renderMedia()` in the worker, one render at a time, progress via job events; whole-project export renders a generated composition that plays the scenes in `position` order (same fps required).
- **SSE:** `/api/jobs/:id/events` with better-sse, resuming from `Last-Event-ID`, job → project → owner checked before streaming.
- **Live studio (no refreshes):** the studio subscribes to the project's SSE event stream the whole time it is open; when any job reaches a terminal state, every affected query (scenes, timelines, scene files, assets) is invalidated and refetched, a finished preview build reloads the player iframe by itself, and refocusing the tab refetches stale data.
- **Poison pill + job recovery:** every job owns an attempt budget (`JOB_MAX_ATTEMPTS`, default 3). Failed jobs are retried automatically; jobs that keep failing — or keep crashing the worker — hit the cap and are quarantined as a _poison pill_ so one bad job can never block the queue. On boot, crashed `running` jobs are resumed (or quarantined at the cap), failed jobs within the budget are requeued, every pending job is guaranteed a queue entry (idempotency-keyed, safe to repeat), and items stuck in `generating` are released. `POST /api/jobs/recover` continues every failed job of the signed-in user's projects; the activity feed shows `Failed — retrying (attempt 2 of 3)` and `Poison pill · quarantined` milestones.
- **Modern thin scrollbars:** slim, rounded, theme-tinted scrollbars everywhere (transparent track, floating thumb that brightens on hover and tints with the primary color while dragging).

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

## Production notes

- **Set `BETTER_AUTH_SECRET`** before going live (≥32 random chars; both the app and the worker must share it — it also signs the preview URLs). The worker logs a loud error in production when it still sees the development default.
- **Run the production build:** `pnpm build && pnpm start` plus `pnpm worker` (or the system install above). The worker applies database migrations on boot and runs recovery before consuming the queue.
- **Graceful shutdown:** `SIGINT`/`SIGTERM` stop the worker's polling and let the in-flight job finish (15 s cap). If the process dies anyway, boot recovery resumes interrupted jobs.
- **Retries are bounded:** tune `JOB_MAX_ATTEMPTS` per deployment; poison-pill quarantines are visible in the job error and the activity feed.
- Close registration with `ALLOW_SIGNUP=false` once your account exists.

## Remotion license

Remotion is free for individuals and companies up to 3 people. Larger companies need a paid license, and automation is $0.01/render with a $100 monthly minimum — confirm the terms at https://www.remotion.dev/docs/license/pricing before selling this tool.

## Open questions (from the plan)

- Which provider generates speech/music — implement the `AudioGenerator` port per provider.
- Whether outsiders sign up on your instance — if so, containerize untrusted code and renders.
