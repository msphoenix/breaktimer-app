import type { PowerMonitor } from "electron";
import moment from "moment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultSettings,
  NotificationType,
  Settings,
} from "../../types/settings";

const harness = vi.hoisted(() => ({
  buildTray: vi.fn(),
  createBreakWindows: vi.fn(),
  getSystemIdleState: vi.fn<PowerMonitor["getSystemIdleState"]>(() => "active"),
  powerMonitor: {} as Pick<PowerMonitor, "getSystemIdleState">,
  settings: {} as Settings,
}));

vi.mock("electron", () => ({}));
vi.mock("electron-log", () => ({ default: { info: vi.fn() } }));
vi.mock("./ipc", () => ({ sendIpc: vi.fn() }));
vi.mock("./notifications", () => ({ showNotification: vi.fn() }));
vi.mock("./store", () => ({ getSettings: () => harness.settings }));
vi.mock("./tray", () => ({ buildTray: harness.buildTray }));
vi.mock("./windows", () => ({
  createBreakWindows: harness.createBreakWindows,
}));

describe("manual breaks", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    harness.settings = {
      ...defaultSettings,
      notificationType: NotificationType.Popup,
    };
  });

  it("starts immediately without waiting for the automatic scheduler", async () => {
    const breaks = await import("./breaks.js");

    breaks.startBreakNow();

    expect(harness.createBreakWindows).toHaveBeenCalledOnce();
    expect(breaks.isHavingBreak()).toBe(true);
    expect(breaks.wasStartedFromTray()).toBe(true);
    expect(
      Math.abs(breaks.getBreakTime()?.diff(moment()) ?? Infinity),
    ).toBeLessThan(1000);
  });
});

describe("system suspension", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T09:00:00Z"));
    vi.resetModules();
    vi.clearAllMocks();
    harness.getSystemIdleState.mockReturnValue("active");
    harness.powerMonitor = {
      getSystemIdleState: harness.getSystemIdleState,
    };
    harness.settings = {
      ...defaultSettings,
      breakFrequencySeconds: 60,
      idleResetLengthSeconds: 5,
      workingHoursEnabled: false,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not count a long suspension as active time", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    vi.setSystemTime(new Date("2026-08-24T09:02:00Z"));
    vi.advanceTimersByTime(1000);

    expect(breaks.getTimeSinceLastCompletedBreak()).toBe(0);
    expect(breaks.getBreakTime()?.diff(moment(), "seconds")).toBe(60);
  });

  it("detects suspension even if the machine was already locked", async () => {
    harness.getSystemIdleState.mockReturnValue("locked");
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    vi.setSystemTime(new Date("2026-08-24T09:02:00Z"));
    vi.advanceTimersByTime(1000);

    expect(breaks.getTimeSinceLastCompletedBreak()).toBe(0);
  });
});

