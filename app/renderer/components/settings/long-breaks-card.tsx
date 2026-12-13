import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NotificationType, Settings } from "../../../types/settings";
import SettingsCard from "./settings-card";
import TimeInput from "./time-input";

interface LongBreaksCardProps {
  settingsDraft: Settings;
  onSwitchChange: (field: string, checked: boolean) => void;
  onDateChange: (fieldName: string, newVal: Date) => void;
  onLongBreakIntervalChange: (value: string) => void;
}

const INTERVAL_OPTIONS = [2, 3, 4, 5, 6, 7, 8];

export default function LongBreaksCard({
  settingsDraft,
  onSwitchChange,
  onDateChange,
  onLongBreakIntervalChange,
}: LongBreaksCardProps) {
  const disabled =
    !settingsDraft.breaksEnabled || !settingsDraft.longBreaksEnabled;

  return (
    <SettingsCard
      title="Long Breaks"
      helperText="Take a longer break after a number of work sessions. Every break, taken or skipped, ends a session."
      toggle={{
        checked: settingsDraft.longBreaksEnabled,
        onCheckedChange: (checked) =>
          onSwitchChange("longBreaksEnabled", checked),
        disabled: !settingsDraft.breaksEnabled,
      }}
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label className="text-sm font-medium">Long break after every</Label>
          <Select
            value={settingsDraft.longBreakInterval.toString()}
            onValueChange={onLongBreakIntervalChange}
            disabled={disabled}
          >
            <SelectTrigger style={{ width: 145 }}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INTERVAL_OPTIONS.map((n) => (
                <SelectItem key={n} value={n.toString()}>
                  {n} sessions
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label className="text-sm font-medium">Long break length</Label>
          <TimeInput
            precision="seconds"
            value={settingsDraft.longBreakLengthSeconds}
            onChange={(seconds) => {
              const date = new Date();
              date.setHours(Math.floor(seconds / 3600));
              date.setMinutes(Math.floor((seconds % 3600) / 60));
              date.setSeconds(seconds % 60);
              onDateChange("longBreakLength", date);
            }}
            disabled={
              disabled ||
              settingsDraft.notificationType !== NotificationType.Popup
            }
          />
        </div>
      </div>
    </SettingsCard>
  );
}
