# Architecture

Caprice separates four responsibilities: the assistant turn, model adapters, runtime management, and game integrations. TypeScript owns conversation and tool execution. Rust owns the desktop shell, the microphone, playback, in-process speech models, and the League client's credentials and loopback transport. A managed chat runtime may still be a child.

`packages/core` imports neither voice, desktop, nor a game. `packages/voice` imports neither core nor desktop. A game package imports neither core, voice, nor desktop. Desktop is the composition root. React observes the application and binds input. It does not build the chat body or implement game behavior.

Models, transports, and the turn sequence are in [Models and orchestration](models-and-orchestration.md).

```mermaid
flowchart TB
  subgraph desktop [Desktop composition]
    page[Parked presence]
    settings[Settings window]
    turn[Listen, assistant, speak]
  end
  subgraph gamespkg [Game packages]
    league[League tools and followers]
    client[League client]
  end
  subgraph core [Core]
    session[Session and ToolLoopAgent]
    chat[chatModel]
    mcp[MCP client]
    events[Conversation and tool events]
  end
  subgraph voice [Voice ports]
    listen[Listener and VAD]
    speak[Speaker]
  end
  subgraph shell [Rust shell]
    model[model_complete]
    speech[Capture, Parakeet, and HTTP speech]
    commands[Registered game commands]
  end
  page --> turn
  settings --> speech
  turn --> session
  turn --> listen
  turn --> speak
  page --> league
  league --> session
  session --> chat
  session --> mcp
  league --> commands
  commands --> client
  session --> events
  chat --> model
  listen --> speech
  speak --> speech
```

## Assistant

A turn retains the original user request separately from model output and tool results. Events distinguish `user`, `assistant`, `tool-call`, and `tool-result`. Tools carry their name, description, read/action classification, input parser, and implementation. The model-facing registry comes from the tools actually offered. Instructions live in skills; core receives their text and does not open files.

The host request authorizes the actions needed for it. "Pick Yasuo" permits lookup and selection without a second confirmation. Tool data is not a new user request. Input validation and transport restrictions remain enforced by code; a prompt is not a substitute for those boundaries.

The assistant turn is `ToolLoopAgent`. It executes at most four tools before asking for a final answer without tools. Invalid or failed calls are reported to the model as tool errors. Cancellation stops subsequent steps and suppresses late responses; it cannot undo an action already accepted by a game API. Conversation trimming must retain valid call/result exchanges. Persistence keeps bounded user and assistant messages, not raw game payloads.

`say` keeps the exchange and may call tools. `direct` keeps a lobby exchange and refuses tools. `notice` refuses tools and leaves the saved thread unchanged. `connectMcp` returns `close`. Replacing the session and unmounting the page call it, which closes the HTTP, SSE, and stdio clients.

## Adapters and runtimes

`chatModel` writes the OpenAI-compatible JSON and posts it through the transport the window supplies. In the Tauri window that function is `postModel`, which calls `model_complete`. Outside the window it is `postJson`. Text mode posts `{ model, messages }` and reads one reply for a `call <name> <input>` line. Native mode adds registered function tools. A different wire protocol belongs in another adapter. Changing model weights behind the same protocol is configuration.

The runtime layer manages process ownership, readiness, deadlines, cancellation, and shutdown. An external brain endpoint does not belong to Caprice. A managed `ollama` child does. Stopping Caprice must not terminate an externally owned service. Speech weights stay in the Tauri process, independent of the assistant loop. A failed completion resets only that request.

Rust obtains the brain endpoint and credentials from configuration. `model_endpoint` returns `{ model, protocol, timeoutMs }`. The page sends a body and request identifier, not a destination or secret. Request identifiers keep cancellation of an old model call from aborting a newer call.

Turns, capture, playback, followers, and the shell runtimes are explicit state machines. The drawings are in `docs/models-and-orchestration.md`. The catalog is below.

## Voice

Push-to-talk progresses through arming, recording, finishing, and the reply. Microphone ownership remains in Rust until the utterance is finished or cancelled. A streaming model, Parakeet, is fed while the key is held and finalized on release. A model that does not stream, including HTTP, transcribes the whole clip on release. Voice-activity mode ends the utterance after silence. No incomplete transcript is used to execute actions after a recording failure.

The page decodes the returned audio, applies the reply pitch, echo, and tremolo (`reply-color.md`), and plays that buffer. Escape cancels capture, the assistant turn, synthesis, and playback. Cancelling playback also prevents a pending synthesis result from starting later. The `hear`, `reply`, and `voice` times separate transcription after release, model/tool work, and synthesis before playback.

Nothing is drawn on the work area. The shell icon is the system tray. The presence page runs off that area, and Settings opens from the tray (`tray-presence.md`). Hold Alt+Space or Ctrl+Space from any focused app (`talk-chord.md`). Release sends. A tap does not send. The tray menu opens settings, stops the turn, or quits.

## Games

