import { app, dialog, Menu, MenuItemConstructorOptions, Tray } from "electron";
import log from "electron-log";
import moment from "moment";
import path from "path";
import packageJson from "../../../package.json";
import { Settings, TrayTextMode } from "../../types/settings";
import {
  checkIdle,
  checkInScheduledWorkingHours,
  checkInWorkingHours,
  getBreakTime,
  getPausedRemainingMs,
  getTimeSinceLastCompletedBreak,
  isHavingBreak,
  resetTimeSinceLastBreak,
  resetSessionsAndWorkTimer,
  isPaused,
  startBreakNow,
  togglePause,
} from "./breaks";
import { getSessionNumber, isLongBreakDue } from "./sessions";
import {
  getDisableEndTime,
  getSettings,
  getWorkingHoursOverrideEndTime,
  isWorkingHoursOverrideActive,
  setDisableEndTime,
  setSettings,
  setWorkingHoursOverride,
} from "./store";
import { formatClockDuration, formatCompactDuration } from "./tray-format";
import { closeBreakWindows, createSettingsWindow } from "./windows";

let tray: Tray;
// On macOS the menu is opened from the click handler instead of being attached
// with setContextMenu, so that right-click can pause instead of opening it.
let currentMenu: Menu | null = null;
let lastMinsLeft = 0;
// Last text passed to tray.setTitle, so it's only called when the text changes
let lastTrayTitle: string | null = null;

const rootPath = path.dirname(app.getPath("exe"));
const resourcesPath =
  process.platform === "darwin"
    ? path.resolve(rootPath, "..", "Resources")
    : rootPath;

function checkDisableTimeout() {
  const disableEndTime = getDisableEndTime();

  if (disableEndTime && Date.now() >= disableEndTime) {
    setDisableEndTime(null);
    const settings = getSettings();
    setSettings({ ...settings, breaksEnabled: true });
    buildTray();
  }
}

function checkWorkingHoursOverrideTimeout() {
  const endTime = getWorkingHoursOverrideEndTime();

  if (endTime && Date.now() >= endTime) {
    log.info("Working hours override expired");
    setWorkingHoursOverride(false);
    buildTray();
  }
}

function getDisableTimeRemaining(): string {
  return formatTimeRemaining(getDisableEndTime());
}

function getWorkingHoursOverrideText(): string {
  if (!isWorkingHoursOverrideActive()) {
    return "";
  }
  const remaining = formatTimeRemaining(getWorkingHoursOverrideEndTime());
  return remaining
    ? `Ignoring working hours for ${remaining}`
    : "Ignoring working hours";
}

function formatTimeRemaining(endTime: number | null): string {
  if (!endTime) {
    return "";
  }

  const remainingMs = endTime - Date.now();
  const remainingMinutes = Math.floor(remainingMs / 60000);
  const remainingHours = Math.floor(remainingMinutes / 60);
  const remainingDisplayMinutes = remainingMinutes % 60;

  if (remainingMinutes < 1) {
    return "<1m";
  } else if (remainingHours > 0) {
    return `${remainingHours}h ${remainingDisplayMinutes}m`;
  } else {
    return `${remainingMinutes}m`;
  }
}

function getTrayTitle(settings: Settings = getSettings()): string | null {
  // Shown even with Menu Bar Text off, so a pause is always visible
  const pausedRemainingMs = getPausedRemainingMs();
  if (pausedRemainingMs !== null) {
    const pausedSeconds = pausedRemainingMs / 1000;
    return settings.trayTextShowSeconds
      ? ` ⏸ ${formatClockDuration(pausedSeconds)}`
      : ` ⏸ ${formatCompactDuration(pausedSeconds)}`;
  }

  if (!settings.trayTextEnabled) return null;
  if (!settings.breaksEnabled) return null;
  if (!checkInWorkingHours()) return null;
  if (isHavingBreak()) return null;

  switch (settings.trayTextMode) {
    case TrayTextMode.TimeToNextBreak: {
      const breakTime = getBreakTime();

      if (breakTime === null) return null;

      if (settings.trayTextShowSeconds) {
        // Round up so the countdown reaches 0:00 as the break starts
        const msLeft = breakTime.diff(moment(), "milliseconds");
        return ` ${formatClockDuration(Math.max(Math.ceil(msLeft / 1000), 0))}`;
      }

      const secondsLeft = Math.max(breakTime.diff(moment(), "seconds"), 0);
      return ` ${formatCompactDuration(secondsLeft)}`;
    }
    case TrayTextMode.TimeSinceLastBreak: {
      const secondsSinceLastBreak = getTimeSinceLastCompletedBreak();
      if (secondsSinceLastBreak === null) return null;
      return settings.trayTextShowSeconds
        ? ` ${formatClockDuration(secondsSinceLastBreak)}`
        : ` ${formatCompactDuration(secondsSinceLastBreak)}`;
    }
    default:
      return null;
  }
}

