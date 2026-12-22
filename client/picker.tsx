/**
 * Picks the Solidtime project of one workspace: search, the suggestion first, and two choices that
 * matter (make it the repo's default, move the time already logged here). People who may create
 * projects can also make a new one here.
 */
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { projectsRpc, setWorkspaceMappingRpc, workspaceMappingRpc } from "../shared/contracts";
import type { ProjectSummary } from "../shared/contracts";
import { duration } from "./format";
import { NewProjectForm } from "./new-project";

export function ProjectPicker({
  workspaceId,
  theme,
  close,
}: {
  workspaceId: string;
  theme: PluginTheme;
  close(): void;
}) {
  const getMapping = useRpc(workspaceMappingRpc);
  const listProjects = useRpc(projectsRpc);
  const setMapping = useRpc(setWorkspaceMappingRpc);
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [makeDefault, setMakeDefault] = useState<boolean | null>(null);
  const [moveExisting, setMoveExisting] = useState(true);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const queryClient = useQueryClient();

  const mapping = useQuery({
    queryKey: ["solidtime", "mapping", workspaceId],
    queryFn: () => getMapping({ workspaceId }),
  });
  const projects = useQuery({
    queryKey: ["solidtime", "projects"],
    queryFn: () => listProjects({ query: "", refresh: false }),
  });

  const current = mapping.data?.mapping ?? null;
  const repoName = mapping.data?.repoName ?? null;
  // Default on when the repo has no default yet: the first choice for a repo is usually the right one.
  const makeDefaultValue = makeDefault ?? !mapping.data?.repoDefault;

  const list = useMemo(() => {
    const all = projects.data?.projects ?? [];
    const q = query.trim().toLowerCase();
    const filtered = q ? all.filter((p) => `${p.name} ${p.clientName ?? ""}`.toLowerCase().includes(q)) : all;
    // Current or suggested project first.
    return [...filtered].sort((a, b) => Number(b.id === current?.projectId) - Number(a.id === current?.projectId));
  }, [projects.data, query, current?.projectId]);

  const c = theme.colors;
  const choose = async (mode: "confirmed" | "off", project: ProjectSummary | null) => {
    setSaving(true);
    try {
      const result = await setMapping({
        workspaceId,
        mode,
        projectId: project?.id ?? null,
        makeRepoDefault: mode === "confirmed" && makeDefaultValue,
        moveExisting,
      });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.show(
        mode === "off"
          ? "This workspace is not tracked"
          : `Logging to ${project?.name ?? "no project"}${result.moved ? ` · ${result.moved} entries moved` : ""}`,
        { variant: "success" },
      );
      close();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 };
  const muted = { color: c.foregroundMuted, fontSize: 12 };

  return (
    // Paseo caps the popover's height: only the list (or the form) shrinks and scrolls, so the
    // toggles and "Don't track" below always stay visible.
    <View
      style={{
        padding: 12,
        gap: 10,
        width: 360,
        maxWidth: "100%",
        maxHeight: "100%",
        flexShrink: 1,
        minHeight: 0,
        backgroundColor: c.surface1,
      }}
    >
      <Text style={{ color: c.foreground, fontWeight: "600" }}>Solidtime project for this workspace</Text>
      {creating ? null : (
        <>
          {mapping.data ? (
            <Text style={muted}>
              {current?.mode === "suggested"
                ? current.projectName
                  ? `Suggested: ${current.projectName} (${current.reason ?? "guess"}). Confirm or pick another.`
                  : "No project yet: time is logged without one until you pick."
                : current?.mode === "off"
                  ? "Not tracked."
                  : `Logging to ${current?.projectName ?? "no project"}.`}
              {mapping.data.loggedEntries
                ? ` ${duration(mapping.data.loggedSeconds)} logged from here (last 3 weeks).`
                : ""}
            </Text>
          ) : null}
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search projects or clients"
            placeholderTextColor={c.foregroundMuted}
            autoFocus
            style={{
              color: c.foreground,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 6,
              paddingHorizontal: 8,
              paddingVertical: 6,
            }}
          />
        </>
      )}
      {projects.isLoading ? <ActivityIndicator /> : null}
      {projects.data?.error ? <Text style={{ color: c.statusDanger }}>{projects.data.error}</Text> : null}
      {creating ? (
        <ScrollView style={{ flexShrink: 1, minHeight: 120 }} keyboardShouldPersistTaps="handled">
          <NewProjectForm
            theme={theme}
            initialName={query.trim() || repoName || ""}
            clients={projects.data?.clients ?? []}
            canCreateClients={projects.data?.canCreateClients ?? false}
            onCancel={() => setCreating(false)}
            onCreated={(project) => {
              void queryClient.invalidateQueries({ queryKey: ["solidtime", "projects"] });
              void choose("confirmed", project);
            }}
          />
        </ScrollView>
      ) : (
        <>
          <ScrollView style={{ maxHeight: 260, flexShrink: 1, minHeight: 80 }} keyboardShouldPersistTaps="handled">
            {list.map((p) => {
              const selected = p.id === current?.projectId;
              return (
                <Pressable
                  key={p.id}
                  disabled={saving}
                  accessibilityRole="button"
                  accessibilityLabel={`Log to ${p.name}`}
                  onPress={() => void choose("confirmed", p)}
                  style={({ pressed }) => ({
                    ...row,
                    paddingVertical: 6,
                    paddingHorizontal: 6,
                    borderRadius: 6,
                    backgroundColor: pressed || selected ? c.surface2 : "transparent",
                  })}
                >
                  <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: p.color ?? c.border }} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: c.foreground }} numberOfLines={1}>
                      {p.name}
                      {selected ? (current?.mode === "suggested" ? "  · suggested" : "  · current") : ""}
                    </Text>
                    {p.clientName ? <Text style={muted}>{p.clientName}</Text> : null}
                  </View>
                </Pressable>
              );
            })}
            {!projects.isLoading && list.length === 0 && !projects.data?.error ? (
              <Text style={muted}>No project matches. Projects you can't see in Solidtime aren't listed.</Text>
            ) : null}
          </ScrollView>
          {projects.data?.canCreateProjects ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="New project"
              disabled={saving}
              onPress={() => setCreating(true)}
              style={{ paddingVertical: 8, paddingHorizontal: 6 }}
            >
              <Text style={{ color: c.accent }}>
                {query.trim() ? `+ New project “${query.trim()}”` : "+ New project"}
              </Text>
            </Pressable>
          ) : null}
        </>
      )}
      {repoName ? (
        <View style={row}>
          <Switch value={makeDefaultValue} onValueChange={setMakeDefault} />
          <Text style={{ color: c.foreground, flex: 1 }}>Default for new {repoName} workspaces</Text>
        </View>
      ) : null}
      <View style={row}>
        <Switch value={moveExisting} onValueChange={setMoveExisting} />
        <Text style={{ color: c.foreground, flex: 1 }}>Move time already logged from here</Text>
      </View>
      {creating ? null : (
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void choose("off", null)}
          style={{ paddingVertical: 6 }}
        >
          <Text style={{ color: c.foregroundMuted }}>Don't track this workspace</Text>
        </Pressable>
      )}
    </View>
  );
}
