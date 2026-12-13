import { motion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { Settings, SoundType } from "../../types/settings";
import { BreakNotification } from "./break/break-notification";
import { BreakProgress } from "./break/break-progress";
import { isPrimaryBreakWindow } from "./break/break-window";
import { createDarkerRgba } from "./break/utils";

// "Long break", or which short break of the cycle this is, e.g. with a long
// break after every 4 sessions: "Short break 2 of 3". Null with long breaks off.
function getBreakLabel(info: {
  isLongBreak: boolean;
  sessionNumber: number | null;
  longBreakInterval: number;
}): string | null {
  if (info.isLongBreak) {
    return "Long break";
  }
  if (info.sessionNumber === null) {
    return null;
  }
  return `Short break ${info.sessionNumber} of ${info.longBreakInterval - 1}`;
}

export default function Break() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [countingDown, setCountingDown] = useState(true);
  const [allowPostpone, setAllowPostpone] = useState<boolean | null>(null);
  const [timeSinceLastBreak, setTimeSinceLastBreak] = useState<number | null>(
    null,
  );
  const [ready, setReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const [breakOver, setBreakOver] = useState(false);
  const countdownCompleteRef = useRef(false);
  const [isLongBreak, setIsLongBreak] = useState(false);
  const [breakLabel, setBreakLabel] = useState<string | null>(null);
  const [sharedBreakEndTime, setSharedBreakEndTime] = useState<number | null>(
    null,
  );

  useEffect(() => {
    const init = async () => {
      const [allowPostpone, settings, timeSince, startedFromTray, breakInfo] =
        await Promise.all([
          ipcRenderer.invokeGetAllowPostpone(),
          ipcRenderer.invokeGetSettings() as Promise<Settings>,
          ipcRenderer.invokeGetTimeSinceLastBreak(),
          ipcRenderer.invokeWasStartedFromTray(),
          ipcRenderer.invokeGetBreakInfo(),
        ]);

      setAllowPostpone(allowPostpone);
      setIsLongBreak(breakInfo.isLongBreak);
      setBreakLabel(getBreakLabel(breakInfo));
      setSettings(settings);
      setTimeSinceLastBreak(timeSince);

      // Skip the countdown if immediately start breaks is enabled or started from tray
      if (settings.immediatelyStartBreaks || startedFromTray) {
        setCountingDown(false);
      }

      setReady(true);
    };

    // Listen for break start broadcasts from other windows
    const handleBreakStart = (breakEndTime: number) => {
      setSharedBreakEndTime(breakEndTime);
      setCountingDown(false);
    };

    // Listen for break end broadcasts from other windows
    const handleBreakEnd = () => {
      setClosing(true);
    };

    ipcRenderer.onBreakStart(handleBreakStart);
    ipcRenderer.onBreakEnd(handleBreakEnd);

    // Delay or the window displays incorrectly.
    // FIXME: work out why and how to avoid this.
    setTimeout(init, 1000);
  }, []);

  const handleCountdownOver = useCallback(async () => {
    // Every display has a break window. Start tracking once, then rely on the
    // main process to broadcast the shared break timeline to every window.
    if (isPrimaryBreakWindow(window.location.search)) {
      await ipcRenderer.invokeBreakStart();
    }
  }, []);

  const handleStartBreakNow = useCallback(async () => {
    await ipcRenderer.invokeBreakStart();
  }, []);

  useEffect(() => {
    if (!countingDown) {
      // Resize window to full screen for break phase
      const renderer = ipcRenderer as typeof ipcRenderer & {
        invokeBreakWindowResize?: () => Promise<void>;
      };
      if (renderer.invokeBreakWindowResize) {
        renderer.invokeBreakWindowResize();
      }
    }
  }, [countingDown, settings]);

  useEffect(() => {
    if (closing) {
      setTimeout(() => {
        window.close();
      }, 500);
    }
  }, [closing]);

  const handlePostponeBreak = useCallback(async () => {
    await ipcRenderer.invokeBreakPostpone("snoozed");
    setClosing(true);
  }, []);

  const handleSkipBreak = useCallback(async () => {
    await ipcRenderer.invokeBreakPostpone("skipped");
    setClosing(true);
  }, []);

  const playEndSound = useCallback(() => {
    // Only play end sound from primary window
    if (
      isPrimaryBreakWindow(window.location.search) &&
      settings &&
      settings.soundType !== SoundType.None
    ) {
      ipcRenderer.invokeEndSound(settings.soundType, settings.breakSoundVolume);
    }
  }, [settings]);

  const handleEndBreak = useCallback(async () => {
    // No chime when leaving the "Break over" screen: it played at zero
    if (!breakOver) {
      playEndSound();
    }

    // Broadcast to all windows to start their closing animations
    await ipcRenderer.invokeBreakEnd();
  }, [breakOver, playEndSound]);

  const handleCountdownComplete = useCallback(() => {
    if (countdownCompleteRef.current) return;
    countdownCompleteRef.current = true;

    if (settings?.manuallyEndBreaks) {
      // Keep the window open until the user clicks "Back to work". The next
      // break is only scheduled once the break windows close.
      playEndSound();
      setBreakOver(true);
    } else {
      handleEndBreak();
    }
  }, [settings, playEndSound, handleEndBreak]);

  if (settings === null || allowPostpone === null) {
    return null;
  }

  if (countingDown) {
    return (
      <div
        className="h-full flex items-center justify-center"
        style={{ backgroundColor: "transparent" }}
      >
        {ready && !closing && (
          <BreakNotification
            onCountdownOver={handleCountdownOver}
            onPostponeBreak={handlePostponeBreak}
            onSkipBreak={handleSkipBreak}
            onStartBreakNow={handleStartBreakNow}
            postponeBreakEnabled={
              settings.postponeBreakEnabled &&
              allowPostpone &&
              !settings.immediatelyStartBreaks
            }
            skipBreakEnabled={
              settings.skipBreakEnabled && !settings.immediatelyStartBreaks
            }
            timeSinceLastBreak={timeSinceLastBreak}
            isLongBreak={isLongBreak}
            textColor={settings.textColor}
            backgroundColor={settings.backgroundColor}
          />
        )}
      </div>
    );
  }

  return (
    <div className="h-full flex items-center justify-center relative">
      {settings.showBackdrop && (
        <motion.div
          className="absolute inset-0"
          animate={{
            opacity: closing ? 0 : settings.backdropOpacity,
          }}
          initial={{ opacity: 0 }}
          transition={{
            duration: 0.5,
            delay: closing ? 0.3 : 0,
          }}
          style={{
            backgroundColor: createDarkerRgba(settings.backgroundColor, 1),
          }}
        />
      )}
      <motion.div
        className="flex flex-col justify-center items-center relative p-6 text-balance focus:outline-none w-[500px] rounded-xl"
        animate={{
          opacity: closing ? 0 : 1,
          y: closing ? -20 : 0,
        }}
        initial={{ opacity: 0, y: -20 }}
        transition={{
          duration: 0.5,
          ease: [0.25, 0.46, 0.45, 0.94], // easeOutQuart
        }}
        style={{
          color: settings.textColor,
          backgroundColor: settings.backgroundColor,
        }}
      >
        {ready && (
          <BreakProgress
            breakMessage={settings.breakMessage}
            breakTitle={settings.breakTitle}
            endBreakEnabled={settings.endBreakEnabled}
            breakLabel={breakLabel}
            onEndBreak={handleEndBreak}
            onCountdownComplete={handleCountdownComplete}
            breakOver={breakOver}
            settings={settings}
            textColor={settings.textColor}
            isClosing={closing}
            sharedBreakEndTime={sharedBreakEndTime}
          />
        )}
      </motion.div>
    </div>
  );
}
