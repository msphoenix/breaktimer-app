import { PowerMonitor } from "electron";
import log from "electron-log";
import moment from "moment";
import { BreakTime } from "../../types/breaks";
import { IpcChannel } from "../../types/ipc";
import {
  DayConfig,
  NotificationType,
  Settings,
  SoundType,
} from "../../types/settings";
import { sendIpc } from "./ipc";
import { showNotification } from "./notifications";
import {
  endSession,
  endSessionAfterNaturalBreak,
  getSessionNumber,
  isLongBreakDue,
  resetSessions,
} from "./sessions";
import { getSettings, isWorkingHoursOverrideActive } from "./store";
import { buildTray, updateTrayTitleEverySecond } from "./tray";
import { createBreakWindows } from "./windows";

// Helper function to strip HTML tags from text
function stripHtml(html: string): string {
  // First convert <br> tags to spaces
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .trim();
}

type SystemIdleMonitor = Pick<PowerMonitor, "getSystemIdleState">;

let powerMonitor: SystemIdleMonitor;
let breakTime: BreakTime = null;
let havingBreak = false;
let postponedCount = 0;
let idleStart: Date | null = null;
let lockStart: Date | null = null;
let lastTick: Date | null = null;
let startedFromTray = false;
// Whether the break in progress (or about to start) is a long break. Decided
// when the break starts, so a snoozed long break comes back as a long break.
let currentBreakIsLong = false;
// Work session the break in progress follows (null when long breaks are off)
let currentBreakSession: number | null = null;
// Start of the current time away (idle, locked or asleep), for counting
// natural breaks towards long-break sessions.
let awayStart: Date | null = null;
// While paused (right-click on the macOS menu bar icon), the remaining work
// time is frozen here and breakTime is null. pausedDay is the day the pause
// started: a pause ends automatically on a new day.
let pausedRemainingMs: number | null = null;
let pausedDay: string | null = null;

let lastCompletedBreakTime: Date | null = new Date();
let currentBreakStartTime: Date | null = null;

export function getBreakTime(): BreakTime {
  return breakTime;
}

export function isPaused(): boolean {
  return pausedRemainingMs !== null;
}

export function getPausedRemainingMs(): number | null {
  return pausedRemainingMs;
}

function dayKey(date: moment.Moment): string {
  return date.format("YYYY-MM-DD");
}

function endPause(context: string): void {
  pausedRemainingMs = null;
  pausedDay = null;
  log.info(`Pause ended [${context}]`);
}

export function getBreakLengthSeconds(): number {
  const settings: Settings = getSettings();
  return currentBreakIsLong
    ? settings.longBreakLengthSeconds
    : settings.breakLengthSeconds;
}

export function isCurrentBreakLong(): boolean {
  return currentBreakIsLong;
}

export function getCurrentBreakSession(): number | null {
  return currentBreakSession;
}

function endCurrentBreakSession(context: string): void {
  endSession(currentBreakIsLong ? "long" : "short", context);
  currentBreakIsLong = false;
}

export function getTimeSinceLastBreak(): number | null {
  const now = moment();
  const lastBreak = moment(lastCompletedBreakTime);
  return now.diff(lastBreak, "seconds");
}

export function getTimeSinceLastCompletedBreak(): number | null {
  const now = moment();
  const lastBreak = moment(lastCompletedBreakTime);
  return now.diff(lastBreak, "seconds");
}

export function startBreakTracking(): void {
  currentBreakStartTime = new Date();
}

export function resetTimeSinceLastBreak(context: string): void {
  lastCompletedBreakTime = new Date();
  log.info(context);
  buildTray();
}

function markBreakCompleted(context: string): void {
  resetTimeSinceLastBreak(context);
  currentBreakStartTime = null;
}

