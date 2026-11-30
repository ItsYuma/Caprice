import { radioReply } from "./radio.ts";

const playbackFailed = "could not play speech";

const playheadSeconds = 0.032;

const deviceLimit = 1500;

export type Frame = {
  live: boolean;
  samples: Float32Array;
  rate: number;
  heard: number;
};

const hearers = new Set<(frame: Frame) => void>();

type PlaybackState =
  | { readonly status: "idle"; readonly generation: number }
  | {
      readonly status: "opening";
      readonly generation: number;
      readonly context: AudioContext;
    }
  | {
      readonly status: "playing";
      readonly generation: number;
      readonly stop: () => void;
    };

type SettleState = "pending" | "settled";

type DeviceClaim =
  | { readonly status: "none" }
  | { readonly status: "open"; readonly context: AudioContext };

let playback: PlaybackState = { status: "idle", generation: 0 };
let shown = restFrame();

function isCurrent(mine: number): boolean {
  return playback.generation === mine;
}

function claimPlayback(): number {
  const mine = playback.generation + 1;
  const previous = playback.status === "playing" ? playback.stop : undefined;

  playback = { status: "idle", generation: mine };
  previous?.();

  return mine;
}

export function heardAt(
  startedAt: number,
  duration: number,
  now: number,
): number {
  if (!(duration > 0)) {
    return now < startedAt ? 0 : 1;
  }

  const elapsed = (now - startedAt) / duration;

  if (elapsed <= 0) {
    return 0;
  }

  if (elapsed >= 1) {
    return 1;
  }

  return elapsed;
}

export function amplitudeAt(
  samples: Float32Array,
  rate: number,
  heard: number,
): number {
  if (samples.length === 0 || !(rate > 0) || !(heard > 0)) {
    return 0;
  }

  const end = Math.min(
    samples.length,
    Math.max(0, Math.round(heard * samples.length)),
  );

  const width = Math.max(1, Math.round(rate * playheadSeconds));
  const start = Math.max(0, end - width);
  let peak = 0;

  for (let index = start; index < end; index += 1) {
    const absolute = Math.abs(samples[index] ?? 0);

    if (absolute > peak) {
      peak = absolute;
    }
  }

  if (peak > 1) {
    return 1;
  }

  return peak;
}

export function subscribePlayback(hear: (frame: Frame) => void): () => void {
  hearers.add(hear);
  hear(shown);

  return () => {
    hearers.delete(hear);
  };
}

export function stopPlayback(): void {
  const stop = playback.status === "playing" ? playback.stop : undefined;

  playback = { status: "idle", generation: playback.generation + 1 };
  stop?.();
  publish(restFrame());
}

export async function playSpeech(
  bytes: Uint8Array,
  signal?: AbortSignal,
  limit = deviceLimit,
): Promise<void> {
  if (signal?.aborted) {
    throw new Error("cancelled");
  }

  if (bytes.byteLength === 0) {
    return;
  }

  const mine = claimPlayback();

  const onAbort = () => {
    if (isCurrent(mine)) {
      stopPlayback();
    }
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  let claim: DeviceClaim = { status: "none" };

  const own = (context: AudioContext) => {
    claim = { status: "open", context };

    if (isCurrent(mine)) {
      playback = { status: "opening", generation: mine, context };
    }
  };

  const releaseDevice = async () => {
    if (claim.status !== "open") {
      return;
    }

    const context = claim.context;

    claim = { status: "none" };

    if (playback.status === "opening" && playback.context === context) {
      playback = { status: "idle", generation: playback.generation };
    }

    await closeContext(context);
  };

  try {
    const opened = await firstReady(
      openDevice(bytes, mine, own, signal),
      limit,
      signal,
    );

    if (opened === undefined) {
      await releaseDevice();
      throwIfCancelled(signal);

      if (!isCurrent(mine)) {
        return;
      }

      await playClip(bytes, mine);
      throwIfCancelled(signal);

      return;
    }

    if (opened === "stale") {
      return;
    }

    await playBuffer(opened.context, opened.audio, mine);
    throwIfCancelled(signal);
  } catch (error) {
    if (isCurrent(mine)) {
      publish(restFrame());
    }

    if (isCancelled(error) || isPlaybackFailure(error)) {
      throw error;
    }

    throw new Error(playbackFailed);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await releaseDevice();
  }
}

type Opened = {
  context: AudioContext;
  audio: AudioBuffer;
};

function firstReady<T>(
  pending: Promise<T>,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    let settle: SettleState = "pending";

    const finish = (run: () => void) => {
      if (settle === "settled") {
        return;
      }

      settle = "settled";
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      run();
    };

    const onAbort = () => {
      finish(() => {
        reject(new Error("cancelled"));
      });
    };

    const timer = setTimeout(() => {
      finish(() => {
        resolve(undefined);
      });
    }, limit);

    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
    }

    pending.then(
      (value) => {
        finish(() => {
          resolve(value);
        });
      },
      (error) => {
        finish(() => {
          reject(error);
        });
      },
    );
  });
}

async function openDevice(
  bytes: Uint8Array,
  mine: number,
  own: (context: AudioContext) => void,
  signal: AbortSignal | undefined,
): Promise<Opened | "stale"> {
  const context = new AudioContext();

  own(context);
  await resumeContext(context);
  throwIfCancelled(signal);

  if (!isCurrent(mine)) {
    return "stale";
  }

  const audio = await context.decodeAudioData(copiedBytes(bytes));
  throwIfCancelled(signal);

  if (!isCurrent(mine)) {
    return "stale";
  }

  return { context, audio };
}

