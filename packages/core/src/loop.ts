import {
  ToolChoiceViolationError,
  ToolLoopAgent,
  isStepCount,
  tool as sdkTool,
  type LanguageModel,
} from "ai";
import { z } from "zod";

import { fail, fromCause, ok, type Result } from "./result.ts";
import type { Model, ModelCall, ModelOutput, ModelTurn } from "./session.ts";
import { toolSpecs, type Tool, type ToolContext } from "./tool.ts";
import type { TranscriptEvent } from "./transcript.ts";

export const toolTurnLimit = 4;

const budgetSpent = "too many tool calls";

const toolInput = z.object({
  input: z.string(),
});

type CallDecision = "run" | "budget";

type PrimedState =
  | {
      readonly status: "primed";
      readonly pending: Promise<Result<ModelOutput>>;
    }
  | { readonly status: "consumed" };

type BudgetState =
  | { readonly status: "open"; readonly used: number }
  | { readonly status: "exhausted"; readonly used: number };

type SettleState = "pending" | "settled";

export type LoopMode = "say" | "refused";

export type LoopRun = {
  mode: LoopMode;
  persona: string;
  request: string;
  signal: AbortSignal;
  model: Model;
  tools: readonly Tool[];
  events: () => readonly TranscriptEvent[];
  record: (call: ModelCall, succeeded: boolean, text: string) => void;
};

export async function runLoop(run: LoopRun): Promise<Result<string>> {
  let budget: BudgetState = { status: "open", used: 0 };
  const callsById = new Map<string, ModelCall>();
  const decisions = new Map<string, CallDecision>();
  const recorded = new Set<string>();
  let primed: PrimedState = { status: "consumed" };

  const acceptingTools = (): boolean => {
    switch (budget.status) {
      case "open":
        return true;
      case "exhausted":
        return false;
      default:
        return assertNever(budget);
    }
  };

  const modelTurn = (signal: AbortSignal): ModelTurn => {
    const acceptTools = acceptingTools();

    return {
      persona: run.persona,
      request: run.request,
      events: [...run.events()],
      tools: run.mode === "say" && acceptTools ? toolSpecs(run.tools) : [],
      acceptTools,
      signal,
    };
  };

  const nextOutput = (signal: AbortSignal): Promise<Result<ModelOutput>> => {
    switch (primed.status) {
      case "primed": {
        const pending = primed.pending;

        primed = { status: "consumed" };

        return pending;
      }

      case "consumed":
        return run.model.complete(modelTurn(signal));
      default:
        return assertNever(primed);
    }
  };

  if (!run.signal.aborted) {
    try {
      const pending = run.model.complete(modelTurn(run.signal));

      pending.catch(() => undefined);
      primed = { status: "primed", pending };
    } catch (cause) {
      primed = {
        status: "primed",
        pending: Promise.resolve(fromCause(cause, "the model request failed")),
      };
    }
  }

  const finish = (call: ModelCall, succeeded: boolean, text: string) => {
    if (recorded.has(call.id)) {
      return;
    }

    recorded.add(call.id);
    run.record(call, succeeded, text);
  };

  const claimCall = (): CallDecision => {
    switch (budget.status) {
      case "exhausted":
        return "budget";
      case "open": {
        const used = budget.used + 1;

        budget =
          used >= toolTurnLimit
            ? { status: "exhausted", used }
            : { status: "open", used };

        return "run";
      }

      default:
        return assertNever(budget);
    }
  };

  const noteCalls = (calls: readonly ModelCall[]) => {
    for (const call of calls) {
      callsById.set(call.id, call);
      decisions.set(call.id, claimCall());
    }
  };

  const languageModel: LanguageModel = {
    specificationVersion: "v4",
    provider: "caprice",
    modelId: "session",
    supportedUrls: {},
    async doGenerate(options) {
      const signal = options.abortSignal ?? run.signal;
      const output = await nextOutput(signal);

      if (run.signal.aborted || options.abortSignal?.aborted) {
        throw abortError(run.signal);
      }

      if (!output.ok) {
        throw output.error;
      }

      if (output.value.kind === "message") {
        return messageResult(output.value.text);
      }

      if (output.value.calls.length === 0) {
        throw new Error("the model returned an empty tool call");
      }

      if (options.toolChoice?.type !== "none") {
        noteCalls(output.value.calls);
      }

      return callResult(output.value.calls);
    },
    async doStream() {
      throw new Error("the model request failed");
    },
  };

  const agent = new ToolLoopAgent({
    model: languageModel,
    instructions: run.persona,
    tools: sdkTools(run.tools, async (item, input, toolCallId) => {
      const call = callsById.get(toolCallId) ?? {
        id: toolCallId,
        name: item.name,
        input,
      };

      if (run.signal.aborted) {
        finish(call, false, "cancelled");

        throw abortError(run.signal);
      }

      if (decisions.get(call.id) === "budget") {
        finish(call, false, budgetSpent);

        throw new Error(budgetSpent);
      }

      const parsed = readToolInput(item, input);

      if (!parsed.ok) {
        finish(call, false, parsed.error.message);

        throw parsed.error;
      }

      const context: ToolContext = {
        request: run.request,
        signal: run.signal,
      };

      const ran = await untilAbort(
        () => item.run(parsed.value, context),
        run.signal,
        "the tool failed",
      );

      if (run.signal.aborted) {
        finish(call, false, "cancelled");

        throw abortError(run.signal);
      }

      if (!ran.ok) {
        finish(call, false, ran.error.message);

        throw ran.error;
      }

      finish(call, true, ran.value);

      return ran.value;
    }),
    toolChoice: run.mode === "say" ? "auto" : "none",
    stopWhen: isStepCount(toolTurnLimit + 1),
    toolCallConcurrency: 1,
    maxRetries: 0,
    prepareStep() {
      if (run.mode !== "say") {
        return { toolChoice: "none" as const };
      }

      switch (budget.status) {
        case "exhausted":
          return { toolChoice: "none" as const };
        case "open":
          return { toolChoice: "auto" as const };
        default:
          return assertNever(budget);
      }
    },
    onStepEnd(step) {
      for (const part of step.content) {
        if (part.type !== "tool-error") {
          continue;
        }

        const call = callsById.get(part.toolCallId) ?? {
          id: part.toolCallId,
          name: part.toolName,
          input: "",
        };

        if (decisions.get(call.id) === "budget") {
          finish(call, false, budgetSpent);

          continue;
        }

        if (findTool(run.tools, call.name) === undefined) {
          finish(call, false, `no tool named ${call.name}`);

          continue;
        }

        finish(call, false, causeText(part.error));
      }
    },
  });

  try {
    const result = await agent.generate({
      prompt: run.request.length > 0 ? run.request : " ",
      abortSignal: run.signal,
    });

    if (run.signal.aborted) {
      return fail("cancelled");
    }

    return ok(result.text);
  } catch (cause) {
    if (run.signal.aborted) {
      return fail("cancelled");
    }

    if (ToolChoiceViolationError.isInstance(cause)) {
      if (run.mode === "say") {
        return fail(budgetSpent);
      }

      return fail("the model called a tool");
    }

    return fromCause(cause, "the model request failed");
  }
}

