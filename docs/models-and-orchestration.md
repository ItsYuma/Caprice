# Models and orchestration

Package boundaries live in `docs/architecture.md`. This page is which models run, on which side of the process boundary, and how one spoken turn and the game followers move through them.

## Models loaded and used

Chat credentials stay in the Tauri process. The page sends a JSON body and a request id. `model_endpoint` returns `{ model, protocol, timeoutMs }`. Speech weights for Parakeet stay in that same process. HTTP speech and the chat completion are ordinary POSTs. The browser colors the spoken samples after the bytes come back.

```mermaid
flowchart LR
  subgraph browser [Browser page]
    listen[listenAndSay]
    model[chatModel]
    dsp[radioReply]
    presence[Presence]
    mcpclient[MCP tools]
  end
  subgraph tauri [Tauri Rust process]
    capture[cpal and Feeder]
    parakeet[UnifiedEngine]
    clip[HTTP STT clip]
    bridge[speech and model commands]
    brain[Brain]
  end
  subgraph remote [Local or remote HTTP]
    llm[Chat LLM]
    stt[STT server]
    tts[TTS server]
    ollama[ollama serve]
  end
  subgraph mcps [MCP servers]
    servers[HTTP SSE or stdio]
  end
  capture --> parakeet
  capture --> clip
  parakeet -->|transcript| listen
  clip -->|wav POST| stt
  stt -->|text| clip
  clip -->|transcript| listen
  listen --> model
  model -->|body and request id| bridge
  model -->|postJson| llm
  bridge --> brain
  brain -->|ollama runtime| ollama
  bridge -->|completion POST| llm
  bridge -->|speech_speak| tts
  tts -->|base64 audio| dsp
  dsp --> presence
  servers --> mcpclient
  mcpclient --> model
```

| Role          | Where it runs                                    | Boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat LLM      | External HTTP, or a managed `ollama serve` child | `CAPRICE_MODEL_URL`, `CAPRICE_MODEL`, optional `CAPRICE_MODEL_API_KEY`. Aimed at local 2B and 4B models. `chatModel` writes the OpenAI-compatible JSON. Empty `CAPRICE_MODEL_PROTOCOL` or `text` posts `{ model, messages }` and reads a whole-reply `call <name> <input>` line. `native` adds function `tools` with a string `input`. Empty `CAPRICE_MODEL_RUNTIME` or `external` does not own the process. `ollama` requires `CAPRICE_MODEL_EXECUTABLE`, spawns `ollama serve`, and probes `GET {origin}/api/tags`. `Brain` stops that child on exit, on a switch to `external`, and when the endpoint or executable changes. It does not download weights. Inside Tauri the page calls `model_complete` and `model_cancel`. Outside Tauri, `postJson` posts to the configured URL. |
| STT, Parakeet | Tauri Rust process. Default                      | Empty `CAPRICE_STT_ENGINE` or `parakeet`, with `CAPRICE_STT_MODEL`. `load_at` loads one `.gguf` through `transcribe-cpp` and requires the Parakeet buffered-stream extension. The rejection names it unified English 0.6B. `UnifiedEngine` serves that model on the `parakeet` thread with a 16 MiB stack. A directory with one `.gguf` uses that file. Several files use the one name containing `Q8_0`, and any other mix is refused. `cpal` opens the default microphone and averages channels to mono. `Feeder` resamples to 16 kHz and streams into the buffered decoder: `LEFT_MS` 5600, `CHUNK_MS` 80, `RIGHT_MS` 80. `speech_listen_stop` finalizes and returns the text.                                                                                                     |
| STT, HTTP     | Rust capture, remote POST                        | `CAPRICE_STT_ENGINE=http` with `CAPRICE_STT_URL` and `CAPRICE_STT_MODEL`. The utterance stays in Rust until release. `post_clip` resamples to 16 kHz mono, writes 16-bit PCM WAV, base64-encodes `{ model, input }`, and POSTs that body.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| TTS, HTTP     | Rust POST, browser DSP                           | Empty `CAPRICE_TTS_ENGINE` or `http`. `speech_speak` POSTs `{ model, input }` to `CAPRICE_TTS_URL`, adds `voice` when `CAPRICE_TTS_VOICE` is set, and adds `Authorization: Bearer` when `CAPRICE_TTS_API_KEY` is set. The command returns base64 audio. `playSpeech` decodes it and `radioReply` raises the voice 2 semitones, mixes echoes at 40 ms and 80 ms at -10 dB and -16 dB, then applies an 80 Hz sine tremolo at 15% wet. `Presence` paints from those playback frames. `piper` and `kokoro` can be selected. Synthesis returns that the family is not loaded yet.                                                                                                                                                                                                          |
| MCP tools     | Page, via `@ai-sdk/mcp`                          | Optional `CAPRICE_MCP` JSON list of HTTP, SSE, or stdio servers. `connectMcp` adapts each tool into a `Tool` with `kind: "action"`. A server that is down fails the connection. `close` runs when a new session replaces the old one, including a settings reload, and when the page unmounts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### Discovery and retired engines