describe("pause", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // A Monday; working hours default to 09:00-18:00 on weekdays
    vi.setSystemTime(new Date("2026-08-24T10:00:00"));
    vi.resetModules();
    vi.clearAllMocks();
    harness.getSystemIdleState.mockReturnValue("active");
    harness.powerMonitor = {
      getSystemIdleState: harness.getSystemIdleState,
    };
    harness.settings = {
      ...defaultSettings,
      notificationType: NotificationType.Popup,
      breakFrequencySeconds: 60,
      idleResetEnabled: true,
      idleResetLengthSeconds: 5,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startTimer() {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);
    expect(breaks.getBreakTime()).not.toBeNull();
    return breaks;
  }

  function msLeft(breaks: typeof import("./breaks.js")) {
    return breaks.getBreakTime()!.diff(moment(), "milliseconds");
  }

  it("freezes the remaining time and resumes from exactly that time", async () => {
    const breaks = await startTimer();
    vi.advanceTimersByTime(20 * 1000);
    const remaining = msLeft(breaks);

    breaks.togglePause();
    expect(breaks.isPaused()).toBe(true);
    expect(breaks.getBreakTime()).toBeNull();
    expect(breaks.getPausedRemainingMs()).toBe(remaining);

    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(harness.createBreakWindows).not.toHaveBeenCalled();
    expect(breaks.getPausedRemainingMs()).toBe(remaining);

    breaks.togglePause();
    expect(breaks.isPaused()).toBe(false);
    expect(msLeft(breaks)).toBe(remaining);

    vi.advanceTimersByTime(remaining + 1500);
    expect(harness.createBreakWindows).toHaveBeenCalledOnce();
  });

  it("does not reset anything for idle, lock or sleep while paused", async () => {
    const breaks = await startTimer();
    vi.advanceTimersByTime(20 * 1000);
    const remaining = msLeft(breaks);
    breaks.togglePause();
    const sinceBefore = breaks.getTimeSinceLastCompletedBreak()!;

    harness.getSystemIdleState.mockReturnValue("idle");
    vi.advanceTimersByTime(2 * 60 * 1000);
    harness.getSystemIdleState.mockReturnValue("locked");
    vi.advanceTimersByTime(2 * 60 * 1000);
    harness.getSystemIdleState.mockReturnValue("active");
    // Asleep for 10 minutes
    vi.setSystemTime(new Date(Date.now() + 10 * 60 * 1000));
    vi.advanceTimersByTime(2000);

    expect(breaks.isPaused()).toBe(true);
    expect(breaks.getTimeSinceLastCompletedBreak()!).toBeGreaterThan(
      sinceBefore,
    );

    breaks.togglePause();
    expect(msLeft(breaks)).toBe(remaining);
  });

  it("ends the pause on a new day with a fresh timer", async () => {
    harness.settings = { ...harness.settings, workingHoursEnabled: false };
    vi.setSystemTime(new Date("2026-08-24T23:59:30"));
    const breaks = await startTimer();
    vi.advanceTimersByTime(20 * 1000);
    breaks.togglePause();

    // Paused at 23:59:51; just past midnight
    vi.advanceTimersByTime(10 * 1000);

    expect(breaks.isPaused()).toBe(false);
    expect(breaks.getTimeSinceLastCompletedBreak()).toBeLessThanOrEqual(1);
    const left = msLeft(breaks);
    expect(left).toBeGreaterThan(58 * 1000);
    expect(left).toBeLessThanOrEqual(60 * 1000);
  });

  it("does not pause during a break", async () => {
    const breaks = await startTimer();
    breaks.startBreakNow();

    breaks.togglePause();

    expect(breaks.isPaused()).toBe(false);
  });

  it("does not pause when breaks are disabled", async () => {
    harness.settings = { ...harness.settings, breaksEnabled: false };
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    breaks.togglePause();

    expect(breaks.isPaused()).toBe(false);
  });

  it("does not pause outside working hours", async () => {
    vi.setSystemTime(new Date("2026-08-24T07:00:00"));
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    breaks.togglePause();

    expect(breaks.isPaused()).toBe(false);
  });

  it("can always resume, even after working hours end", async () => {
    vi.setSystemTime(new Date("2026-08-24T17:59:30"));
    const breaks = await startTimer();
    breaks.togglePause();
    // Working hours include the 18:00 minute, so go past 18:01
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(breaks.checkInWorkingHours()).toBe(false);

    breaks.togglePause();

    expect(breaks.isPaused()).toBe(false);
  });

  it("keeps the pause when settings are saved", async () => {
    const breaks = await startTimer();
    breaks.togglePause();
    const remaining = breaks.getPausedRemainingMs();

    // Saving settings calls initBreaks
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    expect(breaks.isPaused()).toBe(true);
    expect(breaks.getBreakTime()).toBeNull();
    expect(breaks.getPausedRemainingMs()).toBe(remaining);
  });

  it("ends the pause when breaks are disabled", async () => {
    const breaks = await startTimer();
    breaks.togglePause();

    harness.settings = { ...harness.settings, breaksEnabled: false };
    breaks.initBreaks(harness.powerMonitor);

    expect(breaks.isPaused()).toBe(false);
  });

  it("ends the pause when a break is started from the tray", async () => {
    const breaks = await startTimer();
    breaks.togglePause();

    breaks.startBreakNow();

    expect(breaks.isPaused()).toBe(false);
    expect(harness.createBreakWindows).toHaveBeenCalledOnce();
  });
});
