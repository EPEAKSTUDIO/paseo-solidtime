/**
 * "Solidtime project" in Paseo's New workspace setup: prefilled with the repo's default (or a name
 * match), so creating the workspace is the confirmation; pick another project to log elsewhere.
 */
import { useNewWorkspace, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Combobox } from "@getpaseo/plugin/client/ui";
import type { ComboboxItem } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { METADATA_KEY, WorkspaceMappingSchema, projectsRpc, settingsDefinition, suggestForProjectRpc } from "../shared/contracts";
import type { WorkspaceMapping } from "../shared/contracts";

const OFF_ID = "__off";

export function NewWorkspaceProject() {
  const newWorkspace = useNewWorkspace();
  const settings = useSettings(settingsDefinition);
  const suggest = useRpc(suggestForProjectRpc);
  const listProjects = useRpc(projectsRpc);
  const configured = settings.status === "ready" && Boolean(settings.values.apiToken.trim()) && settings.values.trackAttention;
  const parsed = WorkspaceMappingSchema.safeParse(newWorkspace.metadata[METADATA_KEY]);
  const mapping = parsed.success ? parsed.data : null;
  const project = newWorkspace.project;

  const write = (next: WorkspaceMapping) => newWorkspace.setMetadata({ [METADATA_KEY]: next });

  // Prefill once per chosen repo, and only when the person has not picked yet.
  const prefilled = useRef<string | null>(null);
  useEffect(() => {
    if (!configured || !project || prefilled.current === project.id) return;
    prefilled.current = project.id;
    if (mapping?.reason === "picked") return;
    void suggest({ paseoProjectId: project.id, paseoProjectName: project.name })
      .then((s) =>
        write({
          mode: "confirmed",
          projectId: s.project?.id ?? null,
          projectName: s.project?.name ?? null,
          reason: s.reason,
          at: new Date().toISOString(),
        }),
      )
      .catch(() => {});
  }, [configured, project?.id]);

  if (!configured || !project) return null;

  const value: ComboboxItem | null =
    mapping?.mode === "off"
      ? { id: OFF_ID, label: "Not tracked" }
      : mapping?.projectId
        ? { id: mapping.projectId, label: mapping.projectName ?? "Project", description: mapping.reason ?? undefined }
        : null;

  return (
    <Combobox
      title="Solidtime project"
      icon="Timer"
      value={value}
      search={async ({ query }) => {
        const result = await listProjects({ query, refresh: false });
        if (result.error) throw new Error(result.error);
        const items: ComboboxItem[] = result.projects.map((p) => ({
          id: p.id,
          label: p.name,
          description: p.clientName ?? undefined,
        }));
        return [...items, { id: OFF_ID, label: "Don't track this workspace" }];
      }}
      onSelect={({ item }) =>
        write(
          item.id === OFF_ID
            ? { mode: "off", projectId: null, projectName: null, reason: "picked", at: new Date().toISOString() }
            : { mode: "confirmed", projectId: item.id, projectName: item.label, reason: "picked", at: new Date().toISOString() },
        )
      }
    />
  );
}