`models_list` walks the app data `models` directory, or the directory chosen in settings. `bytes`, `languages`, and `note` are what a settings row shows.

| Found                                                                   | Family     | Role  | Loadable | Streaming | Status                            |
| ----------------------------------------------------------------------- | ---------- | ----- | -------- | --------- | --------------------------------- |
| `.gguf` whose name contains `parakeet`                                  | `parakeet` | `stt` | yes      | yes       | Loaded by the Parakeet path above |
| Any other `.gguf`                                                       | `gguf`     | `stt` | no       | no        | Discovered, not loaded            |
| Directory with `config.json`, `tokenizer.json`, and `model.safetensors` | `bark`     | `stt` | no       | no        | Discovered, not loaded            |
| Directory with an encoder `.onnx` and a decoder `.onnx`                 | `onnx`     | `stt` | no       | no        | Discovered, not loaded            |
| Any other `.onnx` file                                                  | `other`    | `stt` | no       | no        | Discovered, not loaded            |
| Path containing `piper`                                                 | `piper`    | `tts` | no       | no        | Selectable, not loaded yet        |
| Path containing `kokoro`                                                | `kokoro`   | `tts` | no       | no        | Selectable, not loaded yet        |

`CAPRICE_STT_ENGINE` values `bark`, `bark-stream`, and `onnx` are retired. `CAPRICE_TTS_ENGINE=woof` is retired. The install scripts do not download Bark or Woof.

## A spoken turn

The global chord is `handy-keys`. `ChordState` waits `TALK_HOLD` (200 ms) before it emits `talk-press`. A shorter hold emits nothing. `talk-release` follows a press that was emitted. `bindShellTalk` calls `pressNow` on that press, so the page does not wait `talkHoldDelay` again. `holdToTalk` then runs `listenAndSay`. Recording mode `vad` uses `Endpoint` on the same capture and emits `talk-release` after 800 ms under the energy gate, once speech has started. The default sensitivity is 40. Mode `hold` ignores that gate.

```mermaid
sequenceDiagram
  participant Keys as handy-keys
  participant Hold as holdToTalk
  participant Listen as captureListener
  participant Mic as Rust speech
  participant Turn as listenAndSay
  participant Desk as lobbyDesk
  participant Session as Session
  participant Loop as ToolLoopAgent
  participant Chat as chatModel
  participant Shell as model_complete
  participant Brain as Brain
  participant Speaker as shellSpeaker
  participant Play as playSpeech
  participant Box as Presence

  Keys->>Hold: talk-press after TALK_HOLD
  Hold->>Listen: pressNow
  Listen->>Mic: speech_listen_start
  Note over Mic: cpal plus Feeder, or HTTP buffer. vad may emit talk-release
  Keys->>Hold: talk-release
  Hold->>Listen: release
  Listen->>Mic: speech_listen_stop
  Mic-->>Turn: transcript
  alt lobby command
    Turn->>Desk: GamePlugin.hear
    Desk->>Desk: league_lcu
    Turn->>Session: direct
    Note over Session: tools refused, exchange saved
  else assistant turn
    Turn->>Session: say
    Session->>Loop: runLoop
    loop at most four tool calls
      Loop->>Chat: complete
      Chat->>Shell: postModel body
      Shell->>Brain: ensure
      Brain-->>Shell: ready
      Shell-->>Loop: completion
      Loop->>Loop: league_live, league_lcu, or MCP
    end
    Loop->>Chat: prose, tools refused
  end
  Session->>Speaker: speech_speak
  Speaker->>Play: audio bytes
  Play->>Play: radioReply
  Play-->>Box: playback frames
```

