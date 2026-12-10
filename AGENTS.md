# AGENTS.md — Forma web (forma-web)

Shared rules for every AI coding tool working in this repo (Claude Code, Codex, OpenCode, anything that reads AGENTS.md). Written once; CLAUDE.md imports it. Owner: Raj.

## This project
Forma / MakeTurn (maketurn.ai) web app: Express + PostgreSQL + EJS, deployed on Render. Default branch: `master`. Memory Stack project: **Forma**.

This repo is PUBLIC. Never put secrets, customer data, pricing or strategy in it.

The iOS app lives in a separate repo (LandscapeAR). Where product docs conflict, the Forma build brief wins (details are in Memory Stack, project Forma).

Forma build principles (Raj's standing rules):
- Write the failing test first; engine functions start from known numbers.
- Geometry is exact: no convex hull, bounding-box area or centroid where the real thing is computable. Mark any fallback `// APPROX:` and report it as debt.
- Never fail silently. No made-up fallback numbers.
- Variable behavior lives in configurable data (JSON/DB), not code. Presentation stays out of the data model.
- Fix data-integrity bugs before building on them; fix the cause, not the instance.
- Don't delete retired features; flag them behind `LEGACY_FEATURES`. Raj decides deletion.
- Also ask first: choosing price or labor sources, changing a recorded product decision, anything touching real homeowner data.

## Start of every session
1. Read this file, `TASKS.md`, and the brief for your task in `briefs/`.
2. Memory Stack: call `get_context` with your task as the query, project "Forma". Confirmed rules there are binding.
3. Take the top unclaimed `todo` in `TASKS.md`.

## How work moves
- Claim: change the status to `doing:claude` or `doing:codex` and put your branch name next to it. One owner per task.
- Branch: `claude/<slug>` or `codex/<slug>`. Never commit to the default branch. Never edit another tool's branch.
- Finish: open a pull request, set the status to `review`, and add a handoff note (below). Do not merge; Raj merges.
- Review: the other tool reviews when it has capacity, against the brief's success criteria.
- Out of capacity (usage limit hit)? Write the state into the Handoff log and stop. The other tool picks up from the files, planning included.

## Lanes (who does what)
- Planning, briefs, review: the strongest model available (Claude by default; Codex when Claude is out of capacity).
- Execution (code, file edits, tests): Codex, or Claude subagents on a cheaper model.
- Bulk text and mechanical work (research, drafts, copy): Dahl-hosted open models. Anything one of them drafts is reviewed by a stronger model before it is used or sent.
- Money: no paid API keys or credits. Subscriptions and free tokens only. Ask first if a task needs paid usage.

## Handoff note (end of every task)
Add a line to the Handoff log in `TASKS.md`: date, tool, task id, what changed, what is next, anything blocked. Also log decisions to Memory Stack with `log_memories`. Skip progress chatter.

## Always ask Raj first
- Deploying to production, App Store/TestFlight, or merging a PR.
- Sending any message, email or post as Raj or to real customers or investors. Show him the exact text first.
- Creating accounts or entering passwords.
- Deleting code or data.
- If a task cannot be built as written, stop and ask. Do not substitute.

## Always
- Stay inside the files and scope the brief names. Fix only what was asked.
- No secrets in the repo.
