import { FormGroup } from "@/components/ui/form-group";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Settings, TrayTextMode } from "../../../types/settings";
import SettingsCard from "./settings-card";

interface TrayCardProps {
  settingsDraft: Settings;
  onSwitchChange: (field: string, checked: boolean) => void;
  onTrayTextModeChange: (value: string) => void;
}

export default function TrayCard({
  settingsDraft,
  onSwitchChange,
  onTrayTextModeChange,
}: TrayCardProps) {
  return (
    <SettingsCard
      title="Menu Bar Text"
      helperText="Show timing information next to the menu bar icon."
      toggle={{
        checked: settingsDraft.trayTextEnabled,
        onCheckedChange: (checked) =>
          onSwitchChange("trayTextEnabled", checked),
      }}
    >
      <div className="space-y-4">
        <FormGroup label="Text">
          <Select
            value={settingsDraft.trayTextMode}
            disabled={!settingsDraft.trayTextEnabled}
            onValueChange={onTrayTextModeChange}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TrayTextMode.TimeToNextBreak}>
                Time to next break
              </SelectItem>
              <SelectItem value={TrayTextMode.TimeSinceLastBreak}>
                Time since last break
              </SelectItem>
            </SelectContent>
          </Select>
        </FormGroup>
        <div className="flex items-center space-x-2">
          <Switch
            checked={settingsDraft.trayTextShowSeconds}
            onCheckedChange={(checked) =>
              onSwitchChange("trayTextShowSeconds", checked)
            }
            disabled={!settingsDraft.trayTextEnabled}
          />
          <Label>Show seconds</Label>
        </div>
      </div>
    </SettingsCard>
  );
}
