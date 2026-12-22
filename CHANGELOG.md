# Changelog

## 0.3.0 (2026-12-22)

- Agent turns: the entry grows while a turn runs (at each write), so long unattended turns show
  in Solidtime as they happen.
- Running turns survive restarts and updates: still running goes on, ended meanwhile stops where
  last seen, started meanwhile is picked up from its real start.
- A write requested during a write runs once more afterwards.

## 0.2.0 (2026-12-22)

First public release: attention per workspace to its Solidtime project, project picker (with
project and client creation for roles that allow it), new-workspace project field, agent turn
time per provider as placeholder members, adjustable shortest entry and write interval.
