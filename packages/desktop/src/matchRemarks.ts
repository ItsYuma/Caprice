import type { Session } from "@caprice/core";
import type { GameFollow, GameSpeak } from "@caprice/games";
import type { Speaker } from "@caprice/voice";

import { remarkAndSpeak } from "./host.ts";

export type RemarkHost = {
  session: () => Session | undefined;
  speaker: Speaker;
  idle: () => boolean;
};

export type RemarkSpeak = GameSpeak;

export type RemarkFollow = GameFollow;

export type MatchRemarks = {
  stop: () => void;
  follow: (followers: readonly RemarkFollow[]) => void;
};

type RemarkState =
  | { readonly status: "idle" }
  | { readonly status: "speaking"; readonly controller: AbortController };

export function openMatchRemarks(
  host: RemarkHost,
  signal: AbortSignal,
): MatchRemarks {
  let state: RemarkState = { status: "idle" };

  const speak: RemarkSpeak = async (cue, fallback) => {
    switch (state.status) {
      case "speaking":
        return false;
      case "idle":
        break;
      default:
        return assertNever(state);
    }

    const current = host.session();

    if (current === undefined || !host.idle()) {
      return false;
    }

    const controller = new AbortController();

    state = { status: "speaking", controller };

    try {
      return await remarkAndSpeak(
        current,
        host.speaker,
        cue,
        fallback,
        controller.signal,
      );
    } finally {
      releaseLine(controller);
    }
  };

  const releaseLine = (controller: AbortController) => {
    switch (state.status) {
      case "speaking":
        if (state.controller === controller) {
          state = { status: "idle" };
        }

        return;
      case "idle":
        return;
      default:
        assertNever(state);
    }
  };

  return {
    stop() {
      switch (state.status) {
        case "idle":
          return;
        case "speaking":
          state.controller.abort();
          state = { status: "idle" };

          return;
        default:
          assertNever(state);
      }
    },
    follow(followers) {
      for (const follower of followers) {
        void follower(speak, signal);
      }
    },
  };
}

function assertNever(state: never): never {
  throw new Error(`unexpected remark state ${String(state)}`);
}
