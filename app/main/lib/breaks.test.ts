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
  workingHoursOverride: false,
  sessionState: { count: 1, date: "" },
}));

vi.mock("electron", () => ({}));
vi.mock("electron-log", () => ({ default: { info: vi.fn() } }));
vi.mock("./ipc", () => ({ sendIpc: vi.fn() }));
vi.mock("./notifications", () => ({ showNotification: vi.fn() }));
vi.mock("./store", () => ({
  getSettings: () => harness.settings,
  isWorkingHoursOverrideActive: () => harness.workingHoursOverride,
  getSessionState: () => harness.sessionState,
  setSessionState: (state: { count: number; date: string }) => {
    harness.sessionState = state;
  },
}));
vi.mock("./tray", () => ({
  buildTray: harness.buildTray,
  updateTrayTitleEverySecond: vi.fn(),
}));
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

describe("working hours override", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // A Sunday, with Sunday switched off in working hours
    vi.setSystemTime(new Date("2026-08-23T12:00:00"));
    vi.resetModules();
    vi.clearAllMocks();
    harness.getSystemIdleState.mockReturnValue("active");
    harness.powerMonitor = {
      getSystemIdleState: harness.getSystemIdleState,
    };
    harness.workingHoursOverride = false;
    harness.settings = {
      ...defaultSettings,
      notificationType: NotificationType.Popup,
      breakFrequencySeconds: 60,
      workingHoursEnabled: true,
      workingHoursSunday: {
        ...defaultSettings.workingHoursSunday,
        enabled: false,
      },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not schedule breaks outside working hours", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    expect(breaks.checkInWorkingHours()).toBe(false);
    expect(breaks.getBreakTime()).toBeNull();
  });

  it("schedules and starts breaks outside working hours when overridden", async () => {
    harness.workingHoursOverride = true;
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    expect(breaks.checkInWorkingHours()).toBe(true);
    expect(breaks.checkInScheduledWorkingHours()).toBe(false);
    expect(breaks.getBreakTime()).not.toBeNull();

    vi.advanceTimersByTime(61 * 1000);
    expect(harness.createBreakWindows).toHaveBeenCalledOnce();
  });

  it("clears the scheduled break when the override ends", async () => {
    harness.workingHoursOverride = true;
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);
    expect(breaks.getBreakTime()).not.toBeNull();

    harness.workingHoursOverride = false;
    vi.advanceTimersByTime(1000);
    expect(breaks.getBreakTime()).toBeNull();
  });
});

describe("long breaks", () => {
  const today = "2026-08-24";

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T09:00:00"));
    vi.resetModules();
    vi.clearAllMocks();
    harness.getSystemIdleState.mockReturnValue("active");
    harness.powerMonitor = {
      getSystemIdleState: harness.getSystemIdleState,
    };
    harness.workingHoursOverride = false;
    harness.sessionState = { count: 1, date: today };
    harness.settings = {
      ...defaultSettings,
      notificationType: NotificationType.Popup,
      breakFrequencySeconds: 60,
      breakLengthSeconds: 20,
      idleResetEnabled: true,
      idleResetLengthSeconds: 5,
      workingHoursEnabled: false,
      longBreaksEnabled: true,
      longBreakInterval: 4,
      longBreakLengthSeconds: 15 * 60,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startBreak() {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(62 * 1000);
    expect(breaks.isHavingBreak()).toBe(true);
    return breaks;
  }

  it("advances the session when a break is taken", async () => {
    const breaks = await startBreak();
    expect(breaks.isCurrentBreakLong()).toBe(false);
    expect(breaks.getCurrentBreakSession()).toBe(1);
    expect(breaks.getBreakLengthSeconds()).toBe(20);

    breaks.endPopupBreak();

    expect(harness.sessionState).toEqual({ count: 2, date: today });
  });

  it("advances the session once when a break is skipped", async () => {
    const breaks = await startBreak();

    breaks.postponeBreak("skipped");
    // The break window then closes
    breaks.endPopupBreak();

    expect(harness.sessionState).toEqual({ count: 2, date: today });
  });

  it("keeps the session when a break is snoozed", async () => {
    const breaks = await startBreak();

    breaks.postponeBreak("snoozed");
    breaks.endPopupBreak();

    expect(harness.sessionState).toEqual({ count: 1, date: today });
  });

  it("takes a long break after the last session and starts over", async () => {
    harness.sessionState = { count: 4, date: today };
    const breaks = await startBreak();

    expect(breaks.isCurrentBreakLong()).toBe(true);
    expect(breaks.getCurrentBreakSession()).toBe(4);
    expect(breaks.getBreakLengthSeconds()).toBe(15 * 60);

    breaks.endPopupBreak();

    expect(harness.sessionState).toEqual({ count: 1, date: today });
    expect(breaks.isCurrentBreakLong()).toBe(false);
  });

  it("starts over after a skipped long break", async () => {
    harness.sessionState = { count: 4, date: today };
    const breaks = await startBreak();

    breaks.postponeBreak("skipped");
    breaks.endPopupBreak();

    expect(harness.sessionState).toEqual({ count: 1, date: today });
  });

  it("counts a short natural break as a short break", async () => {
    harness.sessionState = { count: 2, date: today };
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    harness.getSystemIdleState.mockReturnValue("idle");
    vi.advanceTimersByTime(2 * 60 * 1000);
    harness.getSystemIdleState.mockReturnValue("active");
    vi.advanceTimersByTime(1000);

    expect(harness.sessionState).toEqual({ count: 3, date: today });
  });

  it("counts a natural break of at least the long break length as the long break", async () => {
    harness.sessionState = { count: 2, date: today };
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    harness.getSystemIdleState.mockReturnValue("locked");
    vi.advanceTimersByTime(16 * 60 * 1000);
    harness.getSystemIdleState.mockReturnValue("active");
    vi.advanceTimersByTime(1000);

    expect(harness.sessionState).toEqual({ count: 1, date: today });
  });

  it("counts time asleep as a natural break", async () => {
    harness.sessionState = { count: 2, date: today };
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    vi.setSystemTime(new Date("2026-08-24T09:20:00"));
    vi.advanceTimersByTime(1000);

    expect(harness.sessionState).toEqual({ count: 1, date: today });
  });

  it("counts natural breaks outside working hours when overriding them", async () => {
    // A Sunday, with Sunday switched off in working hours
    vi.setSystemTime(new Date("2026-08-23T12:00:00"));
    harness.sessionState = { count: 2, date: "2026-08-23" };
    harness.workingHoursOverride = true;
    harness.settings = {
      ...harness.settings,
      workingHoursEnabled: true,
      workingHoursSunday: {
        ...defaultSettings.workingHoursSunday,
        enabled: false,
      },
    };
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    harness.getSystemIdleState.mockReturnValue("idle");
    vi.advanceTimersByTime(2 * 60 * 1000);
    harness.getSystemIdleState.mockReturnValue("active");
    vi.advanceTimersByTime(1000);

    expect(harness.sessionState).toEqual({ count: 3, date: "2026-08-23" });
  });

  it("does not count sessions or change break length when off", async () => {
    harness.settings = { ...harness.settings, longBreaksEnabled: false };
    harness.sessionState = { count: 4, date: today };
    const breaks = await startBreak();

    expect(breaks.isCurrentBreakLong()).toBe(false);
    expect(breaks.getCurrentBreakSession()).toBeNull();
    expect(breaks.getBreakLengthSeconds()).toBe(20);

    breaks.endPopupBreak();

    expect(harness.sessionState).toEqual({ count: 4, date: today });
  });
});
