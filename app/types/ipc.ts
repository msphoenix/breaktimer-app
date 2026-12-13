export enum IpcChannel {
  AllowPostponeGet = "ALLOW_POSTPONE_GET",
  AppInitializedSet = "APP_INITIALIZED_SET",
  AppInitializedGet = "APP_INITIALIZED_GET",
  BreakEnd = "BREAK_END",
  BreakInfoGet = "BREAK_INFO_GET",
  BreakLengthGet = "BREAK_LENGTH_GET",
  BreakPostpone = "BREAK_POSTPONE",
  BreakStart = "BREAK_START",
  BreakWindowResize = "BREAK_WINDOW_RESIZE",
  BreakTrackingComplete = "BREAK_TRACKING_COMPLETE",
  Error = "ERROR",
  SoundEndPlay = "SOUND_END_PLAY",
  SoundStartPlay = "SOUND_START_PLAY",
  SettingsGet = "SETTINGS_GET",
  SettingsSet = "SETTINGS_SET",
  TimeSinceLastBreakGet = "TIME_SINCE_LAST_BREAK_GET",
  WasStartedFromTrayGet = "WAS_STARTED_FROM_TRAY_GET",
}

export interface BreakInfo {
  isLongBreak: boolean;
  // Session the break follows and sessions per long break; null and the
  // configured interval when long breaks are off
  sessionNumber: number | null;
  longBreakInterval: number;
}