export function completeBreakTracking(breakDurationMs: number): void {
  if (!currentBreakStartTime) return;

  const requiredSeconds = getBreakLengthSeconds();
  const requiredDurationMs = requiredSeconds * 1000;
  const halfRequiredDuration = requiredDurationMs / 2;

  if (breakDurationMs >= halfRequiredDuration) {
    markBreakCompleted(
      `Break completed [duration=${Math.round(
        breakDurationMs / 1000,
      )}s] [required=${requiredSeconds}s]`,
    );
  } else {
    log.info(
      `Break too short [duration=${Math.round(
        breakDurationMs / 1000,
      )}s] [required=${requiredSeconds}s]`,
    );
  }

  currentBreakStartTime = null;
}

function zeroPad(n: number) {
  const nStr = String(n);
  return nStr.length === 1 ? `0${nStr}` : nStr;
}

function getSecondsFromSettings(seconds: number): number {
  return seconds || 1; // can't be 0
}

function getIdleResetSeconds(): number {
  const settings: Settings = getSettings();
  return getSecondsFromSettings(settings.idleResetLengthSeconds);
}

function getBreakSeconds(): number {
  const settings: Settings = getSettings();
  return getSecondsFromSettings(settings.breakFrequencySeconds);
}

function createIdleNotification() {
  const settings: Settings = getSettings();

  if (!settings.idleResetEnabled || idleStart === null) {
    return;
  }

  let idleSeconds = Number(((+new Date() - +idleStart) / 1000).toFixed(0));
  let idleMinutes = 0;
  let idleHours = 0;

  if (idleSeconds > 60) {
    idleMinutes = Math.floor(idleSeconds / 60);
    idleSeconds -= idleMinutes * 60;
  }

  if (idleMinutes > 60) {
    idleHours = Math.floor(idleMinutes / 60);
    idleMinutes -= idleHours * 60;
  }

  if (settings.idleResetNotification) {
    showNotification(
      "Break automatically detected",
      `Away for ${zeroPad(idleHours)}:${zeroPad(idleMinutes)}:${zeroPad(
        idleSeconds,
      )}`,
    );
  }
}

export function scheduleNextBreak(isPostpone = false): void {
  const settings: Settings = getSettings();

  if (idleStart) {
    createIdleNotification();
    idleStart = null;
    postponedCount = 0;

    resetTimeSinceLastBreak("Break auto-detected via idle reset");
  }

  const seconds = isPostpone
    ? settings.postponeLengthSeconds
    : settings.breakFrequencySeconds;

  breakTime = moment().add(seconds, "seconds");

  log.info(
    `Scheduling next break [isPostpone=${isPostpone}] [seconds=${seconds}] [postponeLength=${settings.postponeLengthSeconds}] [frequency=${settings.breakFrequencySeconds}] [scheduledFor=${breakTime.format("HH:mm:ss")}]`,
  );

  buildTray();
}

export function endPopupBreak(): void {
  if (currentBreakStartTime) {
    const breakDurationMs = Date.now() - currentBreakStartTime.getTime();
    completeBreakTracking(breakDurationMs);
  }

  log.info("Break ended");

  // After a snooze or skip, the window closes with havingBreak already false:
  // postponeBreak has handled the session then. Otherwise the break was taken,
  // ended early, or closed by disabling breaks, which all end the session.
  if (havingBreak) {
    endCurrentBreakSession("break ended");
  }

  const existingBreakTime = breakTime;
  const now = moment();
  havingBreak = false;
  startedFromTray = false;

  // If there's no future break scheduled, create a normal break
  if (!existingBreakTime || existingBreakTime <= now) {
    postponedCount = 0;
    breakTime = null;
    scheduleNextBreak();
  }
  // If there's already a future break scheduled (from snooze/skip), keep it

  buildTray();
}

export function getAllowPostpone(): boolean {
  const settings = getSettings();
  return !settings.postponeLimit || postponedCount < settings.postponeLimit;
}

