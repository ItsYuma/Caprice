import type { Heard, Listener } from "./ports.ts";

export type PushListener = Listener & {
  release: () => void;
  cancel: () => void;
};

export type Capture = {
  begin: () => Promise<void>;
  finish: () => Promise<string>;
  cancel: () => Promise<void>;
};

type Gate = {
  promise: Promise<Heard>;
  resolve: (heard: Heard) => void;
  reject: (error: Error) => void;
  settled: () => boolean;
};

type GateState = "pending" | "settled";

type ListenState =
  | { status: "idle" }
  | { status: "released" }
  | { status: "starting"; generation: number; gate: Gate }
  | { status: "starting-release"; generation: number; gate: Gate }
  | { status: "starting-cancel"; generation: number; gate: Gate }
  | { status: "recording"; generation: number; gate: Gate }
  | { status: "finishing"; generation: number; gate: Gate }
  | { status: "abandoning"; generation: number; gate: Gate };

type CancelQueueState =
  | { readonly status: "clear" }
  | { readonly status: "draining"; readonly pending: Promise<void> };

export function captureListener(capture: Capture): PushListener {
  let generation = 0;
  let state: ListenState = { status: "idle" };
  let cancelQueue: CancelQueueState = { status: "clear" };

  function settleIdle(): void {
    state = { status: "idle" };
  }

  function invokeCancel(current: number): void {
    if (generation !== current) {
      return;
    }

    let pending: Promise<void>;

    try {
      pending = capture.cancel().then(
        () => undefined,
        () => undefined,
      );
    } catch {
      return;
    }

    cancelQueue = { status: "draining", pending };
    void pending.then(() => {
      if (
        cancelQueue.status === "draining" &&
        cancelQueue.pending === pending
      ) {
        cancelQueue = { status: "clear" };
      }
    });
  }

  async function begin(current: number, gate: Gate): Promise<void> {
    try {
      await capture.begin();
    } catch (cause) {
      switch (state.status) {
        case "idle":
        case "released":
          return;
        case "starting-cancel":
          if (state.generation !== current) {
            return;
          }

          settleIdle();
          invokeCancel(current);

          return;
        case "starting":
        case "starting-release":
        case "recording":
        case "finishing":
        case "abandoning":
          if (state.generation !== current) {
            return;
          }

          settleIdle();

          if (!gate.settled()) {
            gate.reject(listenError(cause));
          }

          return;
        default:
          return assertNever(state);
      }
    }

    switch (state.status) {
      case "idle":
      case "released":
      case "recording":
      case "finishing":
      case "abandoning":
        return;
      case "starting-cancel":
        if (state.generation !== current) {
          return;
        }

        settleIdle();
        invokeCancel(current);

        return;
      case "starting-release":
        if (state.generation !== current) {
          return;
        }

        state = { status: "finishing", generation: current, gate };
        void finish(current, gate);

        return;
      case "starting":
        if (state.generation !== current) {
          return;
        }

        state = { status: "recording", generation: current, gate };

        return;
      default:
        return assertNever(state);
    }
  }

  async function finish(current: number, gate: Gate): Promise<void> {
    let failure: Error | undefined;
    let text = "";

    try {
      text = await capture.finish();
    } catch (cause) {
      failure = listenError(cause);
    }

    switch (state.status) {
      case "idle":
      case "released":
      case "starting":
      case "starting-release":
      case "starting-cancel":
      case "recording":
        return;
      case "abandoning":
        if (state.generation !== current) {
          return;
        }

        settleIdle();

        return;
      case "finishing":
        if (state.generation !== current) {
          return;
        }

        settleIdle();

        if (gate.settled()) {
          return;
        }

        if (failure !== undefined) {
          gate.reject(failure);

          return;
        }

        gate.resolve({ text: text.trim() });

        return;
      default:
        return assertNever(state);
    }
  }

  function start(releaseRequested: boolean): Promise<Heard> {
    const tail =
      cancelQueue.status === "draining" ? cancelQueue.pending : undefined;

    generation += 1;
    const current = generation;
    const gate = openGate();

    state = releaseRequested
      ? { status: "starting-release", generation: current, gate }
      : { status: "starting", generation: current, gate };

    if (tail === undefined) {
      void begin(current, gate);
    } else {
      void tail.then(() => {
        if (generation !== current) {
          return;
        }

        switch (state.status) {
          case "idle":
            return;
          case "released":
          case "starting":
          case "starting-release":
          case "starting-cancel":
          case "recording":
          case "finishing":
          case "abandoning":
            void begin(current, gate);

            return;
          default:
            return assertNever(state);
        }
      });
    }

    return gate.promise;
  }

  return {
    release() {
      switch (state.status) {
        case "idle":
          state = { status: "released" };

          return;
        case "released":
        case "starting-release":
        case "starting-cancel":
        case "finishing":
        case "abandoning":
          return;
        case "starting":
          state = {
            status: "starting-release",
            generation: state.generation,
            gate: state.gate,
          };

          return;
        case "recording": {
          const current = state.generation;
          const gate = state.gate;

          state = { status: "finishing", generation: current, gate };
          void finish(current, gate);

          return;
        }

        default:
          return assertNever(state);
      }
    },
    cancel() {
      switch (state.status) {
        case "idle":
        case "released":
          state = { status: "idle" };

          return;
        case "starting":
        case "starting-release": {
          const gate = state.gate;

          state = {
            status: "starting-cancel",
            generation: state.generation,
            gate,
          };
          gate.reject(new Error("cancelled"));

          return;
        }

        case "starting-cancel":
          state.gate.reject(new Error("cancelled"));

          return;
        case "recording": {
          const current = state.generation;
          const gate = state.gate;

          gate.reject(new Error("cancelled"));
          settleIdle();
          invokeCancel(current);

          return;
        }

        case "finishing": {
          const current = state.generation;
          const gate = state.gate;

          gate.reject(new Error("cancelled"));
          state = { status: "abandoning", generation: current, gate };
          invokeCancel(current);

          return;
        }

        case "abandoning":
          state.gate.reject(new Error("cancelled"));

          return;

        default:
          return assertNever(state);
      }
    },
    listen() {
      switch (state.status) {
        case "idle":
          return start(false);
        case "released":
          return start(true);
        case "starting":
        case "starting-release":
        case "starting-cancel":
        case "recording":
        case "finishing":
        case "abandoning":
          return Promise.reject(new Error("already listening"));
        default:
          return assertNever(state);
      }
    },
  };
}

function openGate(): Gate {
  let resolve: (heard: Heard) => void = () => {};
  let reject: (error: Error) => void = () => {};
  let gateState: GateState = "pending";

  const settle = (apply: () => void) => {
    switch (gateState) {
      case "settled":
        return;
      case "pending":
        gateState = "settled";
        apply();

        return;
      default:
        return assertNever(gateState);
    }
  };

  const promise = new Promise<Heard>((succeed, fail) => {
    resolve = (heard) => {
      settle(() => {
        succeed(heard);
      });
    };

    reject = (error) => {
      settle(() => {
        fail(error);
      });
    };
  });

  return {
    promise,
    resolve,
    reject,
    settled: () => gateState === "settled",
  };
}

function listenError(cause: unknown): Error {
  if (cause instanceof Error) {
    return cause;
  }

  if (isMessage(cause)) {
    return new Error(cause);
  }

  return new Error("could not listen");
}

function isMessage(cause: unknown): cause is string {
  return Object.prototype.toString.call(cause) === "[object String]";
}

function assertNever(value: never): never {
  throw new Error("unexpected state", { cause: value });
}
