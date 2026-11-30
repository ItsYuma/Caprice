import type { PushListener } from "@caprice/voice";

export type PaceName = "hear" | "reply" | "voice";

export type PaceMark = {
  name: PaceName;
  ms: number;
};

export type PaceNote = {
  begin: (name: PaceName) => void;
  end: (name: PaceName, ms: number) => void;
};

export type PaceSlot = {
  current: PaceNote;
};

type PaceState =
  | { readonly status: "idle" }
  | { readonly status: "listening" }
  | { readonly status: "hearing"; readonly releasedAt: number };

export function paceListener(
  listener: PushListener,
  note: PaceSlot,
  now: () => number,
): PushListener {
  let state: PaceState = { status: "idle" };

  return {
    cancel() {
      listener.cancel();
    },
    release() {
      switch (state.status) {
        case "listening":
        case "hearing":
          try {
            const releasedAt = now();

            note.current.begin("hear");

            if (releasedAt > 0) {
              state = { status: "hearing", releasedAt };
            } else {
              state = { status: "listening" };
            }
          } catch {
            state = { status: "listening" };
          }

          break;
        case "idle":
          break;
        default:
          assertNever(state);
      }

      listener.release();
    },
    async listen() {
      if (state.status === "idle") {
        state = { status: "listening" };
      }

      try {
        return await listener.listen();
      } finally {
        switch (state.status) {
          case "hearing": {
            const releasedAt = state.releasedAt;

            state = { status: "idle" };

            let elapsed: number | undefined;

            try {
              elapsed = Math.max(0, now() - releasedAt);
            } catch {
              break;
            }

            note.current.end("hear", elapsed);

            break;
          }

          case "listening":
            state = { status: "idle" };

            break;
          default:
            assertNever(state);
        }
      }
    },
  };
}

function assertNever(state: never): never {
  throw new Error(`unexpected pace state ${String(state)}`);
}
