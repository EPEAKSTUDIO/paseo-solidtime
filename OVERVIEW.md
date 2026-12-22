Logs the time you spend on each Paseo workspace to its project in Solidtime, so switching between
many agent sessions all day no longer means giving up on your timesheet.

## How it works

While an agent tab is in front of you and you are active, the time counts for that tab's
workspace. Switching workspace switches project. When you go idle, hide the app or leave agent
tabs, the count stops. Each stretch becomes a finished time entry in Solidtime, as you, on the
workspace's project, with the workspace's name as description and the `paseo` tag. The plugin only changes
entries it created: it extends one while you stay, and moves them when you change the workspace's
project. Fix anything else in Solidtime.

Agents' own time is not counted as yours. Optionally, it is logged separately per provider
(Claude, Codex, Antigravity...), as placeholder members, for your own stats.

## Projects

A pill above the composer shows the workspace's project; its timer pulses while the workspace has
none. Tap it to change it, make it the default for the repo, or stop tracking that workspace.

- New workspace setup has a **Solidtime project** field, prefilled with the repo's default.
- Workspaces created another way (by an agent, the CLI) get a suggestion: the repo's default, else
  a project whose name matches the repo. The pill shows it with a `?` until you confirm it.
- Time logged before you pick, or under the wrong project, moves with your choice.
- No project yet? **+ New project** in the picker creates it (name, client, billable, visible to
  everyone) and uses it. Only shown when your Solidtime role may create projects (Owner, Admin,
  Manager); a new client is likewise only offered when your role may create clients.

## Setup

Settings → Solidtime: your Solidtime URL (Solidtime Cloud or your own server) and a personal
access token (Solidtime → your profile → API tokens). Works with Paseo 0.21.6 or later, on
desktop, web, iOS and Android.

Agent stats need a second token, from a Solidtime service user with the Manager role, and
placeholder members named after the providers (`Claude`, or `Ai - Claude`). Your Solidtime admin
sets these up once; the plugin's README explains how.

## Settings

- **Idle after** (5 minutes): on desktop and web, no key, click or scroll in Paseo for this long
  stops the count. On iOS and Android the count runs while the app is open in front.
- **Shortest entry**, from 3 seconds to 1 minute (default 1 minute on desktop and web, 10 seconds
  on phones): shorter stretches on one workspace are not logged. Leaving a tab or the app ends the
  stretch at that moment.
- **Write to Solidtime** (every minute): how often pending time is sent, from every minute to
  every 30 minutes.
- **Organization**: when your account is in several, the one your time goes to (default: the
  first).
- **Log my time**, **Record agent time**: switch either off.

## What it reads and sends

It reads workspace titles, repo names and agent turn times on the daemon, and sends time entries
to the Solidtime URL you set, with your token (and the agent service token, if you add one),
and nothing anywhere else. Tokens stay in Paseo's settings on your daemon. State is kept in `$PASEO_HOME/plugin-data/solidtime/`.

## Limits

Time on a workspace's terminal or file tabs, with no agent tab in front, is not counted. Repo
defaults are per daemon. An agent turn already running when the plugin restarts is not logged.