export function postponeBreak(action = "snoozed"): void {
  postponedCount++;
  havingBreak = false;
  log.info(`Break ${action} [count=${postponedCount}]`);

  if (action === "skipped") {
    endCurrentBreakSession("break skipped");
    log.info("Creating break with normal frequency");
    scheduleNextBreak();
  } else {
    log.info("Creating break with postpone length");
    scheduleNextBreak(true);
  }
}

function doBreak(): void {
  havingBreak = true;
  currentBreakIsLong = isLongBreakDue();
  currentBreakSession = getSettings().longBreaksEnabled
    ? getSessionNumber()
    : null;

  const settings: Settings = getSettings();
  log.info(
    `Break started [type=${settings.notificationType}] [long=${currentBreakIsLong}]`,
  );

  if (
    settings.notificationType === NotificationType.Notification ||
    settings.immediatelyStartBreaks ||
    startedFromTray
  ) {
    startBreakTracking();
  }

  if (settings.notificationType === NotificationType.Notification) {
    showNotification(
      currentBreakIsLong ? "Time for a long break!" : "Time for a break!",
      stripHtml(settings.breakMessage),
    );
    if (settings.soundType !== SoundType.None) {
      sendIpc(
        IpcChannel.SoundStartPlay,
        settings.soundType,
        settings.breakSoundVolume,
      );
    }
    markBreakCompleted("Break completed [type=notification]");
    endCurrentBreakSession("notification break");
    havingBreak = false;
    scheduleNextBreak();
  }

  if (settings.notificationType === NotificationType.Popup) {
    createBreakWindows();
  }

  buildTray();
}

function checkInWorkingHoursAt(
  now: moment.Moment,
  settings: Settings,
): boolean {
  if (!settings.workingHoursEnabled) {
    return true;
  }

  const currentMinutes = now.hours() * 60 + now.minutes();
  const dayOfWeek = now.day();

  const dayMap: { [key: number]: DayConfig["key"] } = {
    0: "workingHoursSunday",
    1: "workingHoursMonday",
    2: "workingHoursTuesday",
    3: "workingHoursWednesday",
    4: "workingHoursThursday",
    5: "workingHoursFriday",
    6: "workingHoursSaturday",
  };

  const todaySettings = settings[dayMap[dayOfWeek]];

  if (!todaySettings.enabled) {
    return false;
  }

  return todaySettings.ranges.some(
    (range) =>
      currentMinutes >= range.fromMinutes && currentMinutes <= range.toMinutes,
  );
}

// Working hours as configured in settings, ignoring any tray override.
export function checkInScheduledWorkingHours(): boolean {
  return checkInWorkingHoursAt(moment(), getSettings());
}

// Whether breaks should currently run, taking the tray override into account.
export function checkInWorkingHours(): boolean {
  return isWorkingHoursOverrideActive() || checkInScheduledWorkingHours();
}

enum IdleState {
  Active = "active",
  Idle = "idle",
  Locked = "locked",
  Unknown = "unknown",
}

export function checkIdle(): boolean {
  const settings: Settings = getSettings();

  const state: IdleState = powerMonitor.getSystemIdleState(
    getIdleResetSeconds(),
  ) as IdleState;

  if (state === IdleState.Locked) {
    if (!lockStart) {
      lockStart = new Date();
      return false;
    } else {
      const lockSeconds = Number(
        ((+new Date() - +lockStart) / 1000).toFixed(0),
      );
      return lockSeconds > getIdleResetSeconds();
    }
  }

  lockStart = null;

  if (!settings.idleResetEnabled) {
    return false;
  }

  return state === IdleState.Idle;
}

export function isHavingBreak(): boolean {
  return havingBreak;
}

function checkShouldHaveBreak(): boolean {
  const settings: Settings = getSettings();
  const inWorkingHours = checkInWorkingHours();
  const idle = checkIdle();

  return !havingBreak && settings.breaksEnabled && inWorkingHours && !idle;
}

function checkBreak(): void {
  const now = moment();

  if (breakTime !== null && now > breakTime) {
    doBreak();
  }
}

