import { z } from "zod";

import { interpretTextReply } from "./call.ts";
import { modelDeadlineMs } from "./deadline.ts";
import { type ModelProtocol } from "./modelClient.ts";
import { fromCause, ok, type Result } from "./result.ts";
import type { Model, ModelCall, ModelOutput, ModelTurn } from "./session.ts";
import { toolGuide, type ToolSpec } from "./tool.ts";
import type { TranscriptEvent } from "./transcript.ts";

export type ChatPost = (
  body: string,
  signal: AbortSignal,
  deadlineMs?: number,
) => Promise<Result<string>>;

type TextMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type WireCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

type NativeMessage =
  | { role: "system" | "user" | "assistant"; content: string }
  | { role: "assistant"; content: null; tool_calls: WireCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const jsonValue = z.json();

const jsonObject = z.record(z.string(), jsonValue);

const textValue = z.string();

const namedInput = z.looseObject({
  input: z.string(),
});

export function chatModel(
  model: string,
  protocol: ModelProtocol,
  post: ChatPost,
  deadlineMs: number = modelDeadlineMs,
): Model {
  let textCalls = 0;

  return {
    async complete(turn) {
      const posted = await post(
        requestBody(model, protocol, turn),
        turn.signal,
        deadlineMs,
      );

      if (!posted.ok) {
        return posted;
      }

      const output = readOutput(
        posted.value,
        protocol,
        offeredNames(turn.tools),
      );

      if (!output.ok || protocol !== "text" || output.value.kind !== "calls") {
        return output;
      }

      const calls: ModelCall[] = [];

      for (const call of output.value.calls) {
        textCalls += 1;
        calls.push({
          id: `text-${textCalls}`,
          name: call.name,
          input: call.input,
        });
      }

      return ok({ kind: "calls", calls });
    },
  };
}

export function requestBody(
  model: string,
  protocol: ModelProtocol,
  turn: ModelTurn,
): string {
  if (protocol === "native" && turn.acceptTools) {
    return JSON.stringify({
      model,
      messages: nativeMessages(turn),
      tools: wireTools(turn.tools),
    });
  }

  if (protocol === "native") {
    return JSON.stringify({ model, messages: nativeMessages(turn) });
  }

  return JSON.stringify({ model, messages: textMessages(turn) });
}

export function readAssistantContent(body: string): string {
  const output = readModelOutput(body, "native", []);

  if (output.kind !== "message") {
    throw new Error("model response has no content");
  }

  return output.text;
}

export function toolInputFromArguments(raw: string): string {
  const trimmed = raw.trim();

  if (trimmed.length === 0) {
    return "";
  }

  const parsed = readJsonValue(trimmed);

  if (parsed === undefined) {
    return raw;
  }

  const text = textValue.safeParse(parsed);

  if (text.success) {
    return text.data;
  }

  const record = namedInput.safeParse(parsed);

  if (record.success) {
    return record.data.input;
  }

  return raw;
}

function readOutput(
  body: string,
  protocol: ModelProtocol,
  offered: readonly string[],
): Result<ModelOutput> {
  try {
    return ok(readModelOutput(body, protocol, offered));
  } catch (cause) {
    if (cause instanceof Error) {
      return { ok: false, error: cause };
    }

    return fromCause(cause, "the model request failed");
  }
}

function readModelOutput(
  body: string,
  protocol: ModelProtocol,
  offered: readonly string[],
): ModelOutput {
  const root = jsonObject.safeParse(JSON.parse(body));

  if (!root.success) {
    throw new Error("model response is not an object");
  }

  const choices = objectsFrom(root.data.choices);
  const first = choices[0];

  if (first === undefined) {
    throw new Error("model response has no choices");
  }

  const message = jsonObject.safeParse(first.message);

  if (!message.success) {
    throw new Error("model response has no message");
  }

  if (protocol === "native") {
    const calls = readNativeCalls(message.data);

    if (calls.length > 0) {
      return { kind: "calls", calls };
    }
  }

  const content = textValue.safeParse(message.data.content);

  if (!content.success) {
    throw new Error("model response has no content");
  }

  if (protocol === "text") {
    return outputFromText(content.data, offered);
  }

  return { kind: "message", text: content.data };
}

function outputFromText(
  content: string,
  offered: readonly string[],
): ModelOutput {
  const reply = interpretTextReply(content, offered);

  if (reply.kind === "prose") {
    return { kind: "message", text: reply.text };
  }

  return {
    kind: "calls",
    calls: [{ id: "text", name: reply.name, input: reply.input }],
  };
}

function readNativeCalls(message: z.infer<typeof jsonObject>): ModelCall[] {
  const calls: ModelCall[] = [];
  let index = 0;

  for (const item of objectsFrom(message.tool_calls)) {
    const fn = jsonObject.safeParse(item.function);

    if (!fn.success) {
      continue;
    }

    const name = textValue.safeParse(fn.data.name);

    if (!name.success || name.data.length === 0) {
      continue;
    }

    const id = textValue.safeParse(item.id);

    index += 1;
    calls.push({
      id: id.success && id.data.length > 0 ? id.data : `tool-${index}`,
      name: name.data,
      input: argumentInput(fn.data.arguments),
    });
  }

  return calls;
}

function argumentInput(value: z.infer<typeof jsonValue> | undefined): string {
  const raw = textValue.safeParse(value);

  if (raw.success) {
    return toolInputFromArguments(raw.data);
  }

  const object = jsonObject.safeParse(value);

  if (!object.success) {
    return "";
  }

  const input = textValue.safeParse(object.data.input);

  if (input.success) {
    return input.data;
  }

  return JSON.stringify(object.data);
}

function objectsFrom(value: z.infer<typeof jsonValue> | undefined) {
  const listed = z.array(jsonValue).safeParse(value);

  if (!listed.success) {
    return [];
  }

  const items: z.infer<typeof jsonObject>[] = [];

  for (const item of listed.data) {
    const parsed = jsonObject.safeParse(item);

    if (parsed.success) {
      items.push(parsed.data);
    }
  }

  return items;
}

function readJsonValue(text: string): z.infer<typeof jsonValue> | undefined {
  try {
    const parsed = jsonValue.safeParse(JSON.parse(text));

    if (!parsed.success) {
      return undefined;
    }

    return parsed.data;
  } catch {
    return undefined;
  }
}

function textMessages(turn: ModelTurn): TextMessage[] {
  const messages: TextMessage[] = [
    { role: "system", content: systemContent(turn) },
  ];

  for (const event of withRequest(turn.events, turn.request)) {
    if (event.kind === "user") {
      messages.push({ role: "user", content: event.text });
    } else if (event.kind === "assistant") {
      messages.push({ role: "assistant", content: event.text });
    } else if (event.kind === "tool-result") {
      messages.push({
        role: "user",
        content: `tool ${event.name}\n${event.text}`,
      });
    }
  }

  return messages;
}

function nativeMessages(turn: ModelTurn): NativeMessage[] {
  const messages: NativeMessage[] = [
    { role: "system", content: systemContent(turn) },
  ];

  let pending: ModelCall[] = [];

  const flush = () => {
    if (pending.length === 0) {
      return;
    }

    messages.push({
      role: "assistant",
      content: null,
      tool_calls: wireCalls(pending),
    });
    pending = [];
  };

  for (const event of withRequest(turn.events, turn.request)) {
    if (event.kind === "tool-call") {
      pending.push({ id: event.id, name: event.name, input: event.input });

      continue;
    }

    flush();

    if (event.kind === "user") {
      messages.push({ role: "user", content: event.text });
    } else if (event.kind === "assistant") {
      messages.push({ role: "assistant", content: event.text });
    } else if (event.kind === "tool-result") {
      messages.push({
        role: "tool",
        tool_call_id: event.id,
        content: event.text,
      });
    }
  }

  flush();

  return messages;
}

function systemContent(turn: ModelTurn): string {
  const parts = [turn.persona];
  const guide = toolGuide(turn.tools);

  if (guide.length > 0) {
    parts.push(guide);
  }

  if (!turn.acceptTools) {
    parts.push("The tool budget for this turn is spent. Answer in words.");
  }

  return parts.join("\n\n");
}

function withRequest(
  events: readonly TranscriptEvent[],
  request: string,
): TranscriptEvent[] {
  if (request.length > 0) {
    for (const event of events) {
      if (event.kind === "user" && event.text === request) {
        return [...events];
      }
    }
  } else {
    return [...events];
  }

  const next: TranscriptEvent[] = [{ kind: "user", text: request }];

  for (const event of events) {
    next.push(event);
  }

  return next;
}

function wireTools(tools: readonly ToolSpec[]) {
  const list: {
    type: "function";
    function: {
      name: string;
      description: string;
      parameters: {
        type: "object";
        properties: { input: { type: "string" } };
        required: ["input"];
      };
    };
  }[] = [];

  for (const tool of tools) {
    list.push({
      type: "function",
      function: {
        name: tool.name,
        description: `${tool.kind}. ${tool.description}`,
        parameters: {
          type: "object",
          properties: { input: { type: "string" } },
          required: ["input"],
        },
      },
    });
  }

  return list;
}

function wireCalls(calls: readonly ModelCall[]): WireCall[] {
  const wire: WireCall[] = [];

  for (const call of calls) {
    wire.push({
      id: call.id,
      type: "function",
      function: {
        name: call.name,
        arguments: JSON.stringify({ input: call.input }),
      },
    });
  }

  return wire;
}

function offeredNames(tools: readonly ToolSpec[]): string[] {
  const names: string[] = [];

  for (const tool of tools) {
    names.push(tool.name);
  }

  return names;
}
