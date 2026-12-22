import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  beatRpc,
  createProjectRpc,
  leaveRpc,
  projectsRpc,
  setWorkspaceMappingRpc,
  settingsDefinition,
  statusRpc,
  suggestForProjectRpc,
  workspaceMappingRpc,
} from "./shared/contracts";
import { TimeService } from "./server/service";

export default function contribute(server: PluginServerContext) {
  const service = new TimeService({
    info: (message) => console.log(`[solidtime] ${message}`),
    warn: (message) => console.warn(`[solidtime] ${message}`),
  });
  const ready = service.start().catch((error) => console.error("[solidtime] start failed", error));

  const settings = server.registerSettings(settingsDefinition);
  const applySettings = (state: Awaited<ReturnType<typeof settings.read>>) => {
    service.setSettings(state.status === "ready" ? state.values : null);
  };
  void settings.read().then(applySettings);
  const stopSettings = settings.subscribe(applySettings);

  server.handle(beatRpc, async ({ workspaceId, platform }, { paseo }) => {
    await ready;
    service.usePaseo(paseo);
    return { ok: await service.beat(paseo, workspaceId, platform) };
  });

  server.handle(leaveRpc, async ({ workspaceId, agoMs }) => {
    await ready;
    return { ok: service.leave(workspaceId, agoMs) };
  });

  server.handle(statusRpc, async () => {
    await ready;
    return service.status();
  });

  server.handle(projectsRpc, ({ query, refresh }) => service.listProjects(query, refresh));

  server.handle(createProjectRpc, (input) => service.createProject(input));

  server.handle(workspaceMappingRpc, async ({ workspaceId }, { paseo }) => {
    await ready;
    const info = await service.workspace(paseo, workspaceId, true);
    const logged = service.logged(workspaceId);
    return {
      mapping: info?.mapping ?? null,
      repoName: info?.repoName ?? null,
      repoDefault: service.repoDefault(info?.repoName ?? null),
      loggedSeconds: logged.seconds,
      loggedEntries: logged.entries,
    };
  });

  server.handle(setWorkspaceMappingRpc, async (input, { paseo }) => {
    await ready;
    return service.setMapping(paseo, input);
  });

  server.handle(suggestForProjectRpc, async ({ paseoProjectName }) => service.suggest(paseoProjectName));

  const unhook = [
    server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => {
      await ready;
      await service.workspaceCreated(paseo, workspace.id);
    }),
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      await ready;
      service.turnStarted(agent, turnId, paseo);
    }),
    server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
      await service.turnEnded(paseo, agent);
    }),
  ];

  return () => {
    stopSettings();
    for (const off of unhook) off();
    void service.stop();
  };
}
