# Caprice

> "Hey, little baby. Wake up. Your computer has a girl in it now."

Caprice is an all-in-one local virtual assistant inspired by Capri from _Cyberpunk: Edgerunners 2_. She runs in the system tray, listens on a global shortcut, speaks back, calls computer tools, and reads or drives an open League of Legends client.

The prompts and the four-call turn loop target small local chat models at 2B and 4B parameters. You can choose a plain-text `call <name> <input>` line or native function calls. This repository focuses on package architecture, process boundaries, and feature design rather than polished implementation quality.

## Install and run

On Linux and macOS, write `config.json` and start the app:

```sh
scripts/install.sh --model-url http://your-brain/v1/chat/completions --model your-model
bun run dev
```

On Windows, run `scripts\install.ps1` with the same flags:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 --model-url http://your-brain/v1/chat/completions --model your-model
bun run dev
```

`scripts\install.ps1` installs the Visual C++ build tools. `bun run dev` puts `%USERPROFILE%\.cargo\bin` on `PATH`. Both install scripts write `config.json` in your data directory. That directory is `~/.local/share/caprice` on Linux, `~/Library/Application Support/caprice` on macOS, and `%LOCALAPPDATA%\caprice` on Windows. Models live in that directory's `models` folder. `bun run dev` loads unset environment variables from `config.json`. The first launch compiles the Rust shell. `--voice` is an optional HTTP voice.

A tag `v1.2.3` publishes `Caprice_1.2.3_x64-setup.exe` and `Caprice_1.2.3_x64_en-US.msi` on that GitHub release. The setup installs for the current user. The MSI installs for the machine. Neither file is signed. Settings writes the same `config.json`. The packages do not include a model endpoint.

Rocky Linux 9, RHEL 9, and AlmaLinux 9 ship WebKitGTK 4.0, while the window links WebKitGTK 4.1. On those distributions, `scripts/install.sh` creates a Fedora container named `caprice` and `bun run dev` enters that container.

## Talk and play

Caprice keeps the presence window off the work area and puts an icon in the system tray. The tray menu is Settings, Stop, and Quit. Hold Alt+Space or Ctrl+Space from any app to record, then release to send. Press Escape or choose Stop to end the current turn. The app keeps the last 20 lines in `localStorage` across launches and shows no transcript on screen.

When League of Legends is open on the same machine, Caprice reads `/liveclientdata/allgamedata` and comments on kills, deaths, objectives, and match results while you are idle. You can also speak lobby commands to queue, cancel, accept a ready check, ban, or pick a champion.

## Configuration

Caprice hardcodes no host, port, or model path. Set `CAPRICE_MODEL_URL` and `CAPRICE_MODEL` before launch, or save them with the install script. Configure these environment variables to choose your chat and speech backends:

- `CAPRICE_MODEL_URL` and `CAPRICE_MODEL` set the chat completions URL and the model name. `CAPRICE_MODEL_PROTOCOL` selects `text` by default for the single-line `call` convention, or `native` for registered function tools.
- `CAPRICE_STT_ENGINE` and `CAPRICE_STT_MODEL` select speech input. An empty engine or `parakeet` streams a Parakeet GGUF while you hold the talk chord. `http` posts the whole clip on release and needs `CAPRICE_STT_URL`. `bark`, `bark-stream`, and `onnx` are retired.
- `CAPRICE_TTS_ENGINE` selects spoken replies. An empty engine or `http` posts to `CAPRICE_TTS_URL` with `CAPRICE_TTS_MODEL`. `piper` and `kokoro` can be selected and are not loaded yet.

The tray opens Settings for the model directory, the provider, and the talk chord.

## Documentation

Read the project documents for rules, architecture, and roadmap details:

- [Workspace rules, commands, and environment variables](AGENTS.md)
- [Package boundaries and turn architecture](docs/architecture.md)
- [Technical direction notes](docs/technical-directions/)
- [Character voice and boundaries](CAPRI.md)
- [Milestone order](MILESTONES.md)