export function startBreakNow(): void {
  if (pausedRemainingMs !== null) {
    endPause("break started from tray");
  }
  startedFromTray = true;
  breakTime = moment();
  doBreak();
}

export function wasStartedFromTray(): boolean {
  return startedFromTray;
}

// "Reset sessions" from the tray: back to session 1, and restart the work
// timer if breaks are currently being scheduled.
export function resetSessionsAndWorkTimer(): void {
  resetSessions();

  if (pausedRemainingMs !== null) {
    // Restarting the work timer also ends a pause
    endPause("sessions reset");
    resetTimeSinceLastBreak("Reset time since last break [reset-sessions]");
    scheduleNextBreak();
  } else if (breakTime !== null && !havingBreak) {
    resetTimeSinceLastBreak("Reset time since last break [reset-sessions]");
    scheduleNextBreak();
  } else {
    buildTray();
  }
}

// Counts natural breaks (idle, screen locked, computer asleep) towards
// long-break sessions. Uses the same thresholds as the existing detection:
// at least the idle reset time away, where idle only counts with Smart Breaks
// on, and locking or sleeping always counts. Measured separately from the
// break timer logic, which restarts its own idle tracking during long locks.
function trackNaturalBreak(
  settings: Settings,
  now: moment.Moment,
  secondsSinceLastTick: number,
): void {
  if (!settings.longBreaksEnabled) {
    awayStart = null;
    return;
  }

  const idleResetSeconds = getIdleResetSeconds();
  const breaksActive =
    settings.breaksEnabled &&
    !havingBreak &&
    (isWorkingHoursOverrideActive() || checkInWorkingHoursAt(now, settings));

  // The computer was asleep: time away started at the last tick
  if (
    !awayStart &&
    lastTick &&
    breaksActive &&
    secondsSinceLastTick > idleResetSeconds
  ) {
    awayStart = lastTick;
  }

  const state = powerMonitor.getSystemIdleState(idleResetSeconds) as IdleState;
  const away =
    state === IdleState.Locked ||
    (state === IdleState.Idle && settings.idleResetEnabled);

  if (away) {
    if (!awayStart && breaksActive) {
      // "idle" is only reported after idleResetSeconds of inactivity
      awayStart =
        state === IdleState.Idle
          ? new Date(Date.now() - idleResetSeconds * 1000)
          : new Date();
    }
    return;
  }

  if (awayStart) {
    const awaySeconds = (Date.now() - +awayStart) / 1000;
    awayStart = null;
    if (awaySeconds >= idleResetSeconds) {
      endSessionAfterNaturalBreak(awaySeconds);
    }
  }
}

// Right-click on the macOS menu bar icon. Pausing freezes the remaining work
// time; it only starts when breaks are running (enabled, in working hours, a
// break scheduled, not in a break). Resuming is always possible and continues
// from exactly the frozen time.
export function togglePause(): void {
  if (pausedRemainingMs !== null) {
    breakTime = moment().add(pausedRemainingMs, "milliseconds");
    endPause("resumed");
    // Don't let idle or lock time from before the pause count afterwards
    idleStart = null;
    lockStart = null;
    awayStart = null;
    log.info(
      `Work timer resumed [scheduledFor=${breakTime.format("HH:mm:ss")}]`,
    );
    buildTray();
    return;
  }

  const settings = getSettings();
  if (
    havingBreak ||
    !settings.breaksEnabled ||
    !checkInWorkingHours() ||
    breakTime === null
  ) {
    log.info("Pause ignored: breaks are not currently running");
    return;
  }

  pausedRemainingMs = Math.max(breakTime.diff(moment(), "milliseconds"), 0);
  pausedDay = dayKey(moment());
  breakTime = null;
  idleStart = null;
  lockStart = null;
  // Time away during a pause isn't a natural break for long-break sessions
  awayStart = null;
  log.info(
    `Work timer paused [remaining=${Math.round(pausedRemainingMs / 1000)}s]`,
  );
  buildTray();
}

