# Caprice

> "Hey, little baby. Wake up. Your computer has a girl in it now."

A local-first desktop voice companion inspired by Capri from _Cyberpunk: Edgerunners 2_. She lives in your system tray with zero window clutter, listens on a global hotkey from any app, streams local speech recognition, calls computer and game tools, and talks back with a live-processed voice.

Built from the ground up for **small local models (2B–4B)**, strict process boundaries, and explicit state machines across both TypeScript and Rust.

---

## What she does

- **Zero-chrome tray presence**: No floating overlay fighting your games or editor. Hold `Alt+Space` or `Ctrl+Space` from anywhere to talk, release to send, press `Escape` to cut her off.
- **In-process streaming STT**: Loads a local **Parakeet 0.6B GGUF** directly inside the Rust shell via `transcribe-cpp` and streams audio while you hold the key—releasing only finalizes the tail.
- **Built for small local LLMs**: Four-step `ToolLoopAgent` supporting both a lightweight plain-text `call <name> <input>` protocol and native function calling, plus optional **MCP servers** (HTTP, SSE, or stdio).
- **Styled voice replies**: Synthesizes replies and runs real-time browser DSP (`radioReply`: +2 semitones without speeding up, dual echo, 80 Hz tremolo) before playback.
- **Live League of Legends companion**: Automatically detects an open client on `127.0.0.1`, heckles kills, deaths, objectives, and match results while you are idle, and takes spoken lobby orders to queue, accept, ban, or pick champions.

## How a turn flows

```mermaid
flowchart LR
  HotKey["Alt+Space / Ctrl+Space\n(global hook)"] --> Mic["Rust Shell\ncpal + Parakeet GGUF\n(or HTTP STT)"]
  Mic -->|transcript| Turn["TypeScript Session\nToolLoopAgent (≤ 4 calls)"]
  Turn <-->|HTTP / Ollama| Brain["Local Chat LLM\n(2B–4B, e.g. Poodle)"]
  Turn <-->|MCP / loopback| Tools["MCP & League Tools\n(live match + LCU)"]
  Turn -->|reply text| TTS["TTS Endpoint\n(e.g. Kokoro HTTP)"]
  TTS -->|audio bytes| DSP["Web Audio DSP\nradioReply + playback"]
```

- **TypeScript** (`@caprice/core`, `@caprice/voice`, `@caprice/desktop`, `@caprice/league`) owns conversation state, tool execution, game followers, and audio DSP.
- **Rust** (`packages/desktop/src-tauri`, `packages/games/league/rust`) owns the system tray, global key hook, microphone capture, in-process Parakeet weights, credential storage, managed `ollama serve`, and loopback League requests.

## Model stack

Caprice hardcodes no host, port, or model path. Here is the setup she was built around and why (see [Models tried](docs/model-comparison.md) for the full comparison):

| Role            | Engine / Model                                                             | How it runs                                                         |
| --------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Brain / LLM** | Any OpenAI-compatible 2B–4B model (tested mainly with **Underdog Poodle**) | External HTTP endpoint or managed `ollama serve` child              |
| **STT**         | **Parakeet** (unified English 0.6B GGUF) or `http`                         | Loaded in-process in Rust via `transcribe-cpp` (streams while held) |
| **TTS**         | `http` (e.g. **Kokoro** server); `piper` & `kokoro` local slots reserved   | Rust POSTs text, browser applies `radioReply` DSP and plays audio   |

## Quick start

### Linux & macOS

```sh
scripts/install.sh --model-url http://your-brain/v1/chat/completions --model your-model
bun run dev
```

### Windows

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 --model-url http://your-brain/v1/chat/completions --model your-model
bun run dev
```

<details>
<summary>Install details, Windows releases, and RHEL/Rocky/AlmaLinux notes</summary>

- Both install scripts write `config.json` to your app data directory (`~/.local/share/caprice` on Linux, `~/Library/Application Support/caprice` on macOS, `%LOCALAPPDATA%\caprice` on Windows). Local models live in the `models/` subfolder.
- `bun run dev` fills unset `CAPRICE_*` variables from `config.json` and compiles the Rust shell on first launch. On Windows, `scripts\install.ps1` installs Visual C++ build tools and `bun run dev` adds `%USERPROFILE%\.cargo\bin` to `PATH`.
- Pushing a `v1.2.3` tag publishes unsigned `Caprice_1.2.3_x64-setup.exe` (per-user) and `Caprice_1.2.3_x64_en-US.msi` (per-machine) installers on GitHub Releases.
- On Rocky Linux 9, RHEL 9, and AlmaLinux 9 (which ship WebKitGTK 4.0 while Tauri links 4.1), `scripts/install.sh` sets up a Fedora `caprice` distrobox container and `bun run dev` enters it automatically.

</details>

## Controls

| Action                  | How                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Talk**                | Hold `Alt+Space` or `Ctrl+Space` (configurable in Settings), speak, and release. In `vad` mode, 800 ms of silence ends the utterance automatically. |
| **Interrupt / Cancel**  | Press `Escape` or choose **Stop** from the tray menu to abort capture, the LLM request, synthesis, and playback.                                    |
| **Configure**           | Open **Settings** from the system tray icon to change endpoints, local model folder, talk chord, recording mode, and enabled games.                 |
| **League lobby orders** | Say things like queue, cancel, accept, ban, or pick—Caprice drives the local client and tracks follow-up lobby steps automatically.                 |

The last 20 conversation lines persist in `localStorage` across launches without putting a transcript box on screen.

## Configuration

Set via the install script, the tray **Settings** window, or environment variables:

| Variable                                                     | Purpose                                                                                                                      |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `CAPRICE_MODEL_URL`, `CAPRICE_MODEL`                         | Chat completions endpoint and model name (required)                                                                          |
| `CAPRICE_MODEL_API_KEY`                                      | Optional bearer token                                                                                                        |
| `CAPRICE_MODEL_PROTOCOL`                                     | `text` (default single-line `call` convention) or `native` (function tools)                                                  |
| `CAPRICE_MODEL_RUNTIME`                                      | `external` (default) or `ollama` (with `CAPRICE_MODEL_EXECUTABLE`)                                                           |
| `CAPRICE_STT_ENGINE`, `CAPRICE_STT_MODEL`                    | `parakeet` (default, path to GGUF) or `http` (with `CAPRICE_STT_URL`)                                                        |
| `CAPRICE_TTS_ENGINE`, `CAPRICE_TTS_URL`, `CAPRICE_TTS_MODEL` | `http` (default), optional `CAPRICE_TTS_VOICE` & `CAPRICE_TTS_API_KEY` (`piper`/`kokoro` selectable, not yet loaded locally) |
| `CAPRICE_MCP`                                                | Optional JSON list of MCP servers (HTTP, SSE, or stdio)                                                                      |

## Documentation

- [Architecture & explicit state machines](docs/architecture.md) — package boundaries, Rust/TS split, and the full state machine catalog
- [Models & orchestration](docs/models-and-orchestration.md) — process-boundary, sequence, follower, and state diagrams
- [Models tried](docs/model-comparison.md) — comparison of Poodle, Bark → Parakeet, and Woof → Kokoro
- [Technical directions](docs/technical-directions/) — concise decision records
- [Workspace guide](AGENTS.md) — commands, layout, and contributor rules
- [Character guide](CAPRI.md) — voice and boundaries
- [Milestones](MILESTONES.md) — roadmap
