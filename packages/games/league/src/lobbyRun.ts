import { tryCatch } from "./result.ts";
import {
  actionKindPresent,
  findChampion,
  openAction,
  parseChampions,
  parseChampSelect,
  parsePhase,
  parseReadyCheck,
  type ChampSelect,
  type Champion,
} from "./clientRead.ts";
import type { LobbyAsk } from "./lobbyAsk.ts";

export type LobbyCall = (request: string) => Promise<string>;

export const lobbyMissLimit = 4;

export type ToggleStep = "off" | "pending" | "done";

export type ChampionStep =
  | { readonly status: "off" }
  | { readonly status: "pending"; readonly target: string }
  | { readonly status: "done"; readonly target: string };

export type LobbyPlan = {
  readonly queue: ToggleStep;
  readonly accept: ToggleStep;
  readonly ban: ChampionStep;
  readonly pick: ChampionStep;
};

export type ClientHealth =
  | { readonly status: "healthy" }
  | { readonly status: "degraded"; readonly misses: number };

export type LobbyMemory =
  | {
      readonly status: "idle";
      readonly champions: readonly Champion[] | undefined;
    }
  | {
      readonly status: "active";
      readonly plan: LobbyPlan;
      readonly champions: readonly Champion[] | undefined;
      readonly health: ClientHealth;
    };

type ActiveMemory = Extract<LobbyMemory, { readonly status: "active" }>;

export type LobbyFact =
  | { kind: "down" }
  | { kind: "cancelled" }
  | { kind: "no-lobby" }
  | { kind: "queue-failed" }
  | { kind: "queued"; already: boolean }
  | { kind: "accepted" }
  | { kind: "accept-missed" }
  | { kind: "banned"; name: string }
  | { kind: "picked"; name: string }
  | { kind: "ban-unknown"; query: string }
  | { kind: "pick-unknown"; query: string }
  | { kind: "ban-failed"; name: string }
  | { kind: "pick-failed"; name: string }
  | { kind: "ban-skipped" }
  | { kind: "in-game" }
  | { kind: "gone" };

export type LobbyStep = {
  memory: LobbyMemory;
  fact: LobbyFact | undefined;
  snapshot: LobbyPlan | undefined;
};

const phasePath = "GET /lol-gameflow/v1/gameflow-phase";
const searchPath = "POST /lol-lobby/v2/lobby/matchmaking/search";
const readyPath = "GET /lol-matchmaking/v1/ready-check";
const acceptPath = "POST /lol-matchmaking/v1/ready-check/accept";
const sessionPath = "GET /lol-champ-select/v1/session";
const summaryPath = "GET /lol-game-data/assets/v1/champion-summary.json";

export function emptyMemory(): LobbyMemory {
  return { status: "idle", champions: undefined };
}

export function applyAsk(memory: LobbyMemory, ask: LobbyAsk): LobbyMemory {
  const previous = memory.status === "active" ? memory.plan : undefined;

  return {
    status: "active",
    plan: {
      queue: mergeToggle(ask.queue, previous?.queue),
      accept: mergeToggle(ask.accept, previous?.accept),
      ban: mergeChampion(ask.ban, previous?.ban),
      pick: mergeChampion(ask.pick, previous?.pick),
    },
    champions: memory.champions,
    health: { status: "healthy" },
  };
}

export async function runLobby(
  memory: LobbyMemory,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  if (memory.status !== "active") {
    return { memory, fact: undefined, snapshot: undefined };
  }

  const plan = memory.plan;
  const read = await tryCatch(lcu(phasePath), "league client failed");

  if (!read.ok) {
    return miss(memory);
  }

  const phase = parsePhase(read.value);

  if (phase === undefined) {
    return miss(memory);
  }

  const base: ActiveMemory = {
    status: "active",
    plan: memory.plan,
    champions: memory.champions,
    health: { status: "healthy" },
  };

  const stop = stopped(phase);

  if (stop === "game") {
    return settle(base, plan, { kind: "in-game" }, true);
  }

  if (stop === "gone") {
    return settle(base, plan, { kind: "gone" }, true);
  }

  if (plan.queue === "pending" && queuedAlready(phase)) {
    return settle(
      base,
      { ...plan, queue: "done" },
      { kind: "queued", already: true },
    );
  }

  if (plan.queue === "pending" && phase === "None") {
    return settle(base, { ...plan, queue: "off" }, { kind: "no-lobby" });
  }

  if (plan.queue === "pending" && phase === "Lobby") {
    return search(base, plan, lcu);
  }

  return afterQueue(base, plan, phase, lcu);
}

