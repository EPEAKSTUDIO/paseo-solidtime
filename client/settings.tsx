/** Settings screen: connect Solidtime, see what is being logged, tune idle and agent stats. */
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { ScrollView, Text, View } from "react-native";
import { settingsDefinition, statusRpc } from "../shared/contracts";
import type { Settings } from "../shared/contracts";
import { duration } from "./format";

/** Shortest-entry choices, in seconds. */
const SHORTEST = [3, 5, 10, 20, 30, 45, 60];

/** The choices, plus the stored value when it is not one of them (set by an older version). */
function seconds(current: number) {
  const values = SHORTEST.includes(current) ? SHORTEST : [...SHORTEST, current].sort((a, b) => a - b);
  return values.map((n) => ({
    value: String(n),
    label: n === 0 ? "Keep all" : n < 60 ? `${n} s` : `${Math.round((n / 60) * 10) / 10} min`,
  }));
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const getStatus = useRpc(statusRpc);
  const status = useQuery({
    queryKey: ["solidtime", "status", settings.status === "ready" ? settings.revision : ""],
    queryFn: () => getStatus({}),
    refetchInterval: 30_000,
  });
  const c = theme.colors;

  if (settings.status !== "ready") {
    return <Text style={{ color: c.foregroundMuted, padding: 16 }}>{settings.status === "loading" ? "Loading…" : settings.error}</Text>;
  }
  const values = settings.values;
  const update = (patch: Partial<Settings>) => void settings.save({ ...values, ...patch }, settings.revision);
  const s = status.data;

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <SettingsSection title="Solidtime account">
        <SettingsCard>
          <SettingsRow
            label="Status"
            hint={
              !s
                ? "Checking…"
                : !s.configured
                  ? "Not connected: paste a token below."
                  : s.connected
                    ? `${s.userName} in ${s.organizationName}`
                    : `Not connected: ${s.error ?? "unknown error"}`
            }
          />
          <SettingsInput
            label="API token"
            hint="Solidtime → your profile → API tokens → Create. It's shown only once."
            initialValue={values.apiToken}
            secureTextEntry
            placeholder="Paste your personal access token"
            onChangeText={(apiToken) => update({ apiToken: apiToken.trim() })}
          />
          <SettingsInput
            label="Solidtime URL"
            hint="https://app.solidtime.io for Solidtime Cloud, or your own server's address."
            initialValue={values.baseUrl}
            placeholder="https://app.solidtime.io"
            onChangeText={(baseUrl) => update({ baseUrl: baseUrl.trim().replace(/\/+$/, "") })}
          />
          {s && s.organizations.length > 1 ? (
            <SettingsSelect
              label="Organization"
              hint="Where your time goes. Projects and repo defaults belong to one organization."
              value={values.organizationId || s.organizationId || ""}
              options={s.organizations.map((o) => ({ label: o.name, value: o.id }))}
              onValueChange={(organizationId) => update({ organizationId })}
            />
          ) : null}
          {values.baseUrl ? <SettingsRow label="Open Solidtime">
            <ExternalLink href={`${values.baseUrl.replace(/\/+$/, "")}/time`}>My time</ExternalLink>
          </SettingsRow> : null}
        </SettingsCard>
      </SettingsSection>

      {s?.connected ? (
        <SettingsSection title="Today">
          <SettingsCard>
            <SettingsRow
              label="Logged from Paseo"
              hint={`${duration(s.today.seconds)} in ${s.today.entries} ${s.today.entries === 1 ? "entry" : "entries"}${s.pendingWrites ? ` · ${s.pendingWrites} waiting to sync` : ""}`}
            />
            <SettingsRow
              label="Now"
              hint={s.current ? `${s.current.projectName ?? "No project"} since ${new Date(s.current.since).toLocaleTimeString()}` : "Not counting (no agent tab in front, or idle)"}
            />
          </SettingsCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Your time">
        <SettingsCard>
          <SettingsSwitch
            label="Log my time"
            hint="While an agent tab is in front and you're active, the time goes to the workspace's project."
            value={values.trackAttention}
            onValueChange={(trackAttention) => update({ trackAttention })}
          />
          <SettingsSelect
            label="Idle after"
            hint="Desktop and web: no key, click or scroll in Paseo for this long stops the count."
            value={String(values.idleMinutes)}
            options={["2", "5", "10", "15", "30"].map((v) => ({ label: `${v} minutes`, value: v }))}
            onValueChange={(v) => update({ idleMinutes: Number(v) })}
          />
          <SettingsSelect
            label="Shortest entry"
            hint="Desktop and web: shorter stretches on one workspace (a quick look) aren't logged."
            value={String(values.minEntrySeconds)}
            options={seconds(values.minEntrySeconds)}
            onValueChange={(v) => update({ minEntrySeconds: Number(v) })}
          />
          <SettingsSelect
            label="Shortest entry on phones"
            hint="iOS and Android, where you flick through tabs quickly."
            value={String(values.minEntrySecondsMobile)}
            options={seconds(values.minEntrySecondsMobile)}
            onValueChange={(v) => update({ minEntrySecondsMobile: Number(v) })}
          />
          <SettingsSelect
            label="Write to Solidtime"
            hint="Pending time is sent in one go this often. Longer means fewer, later updates in Solidtime."
            value={String(values.syncMinutes)}
            options={[1, 2, 5, 10, 15, 30]
              .concat([1, 2, 5, 10, 15, 30].includes(values.syncMinutes) ? [] : [values.syncMinutes])
              .sort((a, b) => a - b)
              .map((v) => ({ label: v === 1 ? "Every minute" : `Every ${v} minutes`, value: String(v) }))}
            onValueChange={(v) => update({ syncMinutes: Number(v) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agent stats">
        <SettingsCard>
          <SettingsSwitch
            label="Record agent time"
            hint="Turn time per provider, logged as the Solidtime placeholder members Claude, Codex, Antigravity. Never counted as your time."
            value={values.trackAgents}
            onValueChange={(trackAgents) => update({ trackAgents })}
          />
          <SettingsInput
            label="Agent service token"
            hint="Token of the Solidtime service user (Manager role). Empty: agent time stays on this daemon."
            initialValue={values.agentApiToken}
            secureTextEntry
            onChangeText={(agentApiToken) => update({ agentApiToken: agentApiToken.trim() })}
          />
        </SettingsCard>
      </SettingsSection>

      {settings.saveError ? (
        <View>
          <Text style={{ color: c.statusDanger }}>{settings.saveError}</Text>
        </View>
      ) : null}
    </ScrollView>
  );
}
