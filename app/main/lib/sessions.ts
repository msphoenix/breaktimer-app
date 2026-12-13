import log from "electron-log";
import moment from "moment";
import { getSessionState, getSettings, setSessionState } from "./store";

// Work-session counting for long (Pomodoro-style) breaks. The count is the
// number of the work session currently in progress, starting at 1 each day.
// When the session in progress is the last before a long break
// (count >= longBreakInterval), the next break is a long one.

export interface SessionState {
  count: number;
  date: string; // YYYY-MM-DD, local time
}

export type BreakKind = "short" | "long";

function dayKey(now: moment.Moment): string {
  return now.format("YYYY-MM-DD");
}

export function currentSessionCount(
  state: SessionState,
  now: moment.Moment,
): number {
  // A new day starts over at session 1
  if (state.date !== dayKey(now)) {
    return 1;
  }
  return Math.max(1, state.count);
}

export function nextSessionState(
  state: SessionState,
  kind: BreakKind,
  interval: number,
  now: moment.Moment,
): SessionState {
  if (kind === "long") {
    return { count: 1, date: dayKey(now) };
  }
  // A short break during the last session (only possible via a short natural
  // break) keeps the long break due rather than counting past the interval.
  const count = Math.min(currentSessionCount(state, now) + 1, interval);
  return { count, date: dayKey(now) };
}

export function isLongBreaksEnabled(): boolean {
  return getSettings().longBreaksEnabled;
}

// Session number to display, e.g. 3 in "Session 3 of 4"
export function getSessionNumber(): number {
  const settings = getSettings();
  return Math.min(
    currentSessionCount(getSessionState(), moment()),
    settings.longBreakInterval,
  );
}

export function isLongBreakDue(): boolean {
  const settings = getSettings();
  return (
    settings.longBreaksEnabled &&
    currentSessionCount(getSessionState(), moment()) >=
      settings.longBreakInterval
  );
}

// Ends the work session in progress. Call where a break actually ends (taken,
// ended early or skipped) or a natural break is detected; not on snooze.
export function endSession(kind: BreakKind, context: string): void {
  const settings = getSettings();
  if (!settings.longBreaksEnabled) {
    return;
  }

  const next = nextSessionState(
    getSessionState(),
    kind,
    settings.longBreakInterval,
    moment(),
  );
  setSessionState(next);
  log.info(
    `Work session ended [${context}] [break=${kind}] [nextSession=${next.count}/${settings.longBreakInterval}]`,
  );
}

// A natural break (idle, screen locked, computer asleep) counts as the long
// break if it lasted at least the long break length.
export function endSessionAfterNaturalBreak(awaySeconds: number): void {
  const settings = getSettings();
  const kind: BreakKind =
    awaySeconds >= settings.longBreakLengthSeconds ? "long" : "short";
  endSession(kind, `natural break ${Math.round(awaySeconds)}s`);
}

export function resetSessions(): void {
  setSessionState({ count: 1, date: dayKey(moment()) });
  log.info("Work sessions reset");
}