`listenAndSay` trims the transcript. An empty transcript ends the turn. `playing` passes `GamePlugin.hear`, which is `lobbyDesk.hear` when League is loaded. A queue, cancel, accept, ban, or pick returns a cue. `directAndSpeak` calls `session.direct`. That loop uses `LoopMode` `refused`, so tools are not offered, and the user line and her reply are saved. Any other sentence calls `session.say`.

`say` runs `ToolLoopAgent` through `runLoop` with `LoopMode` `say`. `BudgetState` counts tool executions. `toolTurnLimit` is 4. The fourth call leaves the budget `exhausted`, and the next completion is asked with tools refused. `chatModel` posts each completion through `postModel` inside Tauri. `model_complete` calls `Brain.ensure` before the POST. League tools and MCP tools run in that loop. The host line is the final prose.

`shellSpeaker` calls `speech_speak`. `voice` is closed when those bytes are ready. `playSpeech` then decodes, colors, and plays. `Presence` subscribes to the playback frames.

### Timing

`paceListener` and `sayAndSpeak` record three marks. The page shows the current one as the step.

| Mark    | Starts                                              | Ends                                                                                                |
| ------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `hear`  | `talk-release`, before `speech_listen_stop` returns | Transcript is ready. Parakeet time is the finalize after release. HTTP time is the whole-clip POST. |
| `reply` | `session.say` or `session.direct`                   | That call returns. Model time and tool time sit here.                                               |
| `voice` | `speaker.speak`                                     | Audio bytes are ready, before `radioReply` and playback.                                            |

### Cancellation

Escape (`bindCancel`) and tray Stop (`talk-cancel`) call `stopTurn`. That calls `remarks.stop()`, `session.cancel()`, `listener.cancel()` (`speech_cancel`), aborts the turn `AbortController`, and `stopPlayback()`. `session.cancel()` moves `TurnState` to `cancelling` and aborts its signal. `postModel` listens to that signal and calls `model_cancel` with the request id. A cancel that arrives first is stored as `RequestState` `PendingCancel`. An in-flight entry stays `InFlight` until `finish` stores `Finished`, and the flight's cancel watch ends the POST. The same abort makes `shellSpeaker` call `speech_reply_cancel`. `ReplyState` bumps its generation so a late synthesis result is dropped. `playSpeech` stops the buffer when its signal aborts.

A `talk-press` while `HoldState` is idle or armed calls `interrupt` before `pressNow`: `remarks.stop()` and `session.cancel()`. A remark that is speaking then takes the same synthesis and playback cancel. A hold that is already listening or busy ignores the new press. Release of a live listen is `speech_listen_stop`, not `speech_cancel`.

`speech_cancel` moves `MicState` from `Live` to `Cancelled` and bumps the listen generation, so a late stop returns `listening cancelled`.

## Followers and the remark gate

`@caprice/league` owns both followers. Desktop starts them from `openMatchRemarks` while the window is open. `followLeague` polls `127.0.0.1:2999` at `/liveclientdata/allgamedata` and steps a `Watch` into at most one `Remark`. `lobbyDesk.follow` polls the League client API, keeps `LobbyMemory` and `LobbyPlan`, and speaks one `LobbyFact`. The gate calls `session.notice` only while `TalkPhase` is idle. `notice` refuses tools and does not write the saved thread. `remarkAndSpeak` speaks the model line, or the fallback when that call fails.

```mermaid
flowchart TB
  subgraph live [followLeague]
    poll[Live Client Data poll]
    watch[Watch]
    remark[Remark]
  end
  subgraph lobby [lobbyDesk.follow]
    lcu[LCU poll]
    memory[LobbyMemory and LobbyPlan]
    fact[LobbyFact]
  end
  subgraph gate [openMatchRemarks]
    idle{host idle}
    notice[session.notice]
    speaker[shellSpeaker]
  end
  poll --> watch --> remark --> idle
  lcu --> memory --> fact --> idle
  idle -->|yes| notice --> speaker
  idle -->|no| wait[sleep and poll again]
  press[talk press or Escape] -.->|remarks.stop| notice
```

`talk-press` while idle, and Escape, abort the remark signal. The follower loops keep their own poll cadence. A dropped client is silence. The lobby command the host just spoke is the `direct` path above, not this gate. A later step from that plan is a `LobbyFact` through this gate.

## State machines

The full list is in `docs/architecture.md`. These three cover the microphone, the in-flight model call, and the managed chat runtime.

