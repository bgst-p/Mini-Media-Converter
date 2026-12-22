# Mini Media Converter

A 100% client-side video and audio converter built with **SvelteKit (Svelte 5 Runes)**, **Tailwind CSS**, and **self-hosted FFmpeg.wasm**. All media processing runs locally inside your browser’s WebAssembly virtual filesystem (**MEMFS**)—no files are ever uploaded to a server.

**Live Demo:** [minimediaconverter.netlify.app/](https://minimediaconverter.netlify.app/) 

## Features

- **5 Local Conversion Workflows**
  - **Trim / Clip** — *Fast Stream Copy* (`-c copy`, near-instant, keyframe-aligned) or *Re-encode* (frame-accurate cuts)
  - **Compress MP4** — H.264 (`libx264`) + AAC with quality presets (`Light` / `Balanced` / `Small`), max resolution scaling (`Original`, `1080p`, `720p`, `480p`), and optional audio strip
  - **Convert WebM** — VP8 (`libvpx`) or VP9 (`libvpx-vp9`) + Opus (`libopus`) with quality presets, resolution scaling, and optional audio strip
  - **Video to GIF** — Single-command `palettegen` + `paletteuse` (Lanczos scaling & Bayer dithering) with configurable FPS (`10–24`), max width (`320` / `480` / `640 px`), and optional play-once mode
  - **Audio Export** — Extract or convert audio to **MP3** (`128k` / `192k` / `320k`), **M4A / AAC** (`128k` / `192k` / `320k`), or **WAV** (`pcm_s16le`)
- **Interactive Preview & Trimmer** — Built-in media player with metadata inspection (size, duration, resolution), `MM:SS.s` timestamp inputs, and `Use Current` buttons
- **Engine Transparency & Safe Control**
  - Live `Cross-Origin Isolated (SharedArrayBuffer)` vs `Single-Thread Mode Only` status indicators
  - Collapsible FFmpeg console log viewer (capped at 250 lines with copy & clear actions)
  - Immediate cancellation via `ffmpeg.terminate()` with clean engine reset
  - Before/after file size comparison, elapsed time, thread mode badge (`MT` / `ST`), inline output preview, and re-download
  - Route navigation guard (`beforeNavigate`) to prevent losing active jobs or loaded files

## Architecture Highlights

- **Multi-Threaded with Automatic Fallback** — Automatically checks `window.crossOriginIsolated` and loads `@ffmpeg/core-mt` (multi-threaded via `SharedArrayBuffer`) when available, falling back cleanly to `@ffmpeg/core` (single-threaded) otherwise.
- **Self-Hosted Copy-on-Build** — `scripts/copy-ffmpeg.mjs` runs automatically during `predev` and `prebuild` (`npm run copy:ffmpeg`) to copy `ffmpeg-core.js` and `ffmpeg-core.wasm` for both `st` and `mt` cores from `node_modules` into `static/ffmpeg/`. The `static/ffmpeg/` folder is gitignored so the repository stays lightweight while serving all WASM assets same-origin with zero CDN dependencies.
- **COOP / COEP Cross-Origin Isolation**
  - Local `dev` & `preview`: enforced via a custom Vite middleware plugin (`crossOriginIsolation()`) in `vite.config.ts` alongside `server.headers` / `preview.headers`.
  - Production (Netlify): configured in `static/_headers` with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (plus `Cache-Control: public, max-age=86400` for `/ffmpeg/*`).
- **Same-Origin `toBlobURL()` Loading** — Fetches local `/ffmpeg/*` assets as Blob URLs so dynamic worker imports work cleanly under both Vite and `COEP: require-corp`.
- **Lazy Initialization & MEMFS Hygiene** — The WASM core loads only when the first conversion starts, and temporary virtual files are removed in `finally` blocks after each job.

## Tech Stack

- [SvelteKit](https://svelte.dev) & Svelte 5 (Runes) with `@sveltejs/adapter-static` (SPA prerendering)
- TypeScript & ESLint
- [Tailwind CSS](https://tailwindcss.com)
- [`@ffmpeg/ffmpeg`](https://github.com/ffmpegwasm/ffmpeg.wasm), `@ffmpeg/util`, `@ffmpeg/core`, and `@ffmpeg/core-mt`

## Project Structure

```text
media-converter/
├── scripts/
│   └── copy-ffmpeg.mjs         # Copies st & mt WASM cores to static/ffmpeg/
├── src/
│   ├── lib/
│   │   ├── assets/             # Local favicon and avatar assets
│   │   ├── services/
│   │   │   └── ffmpegEngine.ts # Lazy singleton, MT/ST fallback, MEMFS cleanup
│   │   ├── types/
│   │   │   └── media.ts        # Shared conversion, engine, and result types
│   │   └── utils/
│   │       ├── ffmpegArgs.ts   # Pure CLI argument builder for all 5 modes
│   │       └── formatTime.ts   # Timestamp, byte size, and filename helpers
│   └── routes/
│       ├── about/
│       │   └── +page.svelte    # Architecture overview, credits, and links
│       ├── +layout.svelte      # Sticky header & navigation shell
│       ├── +layout.ts          # ssr = false, prerender = true
│       ├── +page.svelte        # Main workspace, trimmer, presets & logs
│       └── layout.css          # Tailwind CSS entry
├── static/
│   ├── _headers                # COOP/COEP and cache headers for Netlify
│   └── robots.txt
├── .gitignore                  # Excludes /build and static/ffmpeg/
├── eslint.config.js
├── package.json
├── tsconfig.json
└── vite.config.ts              # COI middleware plugin + optimizeDeps exclude
```

## Getting Started

### Prerequisites

- **Node.js** (LTS recommended) and `npm`

### Local Development

```bash
npm install
npm run dev
```

Running `npm run dev` triggers `predev` (`copy:ffmpeg`) to populate `static/ffmpeg/st/` and `static/ffmpeg/mt/`. Open `http://localhost:5173` and verify the green **Cross-Origin Isolated (SharedArrayBuffer)** badge appears under the heading.

### Verification & Production Build

```bash
npx svelte-kit sync
npx svelte-check
npx eslint .
npm run build
npm run preview
```

Open `http://localhost:4173` to test the static production bundle before deploying.

## Deployment (Netlify)

1. Push the repository to GitHub (confirm `static/ffmpeg/` and `build/` are not committed).
2. Connect the repository in Netlify with:
   - **Build command:** `npm run build` *(triggers `prebuild` → `copy:ffmpeg` automatically)*
   - **Publish directory:** `build`
3. Once deployed, open the live site and confirm the **Cross-Origin Isolated (SharedArrayBuffer)** badge is green (verifying `static/_headers` is active).

> **Note:** Best suited for short media clips (roughly under ~150 MB) due to browser WASM memory constraints. Larger files or VP9 encoding can take noticeably longer and consume more RAM.

## License & Third-Party Notices

- **Application Source Code:** Licensed under the [MIT License](./LICENSE).
- **FFmpeg.wasm Core Binaries:** `@ffmpeg/core` and `@ffmpeg/core-mt` are copied from `node_modules` at build time and are not committed to this repository. The bundled FFmpeg core build includes GPL/LGPL components (such as `libx264`, `libx265`, `libvpx`, `libmp3lame`, and `libopus`) and remains subject to its respective upstream licenses.
