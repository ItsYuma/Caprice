import {
  fail,
  postJson,
  tryCatch,
  type ModelEnv,
  type Session,
  type ShellModelPayload,
  type TranscriptEvent,
} from "@caprice/core";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import skill from "../../../skills/capri/SKILL.md?raw";
import hostSkill from "../../../skills/host/SKILL.md?raw";

import { openCaprice, type CapriceDeps } from "./compose.ts";
import {
  hasEnabledGames,
  readDetectedIds,
  readEnabledGamesFromValue,
} from "./gameFlags.ts";
import { listenAndSay, type TurnPace } from "./host.ts";
import type { Integration } from "./integration.ts";
import { openMatchRemarks, type MatchRemarks } from "./matchRemarks.ts";
import { paceListener, type PaceName, type PaceNote } from "./pace.ts";
import { stopPlayback } from "./playback.ts";
import { playing, type Playing } from "./playing.ts";
import { isError, isString } from "./json.ts";
import { postModel } from "./postChat.ts";
import { bindShellTalk } from "./shellTalk.ts";
import {
  bindCancel,
  bindTalk,
  holdToTalk,
  type TalkHold,
  type TalkPhase,
} from "./talk.ts";
import { readThread, threadStore, writeThread } from "./thread.ts";
import { windowVoice, type WindowVoice } from "./windowVoice.ts";

export type CapriceSession = {
  problem: string;
  hold: TalkHold | undefined;
  talkPhase: TalkPhase;
  hint: string;
  step: PaceName | "";
};

type AppSessionState =
  | { readonly status: "loading" }
  | { readonly status: "misconfigured"; readonly message: string }
  | {
      readonly status: "ready";
      readonly session: Session;
      readonly games: Playing;
      readonly followers: AbortController;
      readonly remarks: MatchRemarks;
      readonly closeMcp: () => Promise<void>;
    };

type TurnSlotState =
  | { readonly status: "idle" }
  | { readonly status: "active"; readonly controller: AbortController };

type LifecycleState = "mounted" | "disposed";

type ShellStops = {
  stopTalk: () => void;
  stopSettings: () => void;
};

export function useSession(): CapriceSession {
  const voice = useVoice();
  const [problem, setProblem] = useState("loading");
  const [hold, setHold] = useState<TalkHold | undefined>(undefined);
  const [talkPhase, setTalkPhase] = useState<TalkPhase>("idle");
  const [step, setStep] = useState<PaceName | "">("");

  const note = useRef<PaceNote>({
    begin() {},
    end() {},
  });

  note.current = {
    begin(name) {
      setStep(name);
    },
    end(name) {
      setStep((current) => (current === name ? "" : current));
    },
  };

  useEffect(() => {
    let life: LifecycleState = "mounted";
    let startup: AppSessionState = { status: "loading" };
    let phase: TalkPhase = "idle";
    let turn: TurnSlotState = { status: "idle" };
    let ticket = 0;

    const listener = paceListener(voice.listener, note, readClock);

    const pace: TurnPace = {
      note: note.current,
      now: readClock,
      watchVoice: voice.watchVoice,
    };

    const host = {
      session: () => (startup.status === "ready" ? startup.session : undefined),
      speaker: voice.speaker,
      idle: () => phase === "idle",
    };

    const interrupt = () => {
      if (startup.status !== "ready") {
        return;
      }

      startup.remarks.stop();
      startup.session.cancel();
    };

    const stopTurn = () => {
      interrupt();
      listener.cancel();

      if (turn.status === "active") {
        turn.controller.abort();
        turn = { status: "idle" };
      }

      stopPlayback();
    };

    const next = holdToTalk(
      listener,
      async () => {
        const current =
          startup.status === "ready" ? startup.session : undefined;

        setStep("");

        if (current === undefined) {
          if (startup.status === "loading") {
            setProblem("loading");
          }

          return;
        }

        const controller = new AbortController();

        turn = { status: "active", controller };

        const heard = await tryCatch(
          listenAndSay(
            current,
            listener,
            voice.speaker,
            controller.signal,
            {
              ...pace,
              note: note.current,
            },
            async (text) => {
              const hear =
                startup.status === "ready" ? startup.games.hear : undefined;

              if (hear === undefined) {
                return undefined;
              }

              return hear(text);
            },
          ),
          "the model request failed",
        );

        if (turn.status === "active" && turn.controller === controller) {
          turn = { status: "idle" };
        }

        const saved = remember(current);

        if (life === "disposed") {
          return;
        }

        if (!heard.ok) {
          setProblem(heard.error.message);

          return;
        }

        if (heard.value === undefined) {
          setProblem("didn't catch that");

          return;
        }

        if (!heard.value.ok) {
          setProblem(heard.value.error.message);

          return;
        }

        if (!saved.ok) {
          setProblem(saved.error.message);

          return;
        }

        setProblem("");
      },
      (nextPhase) => {
        phase = nextPhase;
        setTalkPhase(nextPhase);
      },
    );

    const talk: TalkHold = {
      phase: () => next.phase(),
      press() {
        interrupt();
        next.press();
      },
      pressNow() {
        if (next.phase() === "idle" || next.phase() === "armed") {
          interrupt();
        }

        next.pressNow();
      },
      release() {
        next.release();
      },
    };

    setHold(talk);

    const shell: ShellStops = {
      stopTalk() {},
      stopSettings() {},
    };

    if (voice.inShell) {
      void tryCatch(
        bindShellTalk(
          talk,
          stopTurn,
          async (name, run) => {
            const unlisten = await listen(name, () => {
              run();
            });

            return unlisten;
          },
          (accelerator) => invoke<void>("talk_arm", { accelerator }),
          (accelerator) => invoke<void>("talk_disarm", { accelerator }),
        ).then((stop) => {
          if (life === "disposed") {
            stop();

            return;
          }

          shell.stopTalk = stop;
        }),
        "the talk key is taken",
      );
    }

    const unbind = bindTalk(talk, window);

    const unbindCancel = bindCancel(window, stopTurn);

    const publish = async (loaded: Playing) => {
      const mine = ticket + 1;

      ticket = mine;

      const remembered =
        startup.status === "ready"
          ? startup.session.events().slice()
          : rememberedEvents();

      try {
        const opened = await openCaprice(
          browserDeps(remembered, voice.inShell, loaded.integrations),
        );

        if (life === "disposed" || mine !== ticket) {
          if (opened.status === "ready") {
            opened.session.cancel();
            void quietClose(opened.close);
          }

          return;
        }

        if (opened.status === "misconfigured") {
          noteFailure(opened.message);

          return;
        }

        const previous = startup;
        const followers = new AbortController();
        const remarks = openMatchRemarks(host, followers.signal);

        startup = {
          status: "ready",
          session: opened.session,
          closeMcp: opened.close,
          games: loaded,
          followers,
          remarks,
        };

        retire(previous);
        setProblem("");
        remarks.follow(loaded.remarks);
      } catch (caught) {
        if (life === "disposed" || mine !== ticket) {
          return;
        }

        noteFailure(caughtMessage(caught));
      }
    };

    const noteFailure = (message: string) => {
      if (startup.status !== "ready") {
        startup = { status: "misconfigured", message };
      }

      setProblem(message);
    };

    const loadPlaying = async () => {
      try {
        if (!voice.inShell) {
          await publish(
            playing({
              inShell: false,
              enabled: [],
              detected: [],
            }),
          );

          return;
        }

        const [detectedRaw, enabled] = await Promise.all([
          invokeText("games_detected"),
          enabledGames(),
        ]);

        if (life === "disposed") {
          return;
        }

        await publish(
          playing({
            inShell: true,
            detected: readDetectedIds(detectedRaw),
            enabled,
          }),
        );
      } catch (caught) {
        if (life === "disposed") {
          return;
        }

        noteFailure(caughtMessage(caught));
      }
    };

    void loadPlaying();

    if (voice.inShell) {
      void tryCatch(
        listen("caprice-settings", () => {
          void loadPlaying();
        }).then((unlisten) => {
          if (life === "disposed") {
            unlisten();

            return;
          }

          shell.stopSettings = unlisten;
        }),
        "settings did not load",
      );
    }

    return () => {
      life = "disposed";
      shell.stopSettings();
      shell.stopTalk();
      unbind();
      unbindCancel();
      listener.cancel();

      if (turn.status === "active") {
        turn.controller.abort();
        turn = { status: "idle" };
      }

      stopPlayback();
      retire(startup);
    };
  }, [voice]);

  return {
    problem,
    hold,
    talkPhase,
    hint: voice.hint,
    step,
  };
}

