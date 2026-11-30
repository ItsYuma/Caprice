import type { GameFollow } from "@caprice/games";

import { parseLiveMatch, type LiveMatch } from "./liveMatch.ts";
import { remarkCue, remarkFallback } from "./matchLine.ts";
import {
  freshWatch,
  isInMatch,
  markNoted,
  stepWatch,
  type Remark,
  type Watch,
} from "./matchWatch.ts";

export const liveMatchPath = "/liveclientdata/allgamedata";

export const matchPollMs = 1100;

export const matchIdlePollMs = 3000;

export const matchMissLimit = 4;

export const remarkGapMs = 12_000;

export const urgentGapMs = 4_000;

export type PollHealth =
  | { readonly status: "connected" }
  | { readonly status: "missing"; readonly misses: number };

type SpeakCooldown =
  | { readonly status: "ready" }
  | { readonly status: "spoken"; readonly at: number };

export type FollowState =
  | { readonly status: "disconnected" }
  | {
      readonly status: "connected";
      readonly watch: Watch;
      readonly cooldown: SpeakCooldown;
      readonly health: Extract<PollHealth, { readonly status: "connected" }>;
    }
  | {
      readonly status: "missing";
      readonly watch: Watch;
      readonly cooldown: SpeakCooldown;
      readonly health: Extract<PollHealth, { readonly status: "missing" }>;
    };

export function followLeague(read: () => Promise<string>): GameFollow {
  return (speak, signal) =>
    followMatch(read, speak, signal, abortableSleep, () => Date.now());
}

export async function followMatch(
  read: () => Promise<string>,
  speak: (cue: string, fallback: string) => Promise<boolean>,
  signal: AbortSignal,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>,
  now: () => number,
): Promise<void> {
  let state: FollowState = {
    status: "connected",
    watch: freshWatch(),
    cooldown: { status: "ready" },
    health: { status: "connected" },
  };

  while (!signal.aborted) {
    const match = await readMatch(read);

    if (signal.aborted) {
      return;
    }

    if (match === undefined) {
      state = missPoll(state);
    } else {
      state = await succeedPoll(state, match, speak, now);
    }

    if (signal.aborted) {
      return;
    }

    await sleep(pollInterval(state), signal);
  }
}

function missPoll(state: FollowState): FollowState {
  if (state.status === "disconnected") {
    return state;
  }

  const misses = state.status === "missing" ? state.health.misses + 1 : 1;

  if (misses >= matchMissLimit) {
    return { status: "disconnected" };
  }

  return {
    status: "missing",
    watch: state.watch,
    cooldown: state.cooldown,
    health: { status: "missing", misses },
  };
}

async function succeedPoll(
  state: FollowState,
  match: LiveMatch,
  speak: (cue: string, fallback: string) => Promise<boolean>,
  now: () => number,
): Promise<FollowState> {
  const watch = state.status === "disconnected" ? freshWatch() : state.watch;
  const cooldown = state.status === "disconnected" ? ready() : state.cooldown;

  const stepped = stepWatch(watch, match);

  if (stepped.remark === undefined || !due(stepped.remark, cooldown, now())) {
    return connected(stepped.watch, cooldown);
  }

  const said = await sayRemark(stepped.watch, match, stepped.remark, speak);

  if (!said.spoken) {
    return connected(said.watch, cooldown);
  }

  return remarkSpoken(said.watch, now());
}

function ready(): SpeakCooldown {
  return { status: "ready" };
}

function remarkSpoken(watch: Watch, at: number): FollowState {
  return connected(watch, { status: "spoken", at });
}

function connected(watch: Watch, cooldown: SpeakCooldown): FollowState {
  return {
    status: "connected",
    watch,
    cooldown,
    health: { status: "connected" },
  };
}

function pollInterval(state: FollowState): number {
  if (state.status !== "disconnected" && isInMatch(state.watch)) {
    return matchPollMs;
  }

  return matchIdlePollMs;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();

      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }

      signal.removeEventListener("abort", finish);
      resolve();
    };

    timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

async function readMatch(
  read: () => Promise<string>,
): Promise<LiveMatch | undefined> {
  try {
    return parseLiveMatch(await read());
  } catch {
    return undefined;
  }
}

function due(remark: Remark, cooldown: SpeakCooldown, now: number): boolean {
  if (cooldown.status === "ready" || remark.kind === "ended") {
    return true;
  }

  const gap =
    remark.kind === "death" || remark.kind === "multikill"
      ? urgentGapMs
      : remarkGapMs;

  return now - cooldown.at >= gap;
}

async function sayRemark(
  watch: Watch,
  match: LiveMatch,
  remark: Remark,
  speak: (cue: string, fallback: string) => Promise<boolean>,
): Promise<{ watch: Watch; spoken: boolean }> {
  try {
    const said = await speak(remarkCue(match, remark), remarkFallback(remark));

    if (!said) {
      return { watch, spoken: false };
    }

    if (remark.kind === "player") {
      return { watch: markNoted(watch, remark.key), spoken: true };
    }

    return { watch, spoken: true };
  } catch {
    return { watch, spoken: false };
  }
}