async function afterQueue(
  memory: LobbyMemory,
  plan: LobbyPlan,
  phase: string,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  if (plan.accept === "pending" && phase === "ReadyCheck") {
    return acceptReady(memory, plan, lcu);
  }

  let next = plan;

  if (plan.accept === "pending" && pastReady(phase)) {
    next = { ...plan, accept: "off" };

    if (!pending(next)) {
      return settle(memory, next, { kind: "accept-missed" });
    }
  }

  if (phase === "ChampSelect" && (banPending(next) || pickPending(next))) {
    return selectStep(memory, next, lcu);
  }

  return settle(memory, next, undefined);
}

async function search(
  memory: LobbyMemory,
  plan: LobbyPlan,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  const posted = await tryCatch(lcu(searchPath), "league client failed");

  if (!posted.ok) {
    const message = posted.error.message.toLowerCase();

    if (message.includes("already")) {
      return settle(
        memory,
        { ...plan, queue: "done" },
        { kind: "queued", already: true },
      );
    }

    if (message.includes("404")) {
      return settle(memory, { ...plan, queue: "off" }, { kind: "no-lobby" });
    }

    return settle(memory, { ...plan, queue: "off" }, { kind: "queue-failed" });
  }

  return settle(
    memory,
    { ...plan, queue: "done" },
    { kind: "queued", already: false },
  );
}

async function acceptReady(
  memory: LobbyMemory,
  plan: LobbyPlan,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  const read = await tryCatch(lcu(readyPath), "league client failed");

  if (!read.ok) {
    return settle(memory, plan, undefined);
  }

  const ready = parseReadyCheck(read.value);

  if (ready === undefined || ready.state.toLowerCase() !== "inprogress") {
    return settle(memory, plan, undefined);
  }

  if (ready.response.toLowerCase() === "accepted") {
    return settle(memory, { ...plan, accept: "done" }, { kind: "accepted" });
  }

  const posted = await tryCatch(lcu(acceptPath), "league client failed");

  if (!posted.ok) {
    return settle(memory, plan, undefined);
  }

  return settle(memory, { ...plan, accept: "done" }, { kind: "accepted" });
}

async function selectStep(
  memory: LobbyMemory,
  plan: LobbyPlan,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  const loaded = await ensureChampions(memory, lcu);
  const read = await tryCatch(lcu(sessionPath), "league client failed");

  if (!read.ok) {
    return settle(loaded, plan, undefined);
  }

  const session = parseChampSelect(read.value);

  if (
    session === undefined ||
    session.phase.toUpperCase() === "PLANNING" ||
    session.actions.length === 0
  ) {
    return settle(loaded, plan, undefined);
  }

  if (banPending(plan)) {
    return banIn(loaded, plan, session, lcu);
  }

  if (pickPending(plan)) {
    return pickIn(loaded, plan, session, lcu);
  }

  return settle(loaded, plan, undefined);
}

async function banIn(
  memory: LobbyMemory,
  plan: LobbyPlan,
  session: ChampSelect,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  if (plan.ban.status !== "pending") {
    return settle(memory, plan, undefined);
  }

  if (!actionKindPresent(session, "ban")) {
    return settle(
      memory,
      { ...plan, ban: { status: "done", target: plan.ban.target } },
      { kind: "ban-skipped" },
    );
  }

  const action = openAction(session, "ban");

  if (action === undefined) {
    return settle(memory, plan, undefined);
  }

  return lockNamed(memory, plan, lcu, action.id, "ban");
}

async function pickIn(
  memory: LobbyMemory,
  plan: LobbyPlan,
  session: ChampSelect,
  lcu: LobbyCall,
): Promise<LobbyStep> {
  const action = openAction(session, "pick");

  if (action === undefined) {
    return settle(memory, plan, undefined);
  }

  return lockNamed(memory, plan, lcu, action.id, "pick");
}

async function lockNamed(
  memory: LobbyMemory,
  plan: LobbyPlan,
  lcu: LobbyCall,
  actionId: number,
  kind: "ban" | "pick",
): Promise<LobbyStep> {
  const step = kind === "ban" ? plan.ban : plan.pick;

  if (step.status !== "pending") {
    return settle(memory, plan, undefined);
  }

  const query = step.target;
  const champions = memory.champions;

  if (champions === undefined || champions.length === 0) {
    return settle(memory, plan, undefined);
  }

  const champion = findChampion(champions, query);

  if (champion === undefined) {
    if (kind === "ban") {
      return settle(
        memory,
        { ...plan, ban: { status: "off" } },
        { kind: "ban-unknown", query },
      );
    }

    return settle(
      memory,
      { ...plan, pick: { status: "off" } },
      { kind: "pick-unknown", query },
    );
  }

  if (!safeId(actionId) || !safeId(champion.id)) {
    return settle(memory, plan, undefined);
  }

  const locked = await lockChampion(lcu, actionId, champion.id);

  if (!locked) {
    if (kind === "ban") {
      return settle(
        memory,
        { ...plan, ban: { status: "done", target: champion.name } },
        { kind: "ban-failed", name: champion.name },
      );
    }

    return settle(
      memory,
      { ...plan, pick: { status: "done", target: champion.name } },
      { kind: "pick-failed", name: champion.name },
    );
  }

  if (kind === "ban") {
    return settle(
      memory,
      { ...plan, ban: { status: "done", target: champion.name } },
      { kind: "banned", name: champion.name },
    );
  }

  return settle(
    memory,
    { ...plan, pick: { status: "done", target: champion.name } },
    { kind: "picked", name: champion.name },
  );
}

