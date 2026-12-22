/**
 * The pill above every visible agent composer: which Solidtime project this workspace logs to.
 * It is also the heartbeat: while it is mounted, the person is looking at this workspace.
 */
import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import {
  METADATA_KEY,
  WorkspaceMappingSchema,
  beatRpc,
  leaveRpc,
  settingsDefinition,
  workspaceMappingRpc,
} from "../shared/contracts";
import { setIdleMinutes, watch } from "./activity";
import { glowIcon } from "./glow-icon";
import { ProjectPicker } from "./picker";

export function SolidtimePill({ workspaceId, agentId, openPopover, openScreen, theme }: PluginComposerPillItemProps) {
  const settings = useSettings(settingsDefinition);
  const beat = useRpc(beatRpc);
  const leave = useRpc(leaveRpc);
  const getMapping = useRpc(workspaceMappingRpc);
  const raw = useWorkspace(workspaceId, (w) => w.metadata?.[METADATA_KEY] ?? null);
  const parsed = WorkspaceMappingSchema.safeParse(raw);
  const mapping = parsed.success ? parsed.data : null;
  const values = settings.status === "ready" ? settings.values : null;
  const configured = Boolean(values?.apiToken.trim());
  const tracking = configured && values?.trackAttention !== false;

  useEffect(() => {
    if (values) setIdleMinutes(values.idleMinutes);
  }, [values?.idleMinutes]);

  // Keep the latest RPC functions without re-registering on every render.
  const rpcRef = useRef({ beat, leave });
  rpcRef.current = { beat, leave };
  useEffect(() => {
    if (!tracking) return;
    return watch(
      workspaceId,
      agentId,
      (input) => rpcRef.current.beat(input),
      (input) => rpcRef.current.leave(input),
    );
  }, [tracking, workspaceId, agentId]);

  // A workspace nobody mapped yet: ask the server for its suggestion (stored on the workspace).
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!configured || mapping || asked.current === workspaceId) return;
    asked.current = workspaceId;
    void getMapping({ workspaceId }).catch(() => {});
  }, [configured, mapping, workspaceId]);

  if (settings.status !== "ready") return null;
  if (!configured) {
    return (
      <ComposerPill
        icon="Timer"
        label="Solidtime: set up"
        title="Connect Solidtime to log your time on this workspace"
        onPress={() => openScreen({ screenId: "setup" })}
      />
    );
  }
  if (!tracking) return null;

  let label: string;
  let title: string;
  if (!mapping) {
    label = "Pick a project";
    title = "Solidtime: which project is this workspace for?";
  } else if (mapping.mode === "off") {
    label = "Not tracked";
    title = "Solidtime: this workspace is not tracked. Tap to change.";
  } else if (mapping.mode === "suggested") {
    label = mapping.projectName ? `${mapping.projectName}?` : "Pick a project";
    title = mapping.projectName
      ? `Solidtime: logging to ${mapping.projectName} (${mapping.reason ?? "suggested"}). Tap to confirm or change.`
      : "Solidtime: logging without a project. Tap to pick one.";
  } else {
    label = mapping.projectName ?? "No project";
    title = `Solidtime: logging to ${label}. Tap to change.`;
  }

  // No project yet: the icon glows until someone picks one.
  const unset = mapping?.mode !== "off" && !mapping?.projectId;
  return (
    <ComposerPill
      icon={mapping?.mode === "off" ? "TimerOff" : unset ? glowIcon(theme.colors.statusWarning) : "Timer"}
      label={label}
      title={title}
      onPress={() =>
        openPopover(({ close, theme }) => <ProjectPicker workspaceId={workspaceId} theme={theme} close={close} />)
      }
    />
  );
}
