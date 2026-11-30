import { useEffect, useRef, useState } from "react";

import type { PaceName } from "./pace.ts";
import { amplitudeAt, subscribePlayback, type Frame } from "./playback.ts";
import {
  bindTalkButton,
  talkChordShortcuts,
  type TalkHold,
  type TalkPhase,
} from "./talk.ts";

export type PresenceMode = "idle" | "listening" | "thinking" | "speaking";

export type PresenceProps = {
  phase: TalkPhase;
  hold: TalkHold | undefined;
  hint: string;
  problem: string;
  credit: string;
  step: PaceName | "";
  drag: () => void;
};

export function Presence(props: PresenceProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const frame = useRef<Frame>(resting());
  const [speaking, setSpeaking] = useState(false);
  const mode = presenceMode(props.phase, speaking);
  const status = presenceStatus(mode, props.step);

  useEffect(() => {
    return subscribePlayback((next) => {
      frame.current = next;
      setSpeaking((current) => (current === next.live ? current : next.live));
    });
  }, []);

  useEffect(() => {
    const node = button.current;

    if (node === null || props.hold === undefined) {
      return;
    }

    return bindTalkButton(node, props.hold, props.drag);
  }, [props.hold, props.drag]);

  useEffect(() => {
    let frameId = 0;

    const tick = (now: number) => {
      paintPresence(canvas.current, frame.current, mode, now);
      frameId = requestAnimationFrame(tick);
    };

    frameId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [mode]);

  return (
    <button
      ref={button}
      id="talk"
      type="button"
      data-phase={props.phase}
      data-mode={mode}
      aria-label="Hold to talk"
      aria-keyshortcuts={talkChordShortcuts()}
      title={props.hint}
    >
      <div className="hud">
        <div className="hud-chamfer-box">
          <div className="hud-chamfer-box-inner">
            <div className="hud-copy">
              {status.length > 0 ? (
                <p className="tag">
                  <span
                    className={mode === "listening" ? "listen" : "processing"}
                  >
                    {status}
                  </span>
                </p>
              ) : null}
              {mode === "thinking" && props.step.length === 0 ? (
                <Thinking />
              ) : null}
              {mode === "speaking" ? (
                <canvas ref={canvas} className="wave" aria-hidden="true" />
              ) : null}
              {props.problem.length > 0 ? (
                <p id="problem">{props.problem}</p>
              ) : null}
              {props.credit.length > 0 ? (
                <p id="voice-credit">{props.credit}</p>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </button>
  );
}

function presenceStatus(mode: PresenceMode, step: string): string {
  switch (mode) {
    case "listening":
      return "[LISTENING...]";
    case "thinking":
      return step.length > 0 ? `[${step.toUpperCase()}...]` : "[PROCESSING...]";
    case "speaking":
    case "idle":
      return "";
    default:
      return unexpectedMode(mode);
  }
}

function Thinking() {
  const [dots, setDots] = useState(".");

  useEffect(() => {
    const frames = [".", "..", "..."];
    let index = 0;

    const timer = setInterval(() => {
      index = (index + 1) % frames.length;
      setDots(frames[index] ?? ".");
    }, 350);

    return () => {
      clearInterval(timer);
    };
  }, []);

  return (
    <p className="line">
      <span id="thinking">thinking</span>
      <span className="dots">{dots}</span>
      <span className="caret" />
    </p>
  );
}

export function presenceMode(
  phase: TalkPhase,
  speaking: boolean,
): PresenceMode {
  if (speaking) {
    return "speaking";
  }

  if (phase === "listening") {
    return "listening";
  }

  if (phase === "busy") {
    return "thinking";
  }

  return "idle";
}

export function wavePhase(mode: PresenceMode, now: number): number {
  if (prefersStill()) {
    return 0;
  }

  switch (mode) {
    case "speaking":
      return now / 140;
    case "listening":
      return now / 220;
    case "thinking":
      return now / 640;
    case "idle":
      return now / 1100;
    default:
      return unexpectedMode(mode);
  }
}

export function sineAmplitude(mode: PresenceMode, frame: Frame): number {
  switch (mode) {
    case "speaking":
      return amplitudeAt(frame.samples, frame.rate, frame.heard);
    case "listening":
      return 0.42;
    case "thinking":
      return 0.18;
    case "idle":
      return 0.07;
    default:
      return unexpectedMode(mode);
  }
}

export function sineOffset(
  width: number,
  x: number,
  phase: number,
  reach: number,
): number {
  if (!(width > 0)) {
    return 0;
  }

  return Math.sin((x / width) * Math.PI * 2 * 2.5 + phase) * reach;
}

export type WavePen = {
  clearRect: (x: number, y: number, width: number, height: number) => void;
  beginPath: () => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  stroke: () => void;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
};

export function drawWave(
  context: WavePen,
  width: number,
  height: number,
  mode: PresenceMode,
  amplitude: number,
  phase: number,
): void {
  if (width < 2 || height < 2) {
    return;
  }

  context.clearRect(0, 0, width, height);
  const mid = height / 2;
  const level = waveLevel(amplitude);
  const reach = mid * 0.82 * level;
  const steps = width > 240 ? 240 : Math.floor(width);

  context.lineWidth = Math.max(2, Math.round(height / 28));
  context.lineCap = "round";
  context.strokeStyle = waveColor(mode);
  context.beginPath();

  for (let step = 0; step <= steps; step += 1) {
    const x = (step * (width - 1)) / steps;
    const y = mid + sineOffset(width, x, phase, reach);

    if (step === 0) {
      context.moveTo(x, y);
    } else {
      context.lineTo(x, y);
    }
  }

  context.stroke();
}

function waveLevel(amplitude: number): number {
  if (amplitude > 1) {
    return 1;
  }

  if (amplitude < 0) {
    return 0;
  }

  return amplitude;
}

function waveColor(mode: PresenceMode): string {
  switch (mode) {
    case "idle":
      return "#5c6b7a";
    case "listening":
    case "thinking":
    case "speaking":
      return "#00f0ff";
    default:
      return unexpectedMode(mode);
  }
}

function unexpectedMode(mode: never): never {
  throw new Error(`unexpected presence mode ${String(mode)}`);
}

function resting(): Frame {
  return {
    live: false,
    samples: new Float32Array(),
    rate: 0,
    heard: 0,
  };
}

function paintPresence(
  canvas: HTMLCanvasElement | null,
  frame: Frame,
  mode: PresenceMode,
  now: number,
): void {
  if (canvas === null) {
    return;
  }

  const amplitude = sineAmplitude(mode, frame);

  const context = canvas.getContext("2d");

  if (context === null) {
    return;
  }

  const size = bitmapSize(canvas);
  drawWave(
    context,
    size.width,
    size.height,
    mode,
    amplitude,
    wavePhase(mode, now),
  );
}

function bitmapSize(canvas: HTMLCanvasElement) {
  const bounds = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const measuredWidth = Math.round(bounds.width * scale);
  const measuredHeight = Math.round(bounds.height * scale);
  const width = measuredWidth >= 2 ? measuredWidth : canvas.width;
  const height = measuredHeight >= 2 ? measuredHeight : canvas.height;

  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  return { width, height };
}

function prefersStill(): boolean {
  const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");

  return media !== undefined && media.matches;
}
