export const modelDeadlineMs = 60_000;

export type Deadline = {
  signal: AbortSignal;
  stop: () => void;
  cancelled: () => boolean;
  timedOut: () => boolean;
};

type DeadlineState =
  | { readonly status: "active" }
  | { readonly status: "cancelled" }
  | { readonly status: "timed-out" }
  | { readonly status: "stopped" };

type ClosedDeadline = Exclude<DeadlineState, { readonly status: "active" }>;

export function openDeadline(
  parent: AbortSignal,
  deadlineMs: number,
): Deadline {
  const controller = new AbortController();
  let state: DeadlineState = { status: "active" };
  let timer: ReturnType<typeof setTimeout> | undefined;

  const closeAs = (next: ClosedDeadline, abort: boolean) => {
    switch (state.status) {
      case "active":
        if (timer !== undefined) {
          clearTimeout(timer);
        }

        state = next;

        if (abort) {
          controller.abort();
        }

        return;
      case "cancelled":
      case "timed-out":
      case "stopped":
        return;
      default:
        return assertNever(state);
    }
  };

  timer = setTimeout(() => {
    closeAs({ status: "timed-out" }, true);
  }, deadlineMs);

  const onParent = () => {
    closeAs({ status: "cancelled" }, true);
  };

  if (parent.aborted) {
    closeAs({ status: "cancelled" }, true);
  } else {
    parent.addEventListener("abort", onParent, { once: true });
  }

  return {
    signal: controller.signal,
    stop() {
      clearTimeout(timer);
      parent.removeEventListener("abort", onParent);
      closeAs({ status: "stopped" }, false);
    },
    cancelled() {
      switch (state.status) {
        case "cancelled":
          return true;
        case "active":
        case "timed-out":
        case "stopped":
          return false;
        default:
          return assertNever(state);
      }
    },
    timedOut() {
      switch (state.status) {
        case "timed-out":
          return true;
        case "active":
        case "cancelled":
        case "stopped":
          return false;
        default:
          return assertNever(state);
      }
    },
  };
}

export function deadlineError(
  deadline: Deadline,
  timeout = "the model timed out",
): Error | undefined {
  if (deadline.cancelled()) {
    return new Error("cancelled");
  }

  if (deadline.timedOut()) {
    return new Error(timeout);
  }

  return undefined;
}

function assertNever(value: never): never {
  throw new Error("unexpected state", { cause: value });
}
