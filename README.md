# Pilot

> An agent that runs on your computer, on the models you bring.

Pilot is a desktop coding agent for Windows, macOS and Linux. Point it at a provider you already pay for — Anthropic, OpenAI, Google or any compatible endpoint — then give it folders to work in. It reads and edits code, runs commands, searches the web, drives a browser and shows what it changed, without sending your files anywhere except the model you chose.

## Features

- **Your models.** Anthropic, OpenAI, Google or any OpenAI-compatible endpoint, local servers included. Model presets, context limits and reasoning levels come pre-filled, and every provider stays editable.
- **Workspaces.** Add any folder, or import a `.code-workspace`. A conversation belongs to one workspace and works inside its roots.
- **A real toolset.** Read, write and edit files, run shell commands, grep and find, search and fetch the web, keep a todo list, ask you a question, and drive an interactive browser with its own tabs.
- **Code mode.** One script can call several tools in sequence and return only the part that matters, so a huge result never floods the conversation.
- **Agents and subagents.** Hand work to `explore`, `worker` or `advisor`, each with its own model if you want. Define your own agents with a model, a tool list and skills.
- **Skills, commands and hooks.** A workspace can add its own skills, slash commands and lifecycle hooks, `~/.agents` supplies machine-wide ones, and a curated set ships with the app.
- **MCP.** Connect stdio or HTTP MCP servers, OAuth included, and their tools appear beside the built-in ones.
- **Sessions that hold up.** Streaming replies, a prompt queue, edit and fork, regenerate, `/rewind` to restore files a turn changed, automatic context compaction, archive, and export/import of a whole conversation.
- **Approvals.** Choose whether only risky tool calls ask, every call asks, or nothing asks; pause a run between steps, or stop it.
- **Files and images.** Drop files into the composer, paste or attach images, and view images a model returns.
- **Bilingual.** English and 简体中文, following the system language by default.
- **Lives in the tray.** Closing the window can leave a reply running in the background.

## Install

Download the installer for your platform from [Releases](https://github.com/libondev/pilot/releases):

| platform | artifact |
| --- | --- |
| Windows (x64) | `pilot-Windows-<version>-Setup.exe` |
| macOS (Apple silicon) | `pilot-Mac-<version>-arm64-Installer.dmg` |
| macOS (Intel) | `pilot-Mac-<version>-x64-Installer.dmg` |
| Linux (x64) | `pilot-Linux-<version>.AppImage` |

Builds are not code-signed, so Windows SmartScreen and macOS Gatekeeper warn on first launch.

## First run

1. **Add a provider** in Settings → Model providers: pick a preset or fill in a base URL, a protocol and a model, then paste the API key.
2. **Add a workspace**: any folder you want Pilot to work in.
3. **Start a chat** and describe the task. `@` mentions files, and dropping a file or image into the composer attaches it.

## Your data

Conversations, settings and logs stay in `~/.config/pilot` (`PILOT_HOME` overrides it). API keys live in the OS keychain and are encrypted a second time against this machine, so a copied file is useless elsewhere and keys never appear in settings or provider files. The window itself is sandboxed and can only reach what the app exposes.

## Development

Requires Node `^22.18.0 || ^24.11.0 || >=26.0.0` (what Vite+ supports) and pnpm.

```sh
pnpm install
pnpm dev
```

| command | what it does |
| --- | --- |
| `pnpm dev` | dev server + Electron |
| `pnpm build` | type checks, bundles and a local installer in `release/<version>/` |
| `pnpm test` | unit tests |
| `pnpm typecheck` | type checks only |
| `pnpm exec vp check` | format, lint and typecheck (`--fix` writes) |

Releases are tag-driven: `pnpm version patch` (or `minor`/`major`) and `git push --follow-tags` builds the installers on GitHub and publishes them to a Release.

## License

MIT — see [LICENSE](LICENSE). The starting point was [electron-vite/electron-vite-vue](https://github.com/electron-vite/electron-vite-vue) (MIT); the app has been rewritten since.