async function ensureChampions(
  memory: LobbyMemory,
  lcu: LobbyCall,
): Promise<LobbyMemory> {
  if (memory.champions !== undefined && memory.champions.length > 0) {
    return memory;
  }

  const body = await tryCatch(lcu(summaryPath), "league client failed");

  if (!body.ok) {
    return memory;
  }

  const champions = parseChampions(body.value);

  if (champions.length === 0) {
    return memory;
  }

  if (memory.status === "idle") {
    return { status: "idle", champions };
  }

  return { ...memory, champions };
}

async function lockChampion(
  lcu: LobbyCall,
  actionId: number,
  championId: number,
): Promise<boolean> {
  const completed = await tryCatch(
    lcu(
      `PATCH /lol-champ-select/v1/session/actions/${actionId}\n{"championId":${championId},"completed":true}`,
    ),
    "league client failed",
  );

  if (completed.ok) {
    return true;
  }

  const hovered = await tryCatch(
    lcu(
      `PATCH /lol-champ-select/v1/session/actions/${actionId}\n{"championId":${championId}}`,
    ),
    "league client failed",
  );

  if (!hovered.ok) {
    return false;
  }

  const finished = await tryCatch(
    lcu(`POST /lol-champ-select/v1/session/actions/${actionId}/complete`),
    "league client failed",
  );

  return finished.ok;
}

function miss(memory: ActiveMemory): LobbyStep {
  const misses =
    memory.health.status === "healthy" ? 1 : memory.health.misses + 1;

  if (misses >= lobbyMissLimit) {
    return {
      memory: { status: "idle", champions: undefined },
      fact: undefined,
      snapshot: memory.plan,
    };
  }

  const fact: LobbyFact | undefined =
    memory.health.status === "healthy" ? { kind: "down" } : undefined;

  return {
    memory: {
      status: "active",
      plan: memory.plan,
      champions: memory.champions,
      health: { status: "degraded", misses },
    },
    fact,
    snapshot: memory.plan,
  };
}

function settle(
  memory: LobbyMemory,
  plan: LobbyPlan,
  fact: LobbyFact | undefined,
  clear = false,
): LobbyStep {
  if (clear || !pending(plan)) {
    return {
      memory: { status: "idle", champions: memory.champions },
      fact,
      snapshot: plan,
    };
  }

  return {
    memory: {
      status: "active",
      plan,
      champions: memory.champions,
      health: { status: "healthy" },
    },
    fact,
    snapshot: plan,
  };
}

function mergeToggle(
  asked: boolean,
  previous: ToggleStep | undefined,
): ToggleStep {
  if (asked) {
    return "pending";
  }

  return previous ?? "off";
}

function mergeChampion(
  query: string,
  previous: ChampionStep | undefined,
): ChampionStep {
  if (query.length > 0) {
    return { status: "pending", target: query };
  }

  return previous ?? { status: "off" };
}

function pending(plan: LobbyPlan): boolean {
  return (
    banPending(plan) ||
    pickPending(plan) ||
    plan.queue === "pending" ||
    plan.accept === "pending"
  );
}

function banPending(plan: LobbyPlan): boolean {
  return plan.ban.status === "pending";
}

function pickPending(plan: LobbyPlan): boolean {
  return plan.pick.status === "pending";
}

function queuedAlready(phase: string): boolean {
  return (
    phase === "Matchmaking" || phase === "ReadyCheck" || phase === "ChampSelect"
  );
}

function pastReady(phase: string): boolean {
  return phase === "ChampSelect" || stopped(phase) !== undefined;
}

function stopped(phase: string): "game" | "gone" | undefined {
  if (
    phase === "InProgress" ||
    phase === "GameStart" ||
    phase === "Reconnect" ||
    phase === "WaitingForStats" ||
    phase === "PreEndOfGame" ||
    phase === "EndOfGame"
  ) {
    return "game";
  }

  if (phase === "FailedToLaunch" || phase === "TerminatedInError") {
    return "gone";
  }

  return undefined;
}

function safeId(id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < 1_000_000;
}
