# Caprice

> "Hey, little baby. Wake up. Your computer has a girl in it now."

Caprice is an all-in-one local virtual assistant inspired by Capri from _Cyberpunk: Edgerunners 2_. She runs in the system tray, listens on a global shortcut, speaks back, calls computer tools, and reads or drives an open League of Legends client.

The prompts and the four-call turn loop target small local chat models at 2B and 4B parameters. You can choose a plain-text `call <name> <input>` line or native function calls. This repository focuses on package architecture, process boundaries, and feature design rather than polished implementation quality.

## Install and run

On Linux and macOS, install the speech models, write `config.json`, and start the app:

```sh
scripts/install.sh --model-url http://your-brain/v1/chat/completions --model your-model
bun run dev
```

On Windows, run `scripts\install.ps1` with the same flags:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 --model-url http://your-brain/v1/chat/completions --model your-model
bun run dev
```

`scripts\install.ps1` ignores the Microsoft Store `python.exe` alias, installs Python 3.12 for the current user, and installs the Visual C++ build tools. `bun run dev` puts `%USERPROFILE%\.cargo\bin` on `PATH`.

A tag `v1.2.3` publishes `Caprice_1.2.3_x64-setup.exe` and `Caprice_1.2.3_x64_en-US.msi` on that GitHub release. The setup installs for the current user. The MSI installs for the machine. Neither file is signed. Settings writes the same `config.json`. The packages do not include a model endpoint.

Rocky Linux 9, RHEL 9, and AlmaLinux 9 ship WebKitGTK 4.0, while the window links WebKitGTK 4.1. On those distributions, `scripts/install.sh` creates a Fedora container named `caprice` and `bun run dev` enters that container.

Both install scripts download Underdog Woof and Underdog Bark, create a Python environment with `numpy`, and write `config.json` in your data directory. That directory is `~/.local/share/caprice` on Linux, `~/Library/Application Support/caprice` on macOS, and `%LOCALAPPDATA%\caprice` on Windows. `bun run dev` loads unset environment variables from `config.json`. The first launch compiles the Rust shell. Pass `--voice mira` to select Mira. An empty `--voice` or `juno` selects Juno.

## Talk and play

Caprice stays out of your work area and puts an icon in the system tray. Hold Alt+Space or Ctrl+Space from any app to record, then release to send. Press Escape or use the tray menu to stop the current turn. The app keeps the last 20 lines in `localStorage` across launches and shows no transcript on screen.

When League of Legends is open on the same machine, Caprice reads `/liveclientdata/allgamedata` and comments on kills, deaths, objectives, and match results while you are idle. You can also speak lobby commands to queue, cancel, accept a ready check, ban, or pick a champion.

## Configuration

Caprice hardcodes no host, port, or model path. Set `CAPRICE_MODEL_URL` and `CAPRICE_MODEL` before launch, or save them with the install script. Configure these environment variables to choose your chat and speech backends:

- `CAPRICE_MODEL_URL` and `CAPRICE_MODEL` set the chat completions URL and the model name. `CAPRICE_MODEL_PROTOCOL` selects `text` by default for the single-line `call` convention, or `native` for registered function tools.
- `CAPRICE_STT_ENGINE` and `CAPRICE_STT_MODEL` select the speech-to-text engine and weights. An empty engine or `bark` loads Underdog Bark 3.0 Pro from `config.json`, `tokenizer.json`, and `model.safetensors`, then transcribes on release. `bark-stream` streams that checkpoint while you hold the talk chord. `onnx` loads an int8 ONNX directory with an `encoder` file, a decoder file, `nemo128.onnx`, and `vocab.txt`. `parakeet` streams a Parakeet Unified English 0.6B GGUF while you hold the chord.
- `CAPRICE_TTS_ENGINE` selects spoken reply synthesis. An empty engine or `http` posts to `CAPRICE_TTS_URL` with `CAPRICE_TTS_MODEL`. `woof` starts a resident Python worker from `CAPRICE_TTS_WOOF` with `CAPRICE_PYTHON`, or `python3` when `CAPRICE_PYTHON` is empty.

Underdog Bark weights use the CC BY-NC 4.0 license. Commercial use is outside that license. Underdog Woof carries the credit line `Voice by Underdog Woof`.

## Documentation

Read the project documents for rules, architecture, and roadmap details:

- [Workspace rules, commands, and environment variables](AGENTS.md)
- [Package boundaries and turn architecture](docs/architecture.md)
- [Technical direction notes](docs/technical-directions/)
- [Character voice and boundaries](CAPRI.md)
- [Milestone order](MILESTONES.md)