function playClip(bytes: Uint8Array, mine: number): Promise<void> {
  if (!isCurrent(mine)) {
    return Promise.resolve();
  }

  const url = URL.createObjectURL(
    new Blob([copiedBytes(bytes)], { type: "audio/wav" }),
  );

  const audio = new Audio(url);

  return new Promise((resolve, reject) => {
    let settle: SettleState = "pending";

    const finish = (failed: boolean) => {
      if (settle === "settled") {
        return;
      }

      settle = "settled";

      if (
        playback.status === "playing" &&
        playback.stop === stop &&
        playback.generation === mine
      ) {
        playback = { status: "idle", generation: mine };
      }

      URL.revokeObjectURL(url);

      if (isCurrent(mine)) {
        publish(restFrame());
      }

      if (failed) {
        reject(new Error(playbackFailed));

        return;
      }

      resolve();
    };

    const stop = () => {
      audio.pause();
      finish(false);
    };

    if (isCurrent(mine)) {
      playback = { status: "playing", generation: mine, stop };
    }

    audio.addEventListener("ended", () => {
      finish(false);
    });
    audio.addEventListener("error", () => {
      finish(true);
    });

    void audio.play().then(
      () => undefined,
      () => {
        finish(true);
      },
    );

    if (settle === "pending" && isCurrent(mine)) {
      publish({
        live: true,
        samples: new Float32Array(),
        rate: 0,
        heard: 0,
      });
    }
  });
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("cancelled");
  }
}

function isCancelled(value: unknown): value is Error {
  return value instanceof Error && value.message === "cancelled";
}

function publish(frame: Frame): void {
  shown = frame;

  for (const hear of hearers) {
    hear(frame);
  }
}

function restFrame(): Frame {
  return {
    live: false,
    samples: new Float32Array(),
    rate: 0,
    heard: 0,
  };
}

function copiedBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);

  return copy;
}

function coloredBuffer(context: AudioContext, audio: AudioBuffer): AudioBuffer {
  const rate = audio.sampleRate;
  const channels = audio.numberOfChannels;

  if (!(rate > 0) || audio.length === 0 || channels < 1) {
    return audio;
  }

  const colored: Float32Array[] = [];
  let length = 0;

  for (let channel = 0; channel < channels; channel += 1) {
    const next = radioReply(audio.getChannelData(channel), rate);
    colored.push(next);
    length = next.length;
  }

  const buffer = context.createBuffer(channels, length, rate);

  for (let channel = 0; channel < channels; channel += 1) {
    const next = colored[channel];

    if (next !== undefined) {
      buffer.getChannelData(channel).set(next);
    }
  }

  return buffer;
}

function playBuffer(
  context: AudioContext,
  audio: AudioBuffer,
  mine: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const source = context.createBufferSource();
    let frameId: number | undefined;
    let settle: SettleState = "pending";

    const stopClock = () => {
      if (frameId === undefined) {
        return;
      }

      cancelAnimationFrame(frameId);
      frameId = undefined;
    };

    const finish = (failed: boolean) => {
      if (settle === "settled") {
        return;
      }

      settle = "settled";
      stopClock();
      source.onended = null;
      source.disconnect();

      if (isCurrent(mine)) {
        playback = { status: "idle", generation: mine };
        publish(restFrame());
      }

      if (failed) {
        reject(new Error(playbackFailed));

        return;
      }

      resolve();
    };

    const stop = () => {
      try {
        source.stop();
      } catch {
        finish(false);
      }
    };

    if (isCurrent(mine)) {
      playback = { status: "playing", generation: mine, stop };
    }

    source.onended = () => {
      finish(false);
    };

    try {
      const playable = coloredBuffer(context, audio);
      const samples = playable.getChannelData(0).slice();
      const rate = playable.sampleRate;
      const duration = playable.duration;
      const startedAt = context.currentTime;
      source.buffer = playable;
      source.connect(context.destination);
      source.start();

      const tick = () => {
        if (settle === "settled" || !isCurrent(mine)) {
          return;
        }

        const heard = heardAt(startedAt, duration, context.currentTime);
        publish({ live: true, samples, rate, heard });

        if (heard < 1) {
          frameId = requestAnimationFrame(tick);
        }
      };

      tick();
    } catch {
      finish(true);
    }
  });
}

function resumeContext(context: AudioContext): Promise<void> {
  if (context.state === "running") {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settle: SettleState = "pending";
    let frames = 0;

    const succeed = () => {
      if (settle === "settled") {
        return;
      }

      settle = "settled";
      resolve();
    };

    const fail = () => {
      if (settle === "settled") {
        return;
      }

      settle = "settled";
      reject(new Error(playbackFailed));
    };

    context.resume().then(
      () => {
        if (context.state === "suspended" || context.state === "closed") {
          fail();

          return;
        }

        succeed();
      },
      () => {
        fail();
      },
    );

    const watch = () => {
      if (settle === "settled") {
        return;
      }

      if (context.state === "running") {
        succeed();

        return;
      }

      frames += 1;

      if (
        frames >= 30 &&
        (context.state === "suspended" || context.state === "closed")
      ) {
        fail();

        return;
      }

      requestAnimationFrame(watch);
    };

    try {
      requestAnimationFrame(watch);
    } catch {
      return;
    }
  });
}

async function closeContext(context: AudioContext): Promise<void> {
  await context.close().then(
    () => undefined,
    () => undefined,
  );
}

function isPlaybackFailure(value: unknown): value is Error {
  return value instanceof Error && value.message === playbackFailed;
}
