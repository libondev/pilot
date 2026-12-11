---
name: migrate
description: Bring rules, commands, skills and agents over from another agent tool
---

Bring the customizations of another agent tool into Pilot. Change nothing until the proposal is approved.

1. Inventory without writing. Scan the workspace root for the usual agent folders and files: `CLAUDE.md`, `.claude/`, `.cursor/rules`, `.cursorrules`, `.windsurf/`, `.cline/`, `.aider*`, `.continue/`, `.codex/`, `.gemini/`, `GEMINI.md`, `.github/copilot-instructions.md`, `.opencode/`, and an existing `AGENTS.md`. Read nested manifests too when a folder points at them. If more than one tool is present and the user did not name one, ask which to migrate and whether to merge or replace.

2. Map each item to the Pilot path. Read `customizations` through the skill if it is available for the exact formats, and read `electron/main/tools/registry.ts` for the tool names that actually exist.
   - Standing rules go into the workspace `AGENTS.md`, merged into the section that fits; drop tool-specific syntax.
   - Slash commands go to `<root>/.agents/commands/<name>.md` with `name` and `description` frontmatter; keep `$ARGUMENTS` placeholders and rewrite any tool name Pilot does not have.
   - Skills go to `<root>/.agents/skills/<name>/SKILL.md`; keep scripts and references, and shorten the description to one sentence under 160 characters.
   - Subagents go to `<root>/.agents/agents/<name>.md` with Pilot frontmatter (`id`, `name`, `description`, optional `model`, `tools`, `skills`, `instructions`); list only tools that exist in Pilot.
   - MCP servers go through `pilot_config` action `mcp.save`; never copy real tokens, tell the user where to enter them.
   - Hooks go to `<root>/.agents/hooks.json` only when their event and handler shape match Pilot's; otherwise list them as manual work. Imported hook scripts must not run until the user reviews them and trusts the workspace.
   - Setup notes and environment variables go into `AGENTS.md`.
   Use a global destination (`.agents` under the home directory, the app data `hooks.json`) only when the user asks for that scope.

3. Show a table: source file to target file, create or update, conflicts with an existing Pilot file, and what cannot be translated. Then the exact diffs or new bodies. End with the decisions only the user can make, and ask for approval.

4. On approval, write only what the proposal named. Read each file back and confirm the frontmatter parses and the paths are right. Report what the next conversation will discover and what still needs the user's hand: secrets, untrusted hooks, unsupported tools.

Source: ${ARGUMENTS:-another agent tool's configuration in this workspace}