function retire(startup: AppSessionState): void {
  if (startup.status !== "ready") {
    return;
  }

  startup.followers.abort();
  startup.remarks.stop();
  startup.session.cancel();
  void quietClose(startup.closeMcp);
}

function caughtMessage(cause: unknown): string {
  if (isError(cause) && cause.message.length > 0) {
    return cause.message;
  }

  return "the model is not configured";
}

async function invokeText(command: string): Promise<string> {
  const result = await tryCatch(invoke<string>(command), "missing");

  if (!result.ok) {
    return "";
  }

  return result.value;
}

async function enabledGames(): Promise<readonly string[]> {
  const loaded = await tryCatch(
    invoke("settings_get"),
    "settings could not be read",
  );

  if (!loaded.ok) {
    return [];
  }

  const value = loaded.value;

  if (hasEnabledGames(value) || isString(value)) {
    return readEnabledGamesFromValue(value);
  }

  return [];
}

function quietClose(close: () => Promise<void>): Promise<void> {
  try {
    return close().then(
      () => undefined,
      () => undefined,
    );
  } catch {
    return Promise.resolve();
  }
}

function readClock(): number {
  return performance.now();
}

function useVoice(): WindowVoice {
  const voice = useRef<WindowVoice | undefined>(undefined);

  if (voice.current === undefined) {
    voice.current = windowVoice();
  }

  return voice.current;
}

function rememberedEvents(): TranscriptEvent[] {
  const store = threadStore();

  if (store === undefined) {
    return [];
  }

  return readThread(store);
}

function remember(current: Session) {
  const store = threadStore();

  if (store === undefined) {
    return fail<boolean>("couldn't save the conversation");
  }

  return writeThread(store, current.events());
}

function browserDeps(
  remembered: readonly TranscriptEvent[],
  inShell: boolean,
  integrations: readonly Integration[],
): CapriceDeps {
  return {
    voiceSkill: skill,
    hostSkill,
    env: modelEnv(),
    inShell,
    readShell: () => invoke<ShellModelPayload>("model_endpoint"),
    postShell: postModel,
    postBrowser: postJson,
    remembered,
    integrations,
  };
}

function modelEnv(): ModelEnv {
  return {
    CAPRICE_MODEL_URL: import.meta.env.CAPRICE_MODEL_URL,
    CAPRICE_MODEL: import.meta.env.CAPRICE_MODEL,
    CAPRICE_MODEL_API_KEY: import.meta.env.CAPRICE_MODEL_API_KEY,
    CAPRICE_MODEL_PROTOCOL: import.meta.env.CAPRICE_MODEL_PROTOCOL,
  };
}
