import { runLoop, toolTurnLimit } from "./loop.ts";
import { fail, ok, type Result } from "./result.ts";
import {
  clipText,
  conversationEvents,
  threadSizeLimit,
  toolResultLimit,
  trimTranscript,
  type AssistantEvent,
  type TranscriptEvent,
} from "./transcript.ts";
import type { Tool, ToolSpec } from "./tool.ts";

export { toolTurnLimit };

export type ModelCall = {
  id: string;
  name: string;
  input: string;
};

export type ModelOutput =
  | { kind: "message"; text: string }
  | { kind: "calls"; calls: readonly ModelCall[] };

export type ModelTurn = {
  persona: string;
  request: string;
  events: readonly TranscriptEvent[];
  tools: readonly ToolSpec[];
  acceptTools: boolean;
  signal: AbortSignal;
};

export type Model = {
  complete: (turn: ModelTurn) => Promise<Result<ModelOutput>>;
};

export type Session = {
  events: () => readonly TranscriptEvent[];
  tools: () => readonly Tool[];
  say: (hostText: string) => Promise<Result<AssistantEvent>>;
  notice: (hostText: string) => Promise<Result<AssistantEvent>>;
  direct: (
    hostText: string,
    cue: string,
    fallback: string,
  ) => Promise<Result<AssistantEvent>>;
  cancel: () => void;
};

type TurnState =
  | { readonly status: "idle" }
  | {
      readonly status: "running";
      readonly generation: number;
      readonly controller: AbortController;
    }
  | {
      readonly status: "cancelling";
      readonly generation: number;
      readonly controller: AbortController;
    };

type StartedTurn = {
  readonly status: "started";
  readonly generation: number;
  readonly signal: AbortSignal;
};

type BeginTurn = StartedTurn | { readonly status: "busy" };

export function openSession(
  persona: string,
  model: Model,
  tools: readonly Tool[],
  remembered: readonly TranscriptEvent[] = [],
): Session {
  const events: TranscriptEvent[] = [];
  const offered = tools.slice();
  let generation = 0;
  let turn: TurnState = { status: "idle" };

  for (const event of conversationEvents(remembered)) {
    events.push(event);
  }

  trimTranscript(events);

  function beginTurn(): BeginTurn {
    switch (turn.status) {
      case "idle": {
        generation += 1;
        const controller = new AbortController();

        turn = {
          status: "running",
          generation,
          controller,
        };

        return {
          status: "started",
          generation,
          signal: controller.signal,
        };
      }

      case "running":
      case "cancelling":
        return { status: "busy" };
      default:
        return assertNever(turn);
    }
  }

  function cancelTurn(): void {
    switch (turn.status) {
      case "idle":
      case "cancelling":
        return;
      case "running":
        turn.controller.abort();
        turn = {
          status: "cancelling",
          generation: turn.generation,
          controller: turn.controller,
        };

        return;
      default:
        return assertNever(turn);
    }
  }

  function finishTurn(mine: number): void {
    switch (turn.status) {
      case "idle":
        return;
      case "running":
      case "cancelling":
        if (turn.generation !== mine) {
          return;
        }

        turn = { status: "idle" };

        return;
      default:
        return assertNever(turn);
    }
  }

  function stillRunning(mine: number): boolean {
    switch (turn.status) {
      case "running":
        return turn.generation === mine;
      case "idle":
      case "cancelling":
        return false;
      default:
        return assertNever(turn);
    }
  }

  async function runTurn(
    work: (
      signal: AbortSignal,
      mine: number,
    ) => Promise<Result<AssistantEvent>>,
  ): Promise<Result<AssistantEvent>> {
    const started = beginTurn();

    switch (started.status) {
      case "busy":
        return fail("still working");
      case "started":
        try {
          return await work(started.signal, started.generation);
        } finally {
          finishTurn(started.generation);
        }

      default:
        return assertNever(started);
    }
  }

  function record(call: ModelCall, succeeded: boolean, text: string): void {
    events.push({
      kind: "tool-call",
      id: call.id,
      name: call.name,
      input: clipText(call.input, toolResultLimit),
    });
    events.push({
      kind: "tool-result",
      id: call.id,
      name: call.name,
      ok: succeeded,
      text: clipText(text, toolResultLimit),
    });
    trimTranscript(events);
  }

  function ignore(): void {
    return;
  }

  return {
    events: () => [...events],
    tools: () => offered.slice(),
    cancel() {
      cancelTurn();
    },
    notice(hostText: string) {
      return runTurn(async (signal, mine) => {
        const request = clipText(hostText, threadSizeLimit);
        const seen = [...events];

        seen.push({ kind: "user", text: request });

        const reply = await runLoop({
          mode: "refused",
          persona,
          request,
          signal,
          model,
          tools: offered,
          events: () => seen,
          record: ignore,
        });

        if (!stillRunning(mine)) {
          return fail("cancelled");
        }

        if (!reply.ok) {
          return reply;
        }

        return ok({ kind: "assistant", text: reply.value });
      });
    },
    direct(hostText: string, cue: string, fallback: string) {
      return runTurn(async (signal, mine) => {
        const request = clipText(hostText, threadSizeLimit);
        const aside = clipText(cue, threadSizeLimit);
        const spare = clipText(fallback, threadSizeLimit);

        events.push({ kind: "user", text: request });
        trimTranscript(events);

        const seen = [...events];

        if (aside.length > 0) {
          seen.push({ kind: "user", text: aside });
        }

        const reply = await runLoop({
          mode: "refused",
          persona,
          request,
          signal,
          model,
          tools: offered,
          events: () => seen,
          record: ignore,
        });

        if (!stillRunning(mine)) {
          return fail("cancelled");
        }

        if (reply.ok && reply.value.trim().length > 0) {
          const assistant: AssistantEvent = {
            kind: "assistant",
            text: reply.value,
          };

          events.push(assistant);
          trimTranscript(events);

          return ok(assistant);
        }

        if (spare.length === 0) {
          if (!reply.ok) {
            return reply;
          }

          return fail("the model called a tool");
        }

        const assistant: AssistantEvent = {
          kind: "assistant",
          text: spare,
        };

        events.push(assistant);
        trimTranscript(events);

        return ok(assistant);
      });
    },
    say(hostText: string) {
      return runTurn(async (signal, mine) => {
        const request = clipText(hostText, threadSizeLimit);

        events.push({ kind: "user", text: request });
        trimTranscript(events);

        const reply = await runLoop({
          mode: "say",
          persona,
          request,
          signal,
          model,
          tools: offered,
          events: () => events,
          record,
        });

        if (!stillRunning(mine)) {
          return fail("cancelled");
        }

        if (!reply.ok) {
          return reply;
        }

        const assistant: AssistantEvent = {
          kind: "assistant",
          text: reply.value,
        };

        events.push(assistant);
        trimTranscript(events);

        return ok(assistant);
      });
    },
  };
}

export function stubModel(): Model {
  return {
    async complete(turn) {
      return ok({
        kind: "message",
        text: `No model yet. You said: ${turn.request}`,
      });
    },
  };
}

function assertNever(value: never): never {
  throw new Error("unexpected state", { cause: value });
}