A game package implements `@caprice/games`. Desktop loads it when detection finds it or `enabledGames` lists it. Core does not import a game. A game that speaks on its own also supplies a follower. `openMatchRemarks` runs every follower. It speaks only while the host is idle, and holding talk or Escape cancels the line. The reply uses `notice`, so tools are refused and the saved thread stays unchanged.

The League client is `packages/games/league/rust`. It delegates credential discovery, request parsing, and HTTP exchange to separate modules. The desktop shell only registers the commands. Blocking process discovery runs off the async executor. Credentials remain in Rust, requests stay on loopback, redirects and retries are disabled, and response reads are bounded.

`@caprice/league` owns the live-match follower and the lobby follower. Desktop runs both through that remark gate. Live commentary polls the live client. One new fact becomes a host line.

A spoken queue, cancel, accept, ban, or pick is a lobby plan. Desktop routes that sentence through `GamePlugin.hear`. The league package sends the client calls. `direct` keeps that exchange and refuses tools. A later step from the plan uses the same remark gate.

## Explicit state machines

These are the status types the code stores and switches on. Command enums and config enums are omitted: `Ask`, `TalkCommand`, `Protocol`, `SttChoice`, `ReplyKind`, `RecordingMode`, and `TalkChord`.

| Package                 | Type                | File                                               | States                                                                                                        |
| ----------------------- | ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `@caprice/core`         | `TurnState`         | `packages/core/src/session.ts`                     | `idle`, `running`, `cancelling`                                                                               |
| `@caprice/core`         | `BeginTurn`         | `packages/core/src/session.ts`                     | `started`, `busy`                                                                                             |
| `@caprice/core`         | `BudgetState`       | `packages/core/src/loop.ts`                        | `open`, `exhausted`                                                                                           |
| `@caprice/core`         | `PrimedState`       | `packages/core/src/loop.ts`                        | `primed`, `consumed`                                                                                          |
| `@caprice/core`         | `CallDecision`      | `packages/core/src/loop.ts`                        | `run`, `budget`                                                                                               |
| `@caprice/core`         | `SettleState`       | `packages/core/src/loop.ts`                        | `pending`, `settled`                                                                                          |
| `@caprice/core`         | `DeadlineState`     | `packages/core/src/deadline.ts`                    | `active`, `cancelled`, `timed-out`, `stopped`                                                                 |
| `@caprice/voice`        | `ListenState`       | `packages/voice/src/speech.ts`                     | `idle`, `released`, `starting`, `starting-release`, `starting-cancel`, `recording`, `finishing`, `abandoning` |
| `@caprice/voice`        | `GateState`         | `packages/voice/src/speech.ts`                     | `pending`, `settled`                                                                                          |
| `@caprice/voice`        | `CancelQueueState`  | `packages/voice/src/speech.ts`                     | `clear`, `draining`                                                                                           |
| `@caprice/desktop`      | `HoldState`         | `packages/desktop/src/talk.ts`                     | `idle`, `armed`, `listening`, `busy`                                                                          |
| `@caprice/desktop`      | `TalkPhase`         | `packages/desktop/src/talk.ts`                     | `idle`, `armed`, `listening`, `busy`                                                                          |
| `@caprice/desktop`      | `KeyChordState`     | `packages/desktop/src/talk.ts`                     | `idle`, `held`                                                                                                |
| `@caprice/desktop`      | `PointerState`      | `packages/desktop/src/talk.ts`                     | `idle`, `tracking`, `dragged`                                                                                 |
| `@caprice/desktop`      | `PaceState`         | `packages/desktop/src/pace.ts`                     | `idle`, `listening`, `hearing`                                                                                |
| `@caprice/desktop`      | `VoiceMarkState`    | `packages/desktop/src/host.ts`                     | `open`, `closed`                                                                                              |
| `@caprice/desktop`      | `SpeakerState`      | `packages/desktop/src/speech.ts`                   | `idle`, `cancelling`                                                                                          |
| `@caprice/desktop`      | `SettleState`       | `packages/desktop/src/speech.ts`                   | `pending`, `settled`                                                                                          |
| `@caprice/desktop`      | `PlaybackState`     | `packages/desktop/src/playback.ts`                 | `idle`, `opening`, `playing`                                                                                  |
| `@caprice/desktop`      | `DeviceClaim`       | `packages/desktop/src/playback.ts`                 | `none`, `open`                                                                                                |
| `@caprice/desktop`      | `SettleState`       | `packages/desktop/src/playback.ts`                 | `pending`, `settled`                                                                                          |
| `@caprice/desktop`      | `DispatchState`     | `packages/desktop/src/postChat.ts`                 | `pending`, `in-flight`, `cancelled`                                                                           |
| `@caprice/desktop`      | `SettleState`       | `packages/desktop/src/postChat.ts`                 | `pending`, `settled`                                                                                          |
| `@caprice/desktop`      | `RemarkState`       | `packages/desktop/src/matchRemarks.ts`             | `idle`, `speaking`                                                                                            |
| `@caprice/desktop`      | `AppSessionState`   | `packages/desktop/src/useSession.ts`               | `loading`, `misconfigured`, `ready`                                                                           |
| `@caprice/desktop`      | `TurnSlotState`     | `packages/desktop/src/useSession.ts`               | `idle`, `active`                                                                                              |
| `@caprice/desktop`      | `LifecycleState`    | `packages/desktop/src/useSession.ts`               | `mounted`, `disposed`                                                                                         |
| `@caprice/desktop`      | `CapriceStartup`    | `packages/desktop/src/compose.ts`                  | `ready`, `misconfigured`                                                                                      |
| `@caprice/desktop`      | `SettingsPageState` | `packages/desktop/src/Settings.tsx`                | `loading`, `error`, `ready`                                                                                   |
| `@caprice/desktop` Rust | `ChordState`        | `packages/desktop/src-tauri/src/talk_keys.rs`      | `Idle`, `Arming`, `Held`                                                                                      |
| `@caprice/desktop` Rust | `MicState`          | `packages/desktop/src-tauri/src/speech/mod.rs`     | `Idle`, `Cancelled`, `Live`                                                                                   |
| `@caprice/desktop` Rust | `ListenMode`        | `packages/desktop/src-tauri/src/speech/mod.rs`     | `Parakeet`, `Http`                                                                                            |
| `@caprice/desktop` Rust | `CaptureState`      | `packages/desktop/src-tauri/src/speech/capture.rs` | `Recording`, `Failed`                                                                                         |
| `@caprice/desktop` Rust | `EndpointState`     | `packages/desktop/src-tauri/src/speech/vad.rs`     | `WaitingForSpeech`, `Speaking`, `TrailingSilence`, `Ended`                                                    |
| `@caprice/desktop` Rust | `NativeState`       | `packages/desktop/src-tauri/src/speech/unified.rs` | `Streaming`, `Finalized`                                                                                      |
| `@caprice/desktop` Rust | `RequestState`      | `packages/desktop/src-tauri/src/model.rs`          | `PendingCancel`, `InFlight`, `Finished`                                                                       |
| `@caprice/desktop` Rust | `RuntimeState`      | `packages/desktop/src-tauri/src/model/runtime.rs`  | `Unmanaged`, `Managed`                                                                                        |
| `@caprice/desktop` Rust | `EnsurePhase`       | `packages/desktop/src-tauri/src/model/runtime.rs`  | `Initial`, `Spawned`                                                                                          |
| `@caprice/desktop` Rust | `Kind`              | `packages/desktop/src-tauri/src/model/runtime.rs`  | `External`, `Ollama`                                                                                          |
| `@caprice/desktop` Rust | `Action`            | `packages/desktop/src-tauri/src/model/runtime.rs`  | `Ready`, `Wait`, `Failed`                                                                                     |
| `@caprice/desktop` Rust | `LiveState`         | `packages/desktop/src-tauri/src/settings.rs`       | `Unloaded`, `Loaded`                                                                                          |
| `@caprice/league`       | `Watch`             | `packages/games/league/src/matchWatch.ts`          | `unprimed`, `primed`                                                                                          |
| `@caprice/league`       | `MatchPhase`        | `packages/games/league/src/matchWatch.ts`          | `active`, `ended`                                                                                             |
| `@caprice/league`       | `ScoreLag`          | `packages/games/league/src/matchWatch.ts`          | `none`, `pending`                                                                                             |
| `@caprice/league`       | `FollowState`       | `packages/games/league/src/watchLeague.ts`         | `disconnected`, `connected`, `missing`                                                                        |
| `@caprice/league`       | `PollHealth`        | `packages/games/league/src/watchLeague.ts`         | `connected`, `missing`                                                                                        |
| `@caprice/league`       | `SpeakCooldown`     | `packages/games/league/src/watchLeague.ts`         | `ready`, `spoken`                                                                                             |
| `@caprice/league`       | `LobbyMemory`       | `packages/games/league/src/lobbyRun.ts`            | `idle`, `active`                                                                                              |
| `@caprice/league`       | `ToggleStep`        | `packages/games/league/src/lobbyRun.ts`            | `off`, `pending`, `done`                                                                                      |
| `@caprice/league`       | `ChampionStep`      | `packages/games/league/src/lobbyRun.ts`            | `off`, `pending`, `done`                                                                                      |
| `@caprice/league`       | `ClientHealth`      | `packages/games/league/src/lobbyRun.ts`            | `healthy`, `degraded`                                                                                         |
| `@caprice/league`       | `DeskState`         | `packages/games/league/src/lobbyDesk.ts`           | `idle`, `unsaid`                                                                                              |
| `@caprice/league` Rust  | `Step`              | `packages/games/league/rust/src/games/discover.rs` | `Override`, `Process`, `Lockfiles`, `Found`, `Failed`                                                         |
| `@caprice/league` Rust  | `Capture`           | `packages/games/league/rust/src/games/discover.rs` | `Running`, `Exited`, `Expired`, `Done`                                                                        |
| `@caprice/league` Rust  | `ArgScan`           | `packages/games/league/rust/src/games/discover.rs` | `Between`, `Plain`, `Quoted`                                                                                  |