function tick(): void {
  const settings = getSettings();
  try {
    const now = moment();

    // While paused: no breaks, no idle/lock/sleep detection, no rescheduling.
    // The pause ends when breaks are disabled or on a new day; the normal
    // logic below then starts a fresh timer if breaks should run.
    if (pausedRemainingMs !== null) {
      if (!settings.breaksEnabled) {
        endPause("breaks disabled");
        buildTray();
      } else if (dayKey(now) !== pausedDay) {
        endPause("new day");
        resetTimeSinceLastBreak("Reset time since last break [new-day]");
      } else {
        return;
      }
    }

    const overrideActive = isWorkingHoursOverrideActive();
    const inWorkingHours =
      overrideActive || checkInWorkingHoursAt(now, settings);
    const wasInWorkingHours = lastTick
      ? overrideActive || checkInWorkingHoursAt(moment(lastTick), settings)
      : inWorkingHours;

    if (!wasInWorkingHours && inWorkingHours) {
      resetTimeSinceLastBreak("Reset time since last break [working-hours]");
    }

    const shouldHaveBreak = checkShouldHaveBreak();

    // This can happen if the computer is put to sleep. In this case, we want
    // to skip the break if the time the computer was unresponsive was greater
    // than the idle reset.
    const secondsSinceLastTick = lastTick
      ? Math.abs(+new Date() - +lastTick) / 1000
      : 0;
    trackNaturalBreak(settings, now, secondsSinceLastTick);
    const breakSeconds = getBreakSeconds();
    const lockSeconds = lockStart && Math.abs(+new Date() - +lockStart) / 1000;

    if (secondsSinceLastTick > breakSeconds) {
      // The computer has been slept for longer than the break period. In this
      // case, it's not particularly helpful to show an idle reset
      // notification, so just reset the break
      lockStart = null;
      breakTime = null;
      resetTimeSinceLastBreak("Break auto-detected via system suspension");
    } else if (
      lockStart &&
      lockSeconds !== null &&
      lockSeconds > breakSeconds
    ) {
      // The computer has been locked for longer than the break period. In this
      // case, it's not particularly helpful to show an idle reset
      // notification, so unset idle start
      idleStart = null;
      lockStart = null;
    } else if (secondsSinceLastTick > getIdleResetSeconds()) {
      //  If idleStart exists, it means we were idle before the computer slept.
      //  If it doesn't exist, count the computer going unresponsive as the
      //  start of the idle period.
      if (!idleStart) {
        lockStart = null;
        idleStart = lastTick;
      }
      scheduleNextBreak();
    }

    if (!shouldHaveBreak && !havingBreak && breakTime) {
      if (checkIdle()) {
        const idleResetSeconds = getIdleResetSeconds();
        // Calculate when idle actually started by subtracting idle duration
        idleStart = new Date(Date.now() - idleResetSeconds * 1000);
      }
      breakTime = null;
      buildTray();
      return;
    }

    if (shouldHaveBreak && !breakTime) {
      scheduleNextBreak();
      return;
    }

    if (shouldHaveBreak) {
      checkBreak();
    }
  } finally {
    lastTick = new Date();
    // Reuses this timer for the menu bar text with seconds, rather than
    // adding another one that would wake the app up separately.
    updateTrayTitleEverySecond(settings);
  }
}

let tickInterval: NodeJS.Timeout;

export function initBreaks(systemIdleMonitor?: SystemIdleMonitor): void {
  powerMonitor = systemIdleMonitor ?? require("electron").powerMonitor;

  const settings: Settings = getSettings();

  // Called on every settings save: keep a pause while breaks stay enabled,
  // end it if they were disabled.
  if (pausedRemainingMs !== null && !settings.breaksEnabled) {
    endPause("breaks disabled");
  }

  if (settings.breaksEnabled && pausedRemainingMs === null) {
    scheduleNextBreak();
  }

  if (tickInterval) {
    clearInterval(tickInterval);
  }

  tickInterval = setInterval(tick, 1000);
}
