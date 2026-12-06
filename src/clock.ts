// The cycle calendar (DECIDED by Peridot 2026-12-05): one cycle a week. Session k runs 6 AM to 2 PM Eastern on the k-th
// session day (Monday to Thursday); the war is paused between sessions; Friday to Sunday is the lull. Cycle 1 is the week
// of CYCLE.firstMonday. Sim time ("ms into the cycle") only advances during sessions: session k covers (k-1)*8h to k*8h.
import { CYCLE } from "./config.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const SESSION_MS = CYCLE.sessionHours * HOUR;
export const CYCLE_MS = CYCLE.sessions * SESSION_MS;

export interface ClockState {
  cycle: number; // 0 before cycle 1 starts
  phase: "before" | "session" | "paused" | "lull";
  session: number; // the session running (session) or last finished (paused); 0 otherwise
  /** Events up to this many ms of sim time are public: the last full hour that has passed. */
  revealUntil: number;
  /** Wall-clock start of each session of this cycle. */
  sessionStarts: number[];
  /** Wall-clock start of the next session (of this cycle or the next one). */
  nextSessionAt: number;
}

/** Offset of the time zone from UTC at an instant, in ms (e.g. -5h for Eastern in winter). */
function tzOffset(at: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** The instant of a local wall time in the cycle time zone (handles daylight saving). */
export function localTime(y: number, m: number, d: number, h: number, timeZone = CYCLE.timeZone): number {
  const guess = Date.UTC(y, m, d, h);
  let t = guess - tzOffset(guess, timeZone);
  t = guess - tzOffset(t, timeZone);
  return t;
}

/** Session start times of cycle n (1-based). */
export function sessionStarts(n: number): number[] {
  const [y, m, d] = CYCLE.firstMonday.split("-").map(Number) as [number, number, number];
  const monday = Date.UTC(y, m - 1, d) + (n - 1) * 7 * DAY;
  return CYCLE.sessionDays.slice(0, CYCLE.sessions).map((dow) => {
    const day = new Date(monday + (dow - 1) * DAY);
    return localTime(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), CYCLE.sessionStartHour);
  });
}

export function clockAt(now: number): ClockState {
  const first = sessionStarts(1);
  if (now < first[0]!) return { cycle: 0, phase: "before", session: 0, revealUntil: -1, sessionStarts: first, nextSessionAt: first[0]! };
  // The cycle whose first session is the latest one at or before now.
  let n = Math.max(1, Math.floor((now - first[0]!) / (7 * DAY)) + 1);
  while (sessionStarts(n + 1)[0]! <= now) n++;
  while (n > 1 && sessionStarts(n)[0]! > now) n--;
  const starts = sessionStarts(n);
  let done = 0; // sessions fully over
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k]!;
    if (now >= s && now < s + SESSION_MS) {
      const into = now - s;
      return { cycle: n, phase: "session", session: k + 1, revealUntil: k * SESSION_MS + Math.floor(into / HOUR) * HOUR, sessionStarts: starts, nextSessionAt: s + Math.ceil((into + 1) / HOUR) * HOUR };
    }
    if (now >= s + SESSION_MS) done = k + 1;
  }
  if (done >= CYCLE.sessions) return { cycle: n, phase: "lull", session: 0, revealUntil: CYCLE_MS, sessionStarts: starts, nextSessionAt: sessionStarts(n + 1)[0]! };
  return { cycle: n, phase: "paused", session: done, revealUntil: done * SESSION_MS, sessionStarts: starts, nextSessionAt: starts[done]! };
}

/** When cycle n's draft is picked and announced: the Sunday (CYCLE.draftRevealDay) before its first session, local time. */
export function draftRevealAt(n: number): number {
  const [y, m, d] = CYCLE.firstMonday.split("-").map(Number) as [number, number, number];
  const monday = Date.UTC(y, m - 1, d) + (n - 1) * 7 * DAY;
  const back = (1 - CYCLE.draftRevealDay + 7) % 7 || 7; // days from the reveal day back to Monday
  const day = new Date(monday - back * DAY);
  return localTime(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), CYCLE.draftRevealHour);
}

/** Sim time (ms into cycle n) at a wall-clock instant: it runs during sessions and stands still between them. */
export function simAt(n: number, wall: number): number {
  const starts = sessionStarts(n);
  let t = 0;
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k]!;
    if (wall >= s + SESSION_MS) t = (k + 1) * SESSION_MS;
    else if (wall >= s) return k * SESSION_MS + (wall - s);
  }
  return t;
}
