/**
 * A new Solidtime project, from the picker: name, client (existing or new), billable, visible to
 * everyone. Shown only to people whose role may create projects (Owner, Admin, Manager).
 */
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Switch, Text, TextInput, View } from "react-native";
import { createProjectRpc } from "../shared/contracts";
import type { ProjectSummary } from "../shared/contracts";

type ClientChoice = { kind: "none" } | { kind: "existing"; id: string; name: string } | { kind: "new"; name: string };

export function NewProjectForm({
  theme,
  initialName,
  clients,
  canCreateClients,
  onCreated,
  onCancel,
}: {
  theme: PluginTheme;
  initialName: string;
  clients: readonly { id: string; name: string }[];
  /** Only Owner, Admin and Manager may create clients: others pick an existing one or none. */
  canCreateClients: boolean;
  onCreated(project: ProjectSummary): void;
  onCancel(): void;
}) {
  const createProject = useRpc(createProjectRpc);
  const [name, setName] = useState(initialName);
  const [clientQuery, setClientQuery] = useState("");
  const [client, setClient] = useState<ClientChoice>({ kind: "none" });
  const [billable, setBillable] = useState(true);
  const [isPublic, setIsPublic] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = theme.colors;

  const matches = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    return (q ? clients.filter((x) => x.name.toLowerCase().includes(q)) : clients).slice(0, 6);
  }, [clients, clientQuery]);
  const typed = clientQuery.trim();
  const exact = clients.some((x) => x.name.toLowerCase() === typed.toLowerCase());

  const input = {
    color: c.foreground,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  };
  const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 };
  const muted = { color: c.foregroundMuted, fontSize: 12 };
  const option = (selected: boolean) => ({
    paddingVertical: 5,
    paddingHorizontal: 6,
    borderRadius: 6,
    backgroundColor: selected ? c.surface2 : "transparent",
  });

  const submit = async () => {
    if (!name.trim()) {
      setError("Give the project a name");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await createProject({
        name: name.trim(),
        clientId: client.kind === "existing" ? client.id : null,
        newClientName: client.kind === "new" ? client.name : null,
        billable,
        isPublic,
      });
      if (result.error || !result.project) setError(result.error ?? "Solidtime did not create the project");
      else onCreated(result.project);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const clientLabel =
    client.kind === "none" ? "No client" : client.kind === "existing" ? client.name : `${client.name} (new)`;

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: c.foreground, fontWeight: "600" }}>New project</Text>
      <TextInput
        value={name}
        onChangeText={setName}
        placeholder="Project name"
        placeholderTextColor={c.foregroundMuted}
        autoFocus
        style={input}
      />
      <Text style={muted}>Client: {clientLabel}</Text>
      <TextInput
        value={clientQuery}
        onChangeText={setClientQuery}
        placeholder={canCreateClients ? "Search clients, or type a new one" : "Search clients"}
        placeholderTextColor={c.foregroundMuted}
        style={input}
      />
      <View>
        <Pressable
          accessibilityRole="button"
          onPress={() => setClient({ kind: "none" })}
          style={option(client.kind === "none")}
        >
          <Text style={{ color: c.foregroundMuted }}>No client</Text>
        </Pressable>
        {matches.map((x) => (
          <Pressable
            key={x.id}
            accessibilityRole="button"
            accessibilityLabel={`Client ${x.name}`}
            onPress={() => setClient({ kind: "existing", id: x.id, name: x.name })}
            style={option(client.kind === "existing" && client.id === x.id)}
          >
            <Text style={{ color: c.foreground }} numberOfLines={1}>
              {x.name}
            </Text>
          </Pressable>
        ))}
        {canCreateClients && typed && !exact ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`New client ${typed}`}
            onPress={() => setClient({ kind: "new", name: typed })}
            style={option(client.kind === "new" && client.name === typed)}
          >
            <Text style={{ color: c.accent }}>+ New client “{typed}”</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={row}>
        <Switch value={billable} onValueChange={setBillable} />
        <Text style={{ color: c.foreground, flex: 1 }}>Billable</Text>
      </View>
      <View style={row}>
        <Switch value={isPublic} onValueChange={setIsPublic} />
        <Text style={{ color: c.foreground, flex: 1 }}>Visible to everyone (employees only see public projects)</Text>
      </View>
      {error ? <Text style={{ color: c.statusDanger }}>{error}</Text> : null}
      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={onCancel}
          style={{ paddingVertical: 6, paddingHorizontal: 10 }}
        >
          <Text style={{ color: c.foregroundMuted }}>Cancel</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Create project"
          disabled={saving}
          onPress={() => void submit()}
          style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6, backgroundColor: c.accent }}
        >
          {saving ? (
            <ActivityIndicator color={c.accentForeground} />
          ) : (
            <Text style={{ color: c.accentForeground }}>Create and use</Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}
