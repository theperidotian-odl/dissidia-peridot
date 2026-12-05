// The cycle clock: which cycle it is, and how far into it, from the wall clock. Cycle 1 starts at CYCLE.epoch; each
// cycle is 4 sessions of 8 hours followed by an 8-hour lull, so a full loop is about 40 hours.
import { CYCLE } from "./config.js";

const HOUR = 3_600_000;
export const CYCLE_MS = CYCLE.sessions * CYCLE.sessionHours * HOUR;
export const LOOP_MS = CYCLE_MS + CYCLE.lullHours * HOUR;

export interface ClockState {
  cycle: number; // 0 before cycle 1 starts
  startedAt: number; // epoch ms of this cycle's start
  into: number; // ms since the cycle started
  phase: "before" | "session" | "lull";
  session: number; // 1-4 during a session, 0 otherwise
  /** Events up to this many ms into the cycle are public: the last full hour that has passed. */
  revealUntil: number;
}

export function clockAt(now: number, epoch = Date.parse(CYCLE.epoch)): ClockState {
  if (now < epoch) return { cycle: 0, startedAt: epoch, into: now - epoch, phase: "before", session: 0, revealUntil: -1 };
  const k = Math.floor((now - epoch) / LOOP_MS);
  const startedAt = epoch + k * LOOP_MS;
  const into = now - startedAt;
  if (into >= CYCLE_MS) return { cycle: k + 1, startedAt, into, phase: "lull", session: 0, revealUntil: CYCLE_MS };
  return { cycle: k + 1, startedAt, into, phase: "session", session: Math.floor(into / (CYCLE.sessionHours * HOUR)) + 1, revealUntil: Math.floor(into / HOUR) * HOUR };
}
