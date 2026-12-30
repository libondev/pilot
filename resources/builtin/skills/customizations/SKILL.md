---
name: customizations
description: Reference for Pilot's commands, skills, agents, instruction files, hooks and MCP servers. Use when creating, fixing or explaining a customization.
---

# Pilot customizations

Use this reference before creating or repairing a customization. Copy a working example from `examples/` beside this file, or from `resources/builtin/`.

## Choose the shape

| Need | Use |
| --- | --- |
| A message the user sends on purpose, with arguments | command |
| A procedure the model loads when a matching task appears | skill |
| A separate persona with its own model, tools or instructions | agent |
| Several agents working a task together | squad |
| A constraint that must hold on every turn | instruction file (`AGENTS.md`) |
| Code around a lifecycle event | hook |
| An external tool server | MCP server |

## Precedence

- Commands, skills, agents and squads: a workspace's `.agents/...` beats the user's `~/.agents/...`, which beats `resources/builtin/...`. For skills, agents and squads the first file of a name wins; a command from a nearer source replaces the farther one.
- Instruction files: the user's enabled files first, then each workspace root's chain from the outermost ancestor down to the root; later files win.
- Built-in files are read-only in the app. Never edit `resources/builtin`; copy one out to change it.
- A prompt already built is a snapshot: an edited instruction file reaches the current conversation as a context update on the next turn.

## Commands

- Workspace `<root>/.agents/commands/**/*.md`; user `~/.agents/commands/**/*.md`; built-ins `resources/builtin/commands/*.md`.
- Frontmatter: `name` (defaults to the file stem) and `description` (shown in the menu; falls back to the first body line).
- The body becomes the user message. A folder namespaces with `:`: `review/pr.md` becomes `/review:pr`.
- Arguments: `$1` and `$2` are positional; `$ARGUMENTS` or `$@` is all of them; `${2:-fallback}` supplies a default; `${@:2}` and `${@:2:3}` slice. Quotes group a phrase.
- Save a global command with `pilot_config` action `command.save` (`name`, `description`, `content`). There is no workspace action: write the file with the file tools.
- A built-in turned off under Settings → Commands is plain text, not a command.

## Skills

- Workspace `<root>/.agents/skills/<name>/SKILL.md`; user `~/.agents/skills/<name>/SKILL.md`; built-ins `resources/builtin/skills/`.
- `description` is required. `name` defaults to the folder: lowercase a-z, 0-9 and hyphens, at most 64 characters, no leading, trailing or double hyphens, matching the folder.
- The description is the trigger and the only text in the prompt, truncated to 160 characters. Say when to use the skill, not what it contains.
- `disable-model-invocation: true` keeps it out of the catalog; `/name` still runs it, and an agent whose `skills` names it adds it to its own catalog.
- The body is read on demand. Keep it focused and move bulk into `references/`, `scripts/` or `examples/` beside it.
- A skill is also its `/name` command. A skill written now is invocable as `/name` after the next conversation or workspace switch; the model's catalog is part of the prompt, so the current conversation discovers the skill on its next turn.

## Agents

- Workspace `<root>/.agents/agents/*.md`; user `~/.agents/agents/*.md`; built-ins `resources/builtin/agents/`.
- Frontmatter: `id` (`[A-Za-z0-9_-]{1,64}`), `name`, `description` (at most 500 characters), optional `model` (`provider/model`), optional `effort` (`off|low|medium|high|xhigh|max|default`), `tools`, `skills`, `instructions`.
- `tools`: a list, where every tool inherits the global mode, or a map of `tool: inherit|always|lazy|off`. A tool the agent does not name is off.
- `skills`: `{ scope: inherit|isolated, names: [...] }`; `instructions: { scope: inherit|isolated }`. `isolated` makes this file the only source for that layer.
- The body is the agent's prompt, at most 20,000 characters, and ranks with standing instructions.
- The `id` survives a file rename; keep it stable so conversations keep pointing at the same agent. When copying an example or built-in file, choose a new `id` unless you intend to shadow the built-in agent with that `id`.
- Save or delete a global agent with `pilot_config` actions `agent.save` (`id`, `agent`) and `agent.delete` (`id`) when `pilot_config` is enabled (never hand-edit app state files); `agent.list` lists global and built-in agents. There is no workspace action: write the file with the file tools.

## Squads

- Workspace `<root>/.agents/squads/*.md`; user `~/.agents/squads/*.md`; built-ins `resources/builtin/squads/`.
- Frontmatter: `id` (`[A-Za-z0-9_-]{1,64}`), `name`, `description`, optional `leader` (an agent id), `members` (`{ agent, role }` entries), `peer_communication`, `max_wakeups`.
- The body is the squad's coordination prompt, at most 20,000 characters.
- Save or delete a global squad with `pilot_config` actions `squad.save` (`id`, `squad`) and `squad.delete` (`id`); `squad.list` lists global and built-in squads. There is no workspace action: write the file with the file tools.

## Instruction files

- One context file per directory, the first that exists: `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD`.
- User files are added under Settings → Instructions; only enabled ones reach the prompt. The shared one is `.agents/AGENTS.md` under the home directory.
- Every line is paid on every turn. Use a rule only for a constraint that must always hold, and keep it to one or two sentences.
- When editing, insert under the section that fits and leave the rest of the user's file alone.

## Hooks

- The global `hooks.json` lives in the app data directory and is edited under Settings → Hooks.
- Project hooks live in `.agents/hooks.json` and `.agents/hooks.local.json`; a workspace must be trusted before its hooks run.
- Events include `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`, `ConfigChange` and `FileChanged`; the full list is `shared/hooks/types.ts`.
- Handlers are `command`, `http`, `mcp_tool`, or `prompt`/`agent`. Keep secrets out of hook files.

## MCP

- Servers are stored in the app data `mcp-servers.json`.
- Use `pilot_config` actions `mcp.list`, `mcp.save` and `mcp.delete`. Never paste real tokens into a file; tell the user where to enter them.
- A server id is also its tool-name prefix.

## Tool names

Read `electron/main/tools/registry.ts` for the live list. The stable built-ins are `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `background`, `web_fetch`, `web_search`, `web_browser`, `ask_user`, `todo_list`, `pilot_config`, `pilot_ui`, `codemode`, `delegate`, `subagent`, `shared_note`, `shared_task`, `shared_board`, `advisor`, `read_session`, `generate_image` and `decision`. `tool_search` is added automatically for open tool catalogs or when an agent configures `lazy` tools or `mcp__*` patterns. An MCP tool is `mcp__<server>__<tool>`.

## Before finishing

- Read the file back and check that frontmatter parses, names and directories match, and every referenced path exists.
- Say what the app picks up now and what waits for a new conversation.
