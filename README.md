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

## Remote workspaces

Folders can also live behind WSL distributions, SSH hosts or GitHub Codespaces:

- **WSL**: requires a WSL distribution on Windows; the helper runs inside that distribution.
- **SSH**: uses the system OpenSSH client and confirms the host key before first use.
- **Codespaces**: uses GitHub CLI (`gh`) authenticated with the `codespace` scope (`gh auth refresh -h github.com -s codespace`).
- **Remote grep**: requires `ripgrep` (`rg`) on the remote environment's login-shell `PATH`; grep reports installation instructions when it is missing.
- **Remote ports**: background processes that print a `localhost` URL on SSH or Codespaces workspaces get an ephemeral loopback port forward for the clickable link, while the model reminder keeps the remote URL.
- **Stop and disconnect**: the workspace menu and chat header connection button let you disconnect SSH/WSL sessions or stop a Codespace; quitting with running Codespaces prompts before exit.
- **Remote hooks and skills**: trusted workspace hooks read and run inside the remote environment; skill downloads install into the remote `.agents/skills`, and deleting a remote skill removes it there permanently.
- A packaged app needs neither Go nor WSL on the target machine to run (a WSL workspace still needs its distribution).

## Install

Download the installer for your platform from [Releases](https://github.com/libondev/pilot/releases):

| platform | artifact |
| --- | --- |
| Windows (x64) | `Pilot-Windows-<version>-Setup.exe` |
| macOS (Apple silicon) | `Pilot-Mac-<version>-arm64-Installer.dmg` |
| macOS (Intel) | `Pilot-Mac-<version>-x64-Installer.dmg` |
| Linux (x64) | `Pilot-Linux-<version>.AppImage` |

Builds are not code-signed, so Windows SmartScreen and macOS Gatekeeper warn on first launch.

## First run

1. **Add a provider** in Settings → Model providers: pick a preset or fill in a base URL, a protocol and a model, then paste the API key.
2. **Add a workspace**: any folder you want Pilot to work in.
3. **Start a chat** and describe the task. `@` mentions files, and dropping a file or image into the composer attaches it.

## Your data

Conversations, settings and logs stay in `~/.config/pilot`. API keys live in the OS keychain and are encrypted a second time against this machine, so a copied file is useless elsewhere and keys never appear in settings or provider files. The window itself is sandboxed and can only reach what the app exposes.

## Development

Requires Node `^22.18.0 || ^24.11.0 || >=26.0.0` (what Vite+ supports) and pnpm. Running the app, tests, type checks and lint does not need Go.

```sh
pnpm install
pnpm dev
```

| command | what it does |
| --- | --- |
| `pnpm dev` | dev server + Electron |
| `pnpm build:helper` | compiles the remote Linux helpers and host askpass into `resources/remote-helper/` when sources changed or artifacts are missing |
| `pnpm build:app` | validates existing helper artifacts, then bundles the app (`vp pack && vp build`) |
| `pnpm build` | bundles and builds a local installer in `release/<version>/` after validating helper artifacts |
| `pnpm release` | rebuilds helper artifacts, then builds and publishes the release installers |
| `pnpm test` | unit tests |
| `pnpm typecheck` | type checks only |
| `pnpm exec vp check` | format, lint and typecheck (`--fix` writes) |

### Remote helper binaries

WSL, SSH and Codespaces workspaces use Go helper binaries from `resources/remote-helper/`: two static Linux helpers (amd64/arm64) plus a host-platform askpass executable. The directory is generated, gitignored and copied into packaged installers through `extraResources`; binaries and `manifest.json` are never committed. The manifest records the helper version, a hash of the Go sources and each target's digest.

- Building or rebuilding them requires Go 1.22+ (`helper/go.mod`) via `pnpm build:helper`. It skips compilation when the manifest matches the current Go sources and binaries; pass `--force` or set `PILOT_FORCE_HELPER_BUILD=1` to force a rebuild. On Windows this uses host Go when available and otherwise falls back to Go inside a WSL distribution (`PILOT_WSL_DISTRO` selects the distro); macOS and Linux require Go on the host to rebuild.
- `pnpm build:app` and `pnpm build` validate `manifest.json` and the host's helper files, then fail with instructions when artifacts are missing or stale, without invoking Go. `pnpm release` forces a helper rebuild. `pnpm dev`, `pnpm test`, `pnpm typecheck` and lint do not invoke Go.
- Packaged apps already contain the binaries, so target machines do not need Go or WSL to run the app. To build a local patch on another machine without Go/WSL, copy the matching `resources/remote-helper/` folder (including `manifest.json`) from a build of the same helper sources and run `pnpm build:app`.
- Changing helper code requires a version bump and rebuilt binaries (plus updated manifest) before packaging; see [AGENTS.md](AGENTS.md).

Releases are tag-driven: `pnpm version patch` (or `minor`/`major`) and `git push --follow-tags` builds the installers on GitHub and publishes them to a Release.

## License

MIT + NO CLAUDE License (MITNC-1.0) — see [LICENSE](LICENSE). The starting point was [electron-vite/electron-vite-vue](https://github.com/electron-vite/electron-vite-vue) (MIT); the app has been rewritten since.
