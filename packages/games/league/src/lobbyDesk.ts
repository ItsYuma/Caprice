import type { GameFollow } from "@caprice/games";

import { tryCatch } from "./result.ts";
import { abortableSleep } from "./watchLeague.ts";
import { parseLobby } from "./lobbyAsk.ts";
import { lobbyCue, lobbyFallback } from "./lobbyCue.ts";
import {
  emptyMemory,
  runLobby,
  applyAsk,
  type LobbyCall,
  type LobbyFact,
  type LobbyMemory,
} from "./lobbyRun.ts";

export const lobbyPollMs = 1100;

export const lobbyIdlePollMs = 3000;

export type LobbyRoute = {
  cue: string;
  fallback: string;
};

export type LobbyDesk = {
  hear: (text: string) => Promise<LobbyRoute | undefined>;
  follow: GameFollow;
};

type DeskState =
  | { readonly status: "idle"; readonly memory: LobbyMemory }
  | {
      readonly status: "unsaid";
      readonly memory: LobbyMemory;
      readonly fact: LobbyFact;
    };

const cancelPath = "DELETE /lol-lobby/v2/lobby/matchmaking/search";

export function openLobby(
  lcu: LobbyCall,
  sleep: (ms: number, signal: AbortSignal) => Promise<void> = abortableSleep,
): LobbyDesk {
  let desk: DeskState = { status: "idle", memory: emptyMemory() };
  let tail: Promise<void> = Promise.resolve();
  let wake = new AbortController();

  const kick = () => {
    const current = wake;
    wake = new AbortController();
    current.abort();
  };

  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run, run);
    tail = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  };

  const hear = async (text: string): Promise<LobbyRoute | undefined> => {
    const ask = parseLobby(text);

    if (ask === undefined) {
      return undefined;
    }

    const route = await exclusive(async () => {
      if (ask.cancel) {
        await tryCatch(lcu(cancelPath), "league client failed");
        desk = hearCancel(desk);
        const facts: LobbyFact[] = [{ kind: "cancelled" }];

        return {
          cue: lobbyCue(text, undefined, facts),
          fallback: lobbyFallback(undefined, facts),
        };
      }

      const earlier = heldFact(desk);
      const asked = applyAsk(desk.memory, ask);
      const stepped = await runLobby(asked, lcu);
      desk = hearAsked(stepped.memory);
      const facts = heardFacts(earlier, stepped.fact);

      return {
        cue: lobbyCue(text, stepped.snapshot, facts),
        fallback: lobbyFallback(stepped.snapshot, facts),
      };
    });

    kick();

    return route;
  };

  const follow: GameFollow = async (speak, signal) => {
    while (!signal.aborted) {
      const fact = await exclusive(async () => {
        if (desk.status === "unsaid") {
          return desk.fact;
        }

        if (desk.memory.status === "idle") {
          return undefined;
        }

        const stepped = await runLobby(desk.memory, lcu);
        desk = pollDesk(stepped.memory, stepped.fact);

        return stepped.fact;
      });

      if (signal.aborted) {
        return;
      }

      if (fact !== undefined) {
        const said = await speak(
          lobbyCue("", undefined, [fact]),
          lobbyFallback(undefined, [fact]),
        );

        if (said) {
          await exclusive(async () => {
            desk = markSpoken(desk, fact);
          });
        }
      }

      if (signal.aborted) {
        return;
      }

      const waiting = deskWaiting(desk);

      await sleepEither(
        waiting ? lobbyPollMs : lobbyIdlePollMs,
        signal,
        () => wake.signal,
        sleep,
      );
    }
  };

  return { hear, follow };
}

function hearCancel(desk: DeskState): DeskState {
  return {
    status: "idle",
    memory: { status: "idle", champions: desk.memory.champions },
  };
}

function hearAsked(memory: LobbyMemory): DeskState {
  return { status: "idle", memory };
}

function pollDesk(memory: LobbyMemory, fact: LobbyFact | undefined): DeskState {
  if (fact === undefined) {
    return { status: "idle", memory };
  }

  return { status: "unsaid", memory, fact };
}

function markSpoken(desk: DeskState, fact: LobbyFact): DeskState {
  if (desk.status === "unsaid" && desk.fact === fact) {
    return { status: "idle", memory: desk.memory };
  }

  return desk;
}

function heldFact(desk: DeskState): LobbyFact | undefined {
  if (desk.status === "unsaid") {
    return desk.fact;
  }

  return undefined;
}

function heardFacts(
  earlier: LobbyFact | undefined,
  fact: LobbyFact | undefined,
): LobbyFact[] {
  const facts: LobbyFact[] = [];

  if (earlier !== undefined) {
    facts.push(earlier);
  }

  if (fact !== undefined) {
    facts.push(fact);
  }

  return facts;
}

function deskWaiting(desk: DeskState): boolean {
  return desk.status === "unsaid" || desk.memory.status === "active";
}

async function sleepEither(
  ms: number,
  outer: AbortSignal,
  inner: () => AbortSignal,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const linked = new AbortController();
  const current = inner();

  const stop = () => {
    linked.abort();
  };

  outer.addEventListener("abort", stop);
  current.addEventListener("abort", stop);

  if (outer.aborted || current.aborted) {
    linked.abort();
  }

  try {
    await sleep(ms, linked.signal);
  } finally {
    outer.removeEventListener("abort", stop);
    current.removeEventListener("abort", stop);
  }
}
