# Models tried

A short comparison of the models tried for Caprice's three model roles and why each choice landed where it did. For runtime wiring and process boundaries, see `docs/models-and-orchestration.md`.

| Role        | Tried first     | Current direction       | Why                                                                                   | Status in Caprice                                                         |
| ----------- | --------------- | ----------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Brain / LLM | Underdog Poodle | Underdog Poodle         | Main local chat model used for voice replies and tool calls                           | Runs over configured HTTP endpoint (`external` or managed `ollama serve`) |
| STT         | Underdog Bark   | Parakeet (0.6B EN GGUF) | Bark did not fit streaming push-to-talk; Parakeet streams audio while the key is held | Parakeet loaded in-process via `transcribe-cpp`; `bark` retired           |
| TTS         | Underdog Woof   | Kokoro                  | Woof running on CPU was too slow for responsive spoken replies; Kokoro is much faster | `woof` retired; used via `http` TTS today (`kokoro` local loader pending) |

## Brain / LLM

- **Underdog Poodle**: Main model used for Caprice's persona, tool calls (`text` or `native` protocol), and short live-match remarks. Caprice stays endpoint-agnostic (`CAPRICE_MODEL_URL` + `CAPRICE_MODEL`) so Poodle can be served externally or via a managed `ollama serve` child without hardcoding model names.

## STT (Speech-to-Text)

- **Underdog Bark** _(retired)_: Initial local STT choice. Because it required waiting on the full clip after release (and carried extra runtime complexity), turn latency after releasing the talk chord was too high.
- **Parakeet** _(current default)_: Unified English 0.6B `.gguf` loaded directly in the Tauri Rust process through `transcribe-cpp`. It supports buffered streaming while the talk chord is held, so releasing the key only has to finalize the tail.

## TTS (Text-to-Speech)

- **Underdog Woof** _(retired)_: Initial local TTS choice (previously run as a Python child). On CPU, synthesis was too slow to keep spoken replies feeling snappy.
- **Kokoro** _(current direction)_: Chosen to replace Woof for much faster synthesis. Today Caprice talks to TTS over `CAPRICE_TTS_ENGINE=http` (and applies voice coloration in the browser via `radioReply`); `kokoro` is recognized in settings and model discovery, with native in-process loading not wired yet.