function sdkTools(
  tools: readonly Tool[],
  execute: (tool: Tool, input: string, toolCallId: string) => Promise<string>,
) {
  const set: { [name: string]: ReturnType<typeof bindTool> } = {};

  for (const item of tools) {
    if (set[item.name] !== undefined) {
      continue;
    }

    set[item.name] = bindTool(item, execute);
  }

  return set;
}

function bindTool(
  item: Tool,
  execute: (tool: Tool, input: string, toolCallId: string) => Promise<string>,
) {
  return sdkTool({
    description: `${item.kind}. ${item.description}`,
    inputSchema: toolInput,
    async execute(args, options) {
      return execute(item, args.input, options.toolCallId);
    },
  });
}

function messageResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: emptyUsage(),
    warnings: [],
  };
}

function callResult(calls: readonly ModelCall[]) {
  const content: {
    type: "tool-call";
    toolCallId: string;
    toolName: string;
    input: string;
  }[] = [];

  for (const call of calls) {
    content.push({
      type: "tool-call",
      toolCallId: call.id,
      toolName: call.name,
      input: JSON.stringify({ input: call.input }),
    });
  }

  return {
    content,
    finishReason: { unified: "tool-calls" as const, raw: undefined },
    usage: emptyUsage(),
    warnings: [],
  };
}

function emptyUsage() {
  return {
    inputTokens: {
      total: undefined,
      noCache: undefined,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: undefined,
      text: undefined,
      reasoning: undefined,
    },
  };
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }

  return new Error("cancelled");
}

function causeText(cause: unknown): string {
  if (cause instanceof Error && cause.message.length > 0) {
    return cause.message;
  }

  return "the tool failed";
}

function readToolInput(tool: Tool, input: string): Result<string> {
  try {
    return tool.parse(input);
  } catch (cause) {
    return fromCause(cause, "the tool failed");
  }
}

function findTool(tools: readonly Tool[], name: string): Tool | undefined {
  for (const tool of tools) {
    if (tool.name === name) {
      return tool;
    }
  }

  return undefined;
}

async function untilAbort<T>(
  start: () => Promise<T>,
  signal: AbortSignal,
  fallback: string,
): Promise<Result<T>> {
  if (signal.aborted) {
    return fail("cancelled");
  }

  let pending: Promise<T>;

  try {
    pending = start();
  } catch (cause) {
    return fromCause(cause, fallback);
  }

  return new Promise((resolve) => {
    let settle: SettleState = "pending";

    const finish = (result: Result<T>) => {
      switch (settle) {
        case "settled":
          return;
        case "pending":
          settle = "settled";
          signal.removeEventListener("abort", onAbort);
          resolve(result);

          return;
        default:
          return assertNever(settle);
      }
    };

    const onAbort = () => {
      finish(fail("cancelled"));
    };

    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    pending.then(
      (value) => {
        if (signal.aborted) {
          finish(fail("cancelled"));

          return;
        }

        finish(ok(value));
      },
      (cause) => {
        if (signal.aborted) {
          finish(fail("cancelled"));

          return;
        }

        finish(fromCause(cause, fallback));
      },
    );
  });
}

function assertNever(value: never): never {
  throw new Error("unexpected state", { cause: value });
}