### Push-to-talk and the microphone

`ChordState` is the global hook. `HoldState` is the page. `ListenState` is `captureListener`. `MicState` is the Rust capture. `talk-press` is `Held` to `Listening`. `speech_listen_start` is `Starting` to `Live`. Release is `Busy` to `Finishing` to `MicIdle`.

```mermaid
stateDiagram-v2
  state ChordState {
    [*] --> ChordIdle
    ChordIdle --> Arming: press
    Arming --> Held: TALK_HOLD
    Arming --> ChordIdle: release
    Held --> ChordIdle: release
  }
  state HoldState {
    [*] --> HoldIdle
    HoldIdle --> Armed: press
    HoldIdle --> Listening: pressNow
    Armed --> Listening: delay elapsed
    Armed --> HoldIdle: release
    Listening --> Busy: release
    Busy --> HoldIdle: turn ends
  }
  state ListenState {
    [*] --> ListenIdle
    ListenIdle --> Starting: listen
    ListenIdle --> Released: release first
    Released --> StartingRelease: listen
    Starting --> Recording: begin ok
    Starting --> StartingRelease: release
    StartingRelease --> Finishing: begin ok
    Recording --> Finishing: release
    Finishing --> ListenIdle: transcript
    Starting --> StartingCancel: cancel
    StartingRelease --> StartingCancel: cancel
    Recording --> ListenIdle: cancel
    Finishing --> Abandoning: cancel
    Abandoning --> ListenIdle: capture cancel
    StartingCancel --> ListenIdle: begin ends
  }
  state MicState {
    [*] --> MicIdle
    MicIdle --> Live: speech_listen_start
    Cancelled --> Live: speech_listen_start
    Live --> MicIdle: speech_listen_stop
    Live --> Cancelled: speech_cancel
  }
  Held --> Listening: talk-press
  Listening --> Starting: listen
  Starting --> Live: speech_listen_start
  Busy --> Finishing: speech_listen_stop
  Finishing --> MicIdle: stop returns
```

`EndpointState` sits beside `MicState` in vad mode: `WaitingForSpeech`, `Speaking`, `TrailingSilence`, `Ended`. `Ended` emits `talk-release`. `NativeState` inside `UnifiedEngine` moves from `Streaming` to `Finalized` when the buffered window commits the whole utterance.

### Assistant turn and the model request

`TurnState` is one session call. `say`, `notice`, and `direct` all take it. A second call while it is `running` or `cancelling` returns `still working`. `BudgetState` is the tool count inside `runLoop`. `RequestState` is one `model_complete` id. A newer id does not share an older flight.

```mermaid
stateDiagram-v2
  state TurnState {
    [*] --> TurnIdle
    TurnIdle --> Running: say notice or direct
    Running --> Cancelling: session.cancel
    Running --> TurnIdle: finishTurn
    Cancelling --> TurnIdle: finishTurn
  }
  state BudgetState {
    [*] --> BudgetOpen
    BudgetOpen --> BudgetOpen: tool call under four
    BudgetOpen --> Exhausted: used reaches four
  }
  state RequestState {
    [*] --> InFlight: model_complete
    [*] --> PendingCancel: model_cancel first
    PendingCancel --> Finished: later complete
    InFlight --> Finished: finish
  }
```

`PrimedState` holds the completion `runLoop` starts before `ToolLoopAgent` asks for it. `DeadlineState` bounds that POST: `active`, then `cancelled`, `timed-out`, or `stopped`. `DispatchState` in `postModel` is `pending`, `in-flight`, or `cancelled` for the same request id.

### Managed model runtime

`RuntimeState` is whether this process owns `ollama serve`. `EnsurePhase` is one `Brain.ensure` attempt. `Kind` `external` stops an owned child and returns ready. `Kind` `ollama` keeps the child when the endpoint and executable still match and the process is alive. Otherwise it kills that child. A ready `GET /api/tags` returns ready. A child that exits after spawn, or a readiness deadline, fails the attempt. Shutdown and drop kill only a child `Brain` started.

```mermaid
stateDiagram-v2
  state RuntimeState {
    [*] --> Unmanaged
    Unmanaged --> Managed: ollama serve
    Managed --> Unmanaged: stop owned child
  }
  state EnsurePhase {
    [*] --> Initial
    Initial --> Spawned: launch or wait
  }
```
