import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NewWorkspaceProject } from "./client/new-workspace";
import { SolidtimePill } from "./client/pill";
import { SettingsScreen } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addComposerPillItem({ id: "project", title: "Solidtime project", Component: SolidtimePill }),
    client.addNewWorkspaceItem({ id: "project", Component: NewWorkspaceProject }),
    client.addSettingsScreen({ id: "settings", title: "Solidtime", icon: "Timer", Component: SettingsScreen }),
    // Opened from the pill when Solidtime is not connected yet.
    client.addScreen({ id: "setup", title: "Solidtime", Component: SettingsScreen }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