// Updates only the menu bar text (macOS), without rebuilding the menu, so an
// open menu doesn't flicker or close.
export function updateTrayTitle(settings?: Settings): void {
  if (process.platform !== "darwin" || !tray) return;

  const title = getTrayTitle(settings) ?? "";
  if (title === lastTrayTitle) return;

  tray.setTitle(title, { fontType: "monospacedDigit" });
  lastTrayTitle = title;
}

// Called every second by the break timer's tick. Only does anything with
// "Show seconds" on, so with it off the text updates every 5 seconds as before.
export function updateTrayTitleEverySecond(settings: Settings): void {
  if (!settings.trayTextEnabled || !settings.trayTextShowSeconds) return;
  updateTrayTitle(settings);
}

export function buildTray(): void {
  if (!tray) {
    let imgPath;

    if (process.platform === "darwin") {
      imgPath =
        process.env.NODE_ENV === "development"
          ? "resources/tray/tray-IconTemplate.png"
          : path.join(resourcesPath, "tray", "tray-IconTemplate.png");
    } else {
      imgPath =
        process.env.NODE_ENV === "development"
          ? "resources/tray/icon.png"
          : path.join(app.getAppPath(), "..", "tray", "icon.png");
    }

    tray = new Tray(imgPath);

    // On windows, context menu will not show on left click by default
    if (process.platform === "win32") {
      tray.on("click", () => {
        tray.popUpContextMenu();
      });
    }

    // On macOS, left-click opens the menu and right-click pauses or resumes
    // the work timer. Ignore double clicks so quick clicks all register.
    if (process.platform === "darwin") {
      tray.setIgnoreDoubleClickEvents(true);
      tray.on("click", () => {
        if (currentMenu) {
          tray.popUpContextMenu(currentMenu);
        }
      });
      tray.on("right-click", () => {
        log.info("Tray right-clicked: toggle pause");
        togglePause();
      });
    }
  }

  let settings = getSettings();
  const breaksEnabled = settings.breaksEnabled;

  updateTrayTitle(settings);

  const setBreaksEnabled = (breaksEnabled: boolean): void => {
    if (breaksEnabled) {
      log.info("Enabled breaks");
      setDisableEndTime(null);
    } else if (isHavingBreak()) {
      closeBreakWindows();
    }

    settings = getSettings();
    setSettings({ ...settings, breaksEnabled });
    buildTray();
  };

  const disableIndefinitely = (): void => {
    log.info("Disabled breaks indefinitely");
    setWorkingHoursOverride(false);
    setBreaksEnabled(false);
  };

  const disableBreaksFor = (duration: number): void => {
    const minutes = Math.floor(duration / 60000);
    const hours = Math.floor(minutes / 60);
    const displayMinutes = minutes % 60;

    if (hours > 0) {
      log.info(`Disabled breaks for ${hours}h${displayMinutes}m`);
    } else {
      log.info(`Disabled breaks for ${minutes}m`);
    }

    setWorkingHoursOverride(false);
    setBreaksEnabled(false);
    const endTime = Date.now() + duration;
    setDisableEndTime(endTime);
    buildTray();
  };

  // Run breaks outside working hours until endTime (null = until switched
  // off). Also turns breaks back on if they were disabled.
  const ignoreWorkingHoursUntil = (endTime: number | null): void => {
    log.info(
      endTime
        ? `Ignoring working hours until ${moment(endTime).format("YYYY-MM-DD HH:mm")}`
        : "Ignoring working hours indefinitely",
    );
    setWorkingHoursOverride(true, endTime);
    resetTimeSinceLastBreak("Reset time since last break [ignore-hours]");

    const currentSettings = getSettings();
    if (!currentSettings.breaksEnabled) {
      setBreaksEnabled(true);
    } else {
      buildTray();
    }
  };

  const useWorkingHoursAgain = (): void => {
    log.info("Using working hours again");
    setWorkingHoursOverride(false);
    buildTray();
  };

  const endOfToday = (): number => {
    const now = new Date();
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
    ).getTime();
  };

  const durationSubmenu = (
    onPick: (endTime: number | null) => void,
  ): MenuItemConstructorOptions[] => {
    const inMs = (ms: number) => () => onPick(Date.now() + ms);
    return [
      { label: "Indefinitely", click: () => onPick(null) },
      { label: "30 minutes", click: inMs(30 * 60 * 1000) },
      { label: "1 hour", click: inMs(60 * 60 * 1000) },
      { label: "2 hours", click: inMs(2 * 60 * 60 * 1000) },
      { label: "4 hours", click: inMs(4 * 60 * 60 * 1000) },
      { label: "Rest of day", click: () => onPick(endOfToday()) },
    ];
  };

  const createAboutWindow = (): void => {
    dialog.showMessageBox({
      title: "About",
      type: "info",
      message: `BreakTimer`,
      detail: `Build: ${packageJson.version}\n\nWebsite:\nhttps://breaktimer.app\n\nSource Code:\nhttps://github.com/tom-james-watson/breaktimer-app\n\nDistributed under GPL-3.0-or-later license.`,
    });
  };

  const quit = (): void => {
    setTimeout(() => {
      app.exit(0);
    });
  };

  const breakTime = getBreakTime();
  const inWorkingHours = checkInWorkingHours();
  const inScheduledWorkingHours = checkInScheduledWorkingHours();
  const overrideActive = isWorkingHoursOverrideActive();
  const idle = checkIdle();
  const havingBreak = isHavingBreak();
  const paused = isPaused();
  const pausedRemainingMs = getPausedRemainingMs();
  const minsLeft =
    pausedRemainingMs !== null
      ? Math.floor(pausedRemainingMs / 60000)
      : breakTime?.diff(moment(), "minutes");

  let nextBreak = "";

  const longBreaksOn = settings.longBreaksEnabled;
  const nextBreakName =
    longBreaksOn && isLongBreakDue() ? "long break" : "break";

  if (minsLeft !== undefined) {
    if (paused) {
      if (minsLeft > 1) {
        nextBreak = `Paused, ${minsLeft} minutes left`;
      } else if (minsLeft === 1) {
        nextBreak = `Paused, 1 minute left`;
      } else {
        nextBreak = `Paused, less than a minute left`;
      }
    } else if (minsLeft > 1) {
      nextBreak = `Next ${nextBreakName} in ${minsLeft} minutes`;
    } else if (minsLeft === 1) {
      nextBreak = `Next ${nextBreakName} in 1 minute`;
    } else {
      nextBreak = `Next ${nextBreakName} in less than a minute`;
    }
  }

  const disableEndTime = getDisableEndTime();

  const contextMenu = Menu.buildFromTemplate([
    {
      label: nextBreak,
      visible:
        paused ||
        (breakTime !== null &&
          inWorkingHours &&
          settings.breaksEnabled &&
          !havingBreak),
      enabled: false,
    },
    {
      label: `Disabled for ${getDisableTimeRemaining()}`,
      visible: disableEndTime !== null && !breaksEnabled,
      enabled: false,
    },
    {
      label: `Outside of working hours`,
      visible: !inWorkingHours,
      enabled: false,
    },
    {
      label: getWorkingHoursOverrideText(),
      visible: overrideActive,
      enabled: false,
    },
    {
      label: `Idle`,
      visible: idle,
      enabled: false,
    },
    {
      label: `Session ${getSessionNumber()} of ${settings.longBreakInterval}`,
      visible: longBreaksOn && breaksEnabled,
      enabled: false,
    },
    { type: "separator" },
    {
      label: "Enable",
      click: setBreaksEnabled.bind(null, true),
      visible: !breaksEnabled,
    },
    {
      label: "Enable outside working hours...",
      submenu: durationSubmenu(ignoreWorkingHoursUntil),
      visible: !inScheduledWorkingHours && !overrideActive,
    },
    {
      label: "Use working hours again",
      click: useWorkingHoursAgain,
      visible: overrideActive,
    },
    {
      label: "Disable...",
      submenu: durationSubmenu((endTime) =>
        endTime === null
          ? disableIndefinitely()
          : disableBreaksFor(endTime - Date.now()),
      ),
      visible: breaksEnabled,
    },
    {
      label: "Reset sessions",
      visible: longBreaksOn && breaksEnabled && !havingBreak,
      click: () => {
        log.info("Reset sessions selected");
        resetSessionsAndWorkTimer();
      },
    },
    {
      label: "Start break now",
      visible: !havingBreak,
      click: () => {
        log.info("Start break now selected");
        startBreakNow();
      },
    },
    { type: "separator" },
    { label: "Settings...", click: createSettingsWindow },
    { label: "About...", click: createAboutWindow },
    { label: "Quit", click: quit },
  ]);

  if (process.platform === "darwin") {
    // Opened by the click handler; see currentMenu
    currentMenu = contextMenu;
  } else {
    // Call this again for Linux because we modified the context menu
    tray.setContextMenu(contextMenu);
  }
}

export function initTray(): void {
  buildTray();
  let lastDisableText = getDisableTimeRemaining();
  let lastOverrideText = getWorkingHoursOverrideText();

  setInterval(() => {
    checkDisableTimeout();
    checkWorkingHoursOverrideTimeout();

    const currentDisableText = getDisableTimeRemaining();
    if (currentDisableText !== lastDisableText) {
      buildTray();
      lastDisableText = currentDisableText;
    }

    const currentOverrideText = getWorkingHoursOverrideText();
    if (currentOverrideText !== lastOverrideText) {
      buildTray();
      lastOverrideText = currentOverrideText;
    }

    // Only the text changed: update it without rebuilding the menu
    updateTrayTitle();

    const breakTime = getBreakTime();
    if (breakTime === null) {
      return;
    }

    const minsLeft = breakTime.diff(moment(), "minutes");
    if (minsLeft !== lastMinsLeft) {
      buildTray();
      lastMinsLeft = minsLeft;
    }
  }, 5000);
}
