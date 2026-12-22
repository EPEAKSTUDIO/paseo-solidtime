# Solidtime time tracking for Paseo

[![CI](https://github.com/EPEAKSTUDIO/paseo-solidtime/actions/workflows/ci.yml/badge.svg)](https://github.com/EPEAKSTUDIO/paseo-solidtime/actions/workflows/ci.yml)

A [Paseo](https://paseo.sh) plugin that logs the time you spend on each workspace to its
[Solidtime](https://www.solidtime.io) project, and optionally your agents' working time per
provider. What it does for the user: [OVERVIEW.md](OVERVIEW.md).

<img src="assets/screenshot-picker.png" width="360" alt="The project picker above the composer"> <img src="assets/screenshot-new-project.png" width="360" alt="Creating a project from the picker">

Works with Solidtime Cloud (`https://app.solidtime.io`) and self-hosted Solidtime (tested with
0.25). Needs Paseo 0.21.6 or later. MIT licensed.

## Install

On the daemon host:

```bash
paseo plugin install github:EPEAKSTUDIO/paseo-solidtime --ref main
```

Each app asks once to **Allow** the plugin. Then Settings → Solidtime:

1. **Solidtime URL**: `https://app.solidtime.io`, or your own server's address.
2. **API token**: Solidtime → your profile → API tokens → Create. Solidtime shows it once, and it
   expires after 12 months.

`paseo plugin update solidtime` picks up a new version.

## Solidtime setup (an admin, once)

1. **Tag `paseo`**: Solidtime → Tags → create `paseo`. Employees can't create tags. Without it,
   entries are still logged, with descriptions starting `Paseo · ` instead.
2. **Projects must be visible to the person**: employees only see public projects and projects
   they are a member of. The picker lists only those. Only Owners, Admins and Managers can create
   projects and clients, so the picker offers **+ New project** (and **+ New client**) only to
   them, with their own token. New projects get a colour from Solidtime's palette, picked from
   the name.
3. **Durations with seconds** (optional): Solidtime shows durations as hours and minutes unless
   the organization's *Time Duration Format* is set to the one with seconds.

### Agent stats (optional)

Agents' working time is logged as **placeholder members**, one per provider, so it never mixes
with people's time:

- **Placeholder members** named after the providers: `Claude`, `Codex`, `Antigravity`… An
  `Ai - ` prefix is allowed (`Ai - Claude`) and ignored when matching. Solidtime has no API to
  create placeholders: import once (Import → *Generic time entries*) a CSV like this one, then
  delete the seed entries:
  ```csv
  description,billable,client,project,tags,start,end,task,user_name,user_email
  seed (delete),false,,,,2026-01-01T00:00:00Z,2026-01-01T00:00:01Z,,Ai - Claude,ai-claude@agents.example.com
  seed (delete),false,,,,2026-01-01T00:00:00Z,2026-01-01T00:00:01Z,,Ai - Codex,ai-codex@agents.example.com
  seed (delete),false,,,,2026-01-01T00:00:00Z,2026-01-01T00:00:01Z,,Ai - Antigravity,ai-antigravity@agents.example.com
  ```
- **A service user with the Manager role**: only Managers, Admins and Owners may log time for
  another member. Its personal API token goes in each person's Settings → *Agent service token*.
  That token can read and change every entry of the organization: keep it in a password manager,
  never in chat or a repository.
- Agent entries are non-billable and show in member totals: filter people-only reports by member.

## How time is counted

- The client mounts a pill on every visible agent tab; one timer per device sends a beat every
  30 s for the most recently shown tab, while the page is visible and there was input in the last
  *idle* minutes (iOS/Android: while the app is active).
- The daemon turns beats into stretches per workspace (`server/tracker.ts`). A stretch ends on a
  switch, when the client reports leaving (the tab unmounts with no other tab of that workspace
  within 2 s, the app goes to the background, the page is hidden), or 75 s after the last beat
  (it then ends at last beat + 30 s).
- A stretch shorter than *Shortest entry* is dropped (3 s to 1 min): 60 s by default, 10 s when
  every beat of it came from iOS or Android (*Shortest entry on phones*). A leave report says how
  long ago the person left (the client waits 2 s to tell an agent-tab switch from leaving), and the
  stretch ends then.
- Description: `repo · workspace name` (just the workspace name when it already contains the
  repo's). A longer one is created in Solidtime as a
  **finished** entry (start and end set) and its end is updated at each write while it lasts. Writes happen in one pass every minute by default (Settings → *Write to Solidtime*: 1 to 30 minutes), and when Paseo stops.
  Finished entries never collide with a timer the person starts by hand (Solidtime allows one
  running timer per person).
- `$PASEO_HOME/plugin-data/solidtime/state.json` is the log and the outbox: records not yet in
  Solidtime are retried (network, 5xx, 429) until they are. An entry deleted or refused in
  Solidtime is left alone (`error` on the record). Records are kept 3 weeks.
- Agent turns (`agent.turn.before/after`, background helpers skipped) of one agent less than 5 min
  apart make one entry for the provider's placeholder member, on the workspace's project.
  A running turn's entry grows at each write, so long unattended turns show up in Solidtime while
  they run. Running turns are saved to disk: after a restart, a turn still running goes on, one
  that ended meanwhile stops where it was last seen, and one that started meanwhile is picked up
  from its real start (Paseo's `activeTurn.startedAt`).

## Organization

Time goes to the first organization of the token's account, unless the person picks another one
in Settings (shown when their account is in several). Projects, placeholder members and the
service user belong to one organization: after switching, re-pick the project of workspaces
mapped in the previous one.

## Project mapping

- Per workspace, in the workspace's metadata (`metadata.solidtime`: `confirmed` / `suggested` /
  `off`, project id and name), so every client sees the same pill.
- Per repo, a default in the store (`repoDefaults`, keyed by the repo name): set from the picker's
  *Default for new … workspaces* switch, or by the first project picked in New workspace setup.
- Suggestion order: repo default, then a name match between the repo and a project or client
  (`server/suggest.ts`), else none (logged without project until someone picks).

## Develop

```bash
npm install
npm run typecheck
npm test            # tracker, name matching, service end to end against a fake Solidtime
```

Try it in a throwaway daemon without touching your own: give it its own home and port
(`PASEO_HOME=/tmp/h PASEO_LISTEN=127.0.0.1:6799 paseo daemon run --home /tmp/h`, with
`PASEO_PASSWORD` unset and relay off in `/tmp/h/config.json`), then
`paseo plugin install $PWD --home /tmp/h`.
