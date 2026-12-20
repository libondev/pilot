# 远程 Workspace 技术方案（WSL → SSH → Codespaces）

本文是实施手册与对照表：每个里程碑都列出改动点、接口契约和验收条件。实现时以本文为准，偏离时先更新本文。

## 0. 范围

**本期目标**

- workspace 成为一等实体，根目录可以属于某条远程连接（先 WSL2，再 SSH，最后 Codespaces）。
- 内置工具（`read` / `write` / `edit` / `ls` / `grep` / `find` / `bash` 与后台进程）在目标环境内执行和解析。
- workspace 周边（`@` 索引、Git 面板、checkpoint/rewind、文件预览、项目配置发现）通过同一后端工作。
- 界面：添加远程 workspace、连接状态与恢复提示、bash 工具调用展示运行环境。

**明确不做**

- 面向用户的可写编辑器（当前 `FilePreviewView` / `FileDiff` 只读）；文件“修改”仍由模型工具完成。
- 跨命令持久 shell（会话内保留 `cd`）。本地当前也没有，MVP 只保证每条命令的 cwd 正确；单列为后续决策。
- Windows 作为 SSH 远端主机（远端统一按 POSIX/Linux 处理）。
- 自定义端口转发管理：仅按需转发后台进程日志发现的 `localhost` URL，不提供浏览器内的端口转发管理面板。
- `.code-workspace` 文件中的远程根（v1 导入仍只接受本地路径）。
- 不自动把本机全局 skills / settings 同步进远端（技能显式部署到连接见 6.5）。

## 1. 关键决策

| # | 决策 | 理由 / 被否决项 |
| --- | --- | --- |
| 1 | 引入 `WorkspaceBackend`（`WorkspaceFs` + `WorkspaceExec`），所有 workspace 文件/命令访问走它 | 现在约 30 个非测试文件直接 `node:fs` / `child_process`。不在各处加 `isWsl` 分支 |
| 2 | 身份模型是 `Connection` + `WorkspaceLocation { connectionId, path }`，root 带稳定 `id` | 裸路径 IPC（`files.read(path)`、`git.file(project, …)`、mention、checkpoint、hooks 信任）必须携带连接身份，否则缓存、checkpoint、预览会串到另一台机器 |
| 3 | 一个 container 的所有 roots 属于同一 connection | 单条 `bash` 的默认环境和 cwd 必须有唯一解释；`addContainerRoot` 与 `addContainerByLocation` 校验 |
| 4 | 远端传输统一为**静态 Linux helper + stdio 协议** | 逐命令 `wsl.exe`/`ssh` 只用于 M0 原型和 helper 部署。`sh` 手写文件协议在二进制、取消、错误分类上会失控；helper 用 Go 静态编译（linux amd64/arm64） |
| 5 | MVP 先打通一条 WSL 纵切面，再迁移其余本地调用点 | 避免按本地 fs 形状全面重构后才发现路径、取消、进程生命周期不适用 |
| 6 | 最小 checkpoint（`write` / `edit` 的捕获与恢复）进入 MVP | 远程写入上线就必须能回滚，不能后补 |
| 7 | 未迁移的功能在远程 workspace 上明确报“不支持”，禁止悄悄退回本机实现 | 远程路径交给本地 fs 只会得到错误结果或报出误导性错误 |
| 8 | SSH 用系统 OpenSSH 进程传输，不同时做 `ssh2` | 直接复用 `~/.ssh/config`、agent、`ProxyCommand`、host key 校验；Codespaces 的 `gh code spaces ssh` 也作为启动来源 |
| 9 | 远端文件工具需要自己的路径解析与实现 | pi 的 `utils/paths.js` 用宿主 `node:path` / `homedir()` / `realpathSync`：Windows 上 `win32.resolve('/home/x')` 会带盘符、`~` 指 Windows 家目录。只复用字节级逻辑（编码、行尾、缩进修复） |
| 10 | `spawn` 是一等接口，`exec` 只是收集输出的包装 | 取消/超时/后台进程都要能终止远端进程组，而不能只杀 `wsl.exe`/`ssh` 进程 |
| 11 | 连接状态显式建模；断线不产生假数据 | 不能把不可用映射成 `exists=false`、空索引、`git` 无修改；写操作在结果未知时不自动重放 |
| 12 | 连接目标（distro / host+port+user）是不可变身份；改目标等于新建连接 | 旧 checkpoint 不能恢复到另一台机器；运行时缓存按连接代际失效 |

**已确认（M0 前拍板）**

- 采用 Go helper 静态二进制方案：仓库增加 `helper/` 源码、`scripts/build-remote-helper.mjs`、CI 交叉编译 linux amd64/arm64，随 electron-builder extraResources 打包。
- 新建脚本权限：默认 0644；覆盖已有文件保留原 mode（含 755）；`write` 新建内容以 `#!` 开头时自动设为 0755。

## 2. 领域模型与持久化

### 2.1 类型（`shared/workspace/connections.ts`，主进程与渲染进程共用）

```ts
export type ConnectionKind = 'local' | 'wsl' | 'ssh'
export type ConnectionId = string // local 为固定值 'local'，其余为 uuid

export type LocalConnection = { id: 'local'; kind: 'local'; name: string }
export type WslConnection = { id: ConnectionId; kind: 'wsl'; name: string; distro: string }
export type SshConnection = {
  id: ConnectionId
  kind: 'ssh'
  name: string
  host: string
  port: number
  user: string
  /** 密钥/agent 优先；密码或 passphrase 只存 credentialStore，不落库 */
  auth:
    | { kind: 'agent' }
    | { kind: 'key'; keyPath: string; credentialId?: string }
    | { kind: 'password'; credentialId: string }
  proxyCommand?: string | null
}
export type Connection = LocalConnection | WslConnection | SshConnection

export type WorkspaceLocation = { connectionId: ConnectionId; path: string }
export type WorkspaceRoot = {
  id: string // 稳定 id（uuid），容器内唯一
  connectionId: ConnectionId
  path: string // 本地为 Windows/主机绝对路径，远端为 POSIX 绝对路径
  name: string | null
}
```

- `ChatContainer.roots: WorkspaceRoot[]`；`containers.roots` 仍序列化为 JSON。`roots` 唯一索引比较序列化结果，保持可用。
- 新增表 `connections`（`shared/chat/chat-db.ts`，与 containers 同库）：`id, kind, name, config json, created_at, updated_at`。不存运行状态。
- 凭据：SSH 密码/passphrase 通过 `credentialStore`（`electron/main/credentials.ts`），id 形如 `ssh:<connectionId>:password`；`SshConnection` 只保存 credentialId 引用。
- 设置项（`shared/settings/settings-keys.ts`）：`remote.lastWslDistro`、`remote.lastWslPath`（可选，用于弹窗记忆）。

### 2.2 路径规则

- 远端的 `path` 一律 POSIX 绝对路径，由后端类型决定语义；禁止把远端路径交给宿主 `node:path` 的 `resolve` / `relative` / `join` / `basename` 做规范化（`basename` 按 `/` 手写或使用 `node:path/posix`）。
- `~` 展开使用**连接握手返回的 home**，不是宿主 `homedir()`。
- `createPathResolver`（`electron/main/tools/paths.ts`）改为基于连接：
  - 输入相对路径 → 相对当前根/主根解析为主机或远端 POSIX 路径；
  - 根标签（`frontend/src/a.ts`）规则保留；
  - 绝对路径：远端保持原样，绝不经过 `win32.resolve`、`gitBashDrivePath`；
  - 返回 `{ location, path, note }`。
- `isInside` 按连接判断：本地保留 `realpathSync.native`；远端用 POSIX 前缀/相对判断，必要时经后端 `realpath`（带缓存）。
- 显示格式：本地维持现状；远程为 `<连接名> · <路径>`，路径在 home 下时用 `~/...` 缩短。
- “在文件夹中显示”：WSL 映射为 `\\wsl.localhost\<distro>\<linux path>`；SSH 隐藏该按钮（v1）。

## 3. 后端接口契约

接口放 `electron/main/workspace/types.ts`，本地与远程实现分别放 `local.ts`、`remote.ts`。渲染进程只看到类型和状态，不直接调用。

### 3.1 文件操作

```ts
export type RemoteFsErrorCode =
  | 'not_found'
  | 'permission'
  | 'exists'
  | 'is_dir'
  | 'not_dir'
  | 'not_empty'
  | 'io'
  | 'disconnected'
  | 'unsupported'

export type RemoteStat = {
  type: 'file' | 'dir' | 'symlink' | 'other'
  size: number
  mode: number // POSIX mode bits，本地由 fs.stat().mode 映射
  mtimeMs: number
}

export type RemoteDirEntry = { name: string; type: RemoteStat['type']; size?: number }

export interface WorkspaceFs {
  stat(location: WorkspaceLocation): Promise<RemoteStat>
  exists(location: WorkspaceLocation): Promise<boolean>
  list(location: WorkspaceLocation): Promise<RemoteDirEntry[]>
  readFile(location: WorkspaceLocation, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<Buffer>
  readRange(location: WorkspaceLocation, offset: number, length: number, signal?: AbortSignal): Promise<Buffer>
  writeFile(
    location: WorkspaceLocation,
    content: Buffer,
    options?: { signal?: AbortSignal; createMode?: number; preserveMode?: boolean },
  ): Promise<{ mode: number }>
  mkdir(location: WorkspaceLocation, options?: { recursive?: boolean }): Promise<void>
  remove(location: WorkspaceLocation, options?: { recursive?: boolean }): Promise<void>
  rename(from: WorkspaceLocation, to: WorkspaceLocation): Promise<void>
  chmod(location: WorkspaceLocation, mode: number): Promise<void>
  realpath(location: WorkspaceLocation): Promise<string>
}
```

契约：

- 全部异步。`exists` 仅在后端明确返回 `ENOENT` 时为 `false`；连接断开/超时必须抛错。
- `writeFile`：已有文件保留原 mode（`preserveMode !== false` 时），新文件使用 `createMode ?? 0o644` 并由进程 umask 生效；返回落盘后的 mode。恢复 checkpoint 需要保留 mode 时由调用方传原 mode + `chmod`。
- `readFile` 超过 `maxBytes`（默认 8 MiB）抛 `unsupported`/明确错误；大文件走 `readRange`，预览/工具按需截断。
- 本地实现保持现有行为；本地新文件/覆盖模式的语义与现有 `fs.writeFile` 保持一致（新增 `stat` 保留 mode 的逻辑不改变本地默认）。
- 不提供 `watch`（v1 无需求；文件预览靠刷新/重开）。

### 3.2 命令执行

```ts
export type ProcessStart = {
  /** 工作目录：远端 POSIX 绝对路径，或本地路径 */
  cwd: string
  /** 可执行文件名或完整路径；shell 模式下为目标环境登录 shell 的 `-lc` 命令 */
  program: string
  args?: string[]
  /** 'command' 表示交给远端 bash -lc <command>（模型 bash 工具使用） */
  mode: 'argv' | 'bash-login'
  env?: Record<string, string>
  signal?: AbortSignal
}

export type ProcessExit = { exitCode: number | null; signal: string | null }

export interface ProcessHandle {
  pid: number | null
  onOutput(listener: (chunk: Buffer) => void): () => void
  wait(): Promise<ProcessExit>
  kill(signal?: 'TERM' | 'KILL'): Promise<void>
}

export interface WorkspaceExec {
  spawn(connectionId: ConnectionId, request: ProcessStart): Promise<ProcessHandle>
  /** 收集输出，给 git / rg / find 等内部调用 */
  capture(
    connectionId: ConnectionId,
    request: ProcessStart & { maxBuffer?: number; timeoutMs?: number },
  ): Promise<{ stdout: Buffer; stderr: Buffer } & ProcessExit>
}
```

契约：

- 进程在目标环境内创建独立进程组（helper 做 `setsid`）；`kill` 杀整个进程组并升级 `SIGKILL`。
- `signal` 取消与超时由调用方/`capture` 触发 `kill`；超时错误格式与 pi 的 bash 工具约定一致（抛出 message 以 `timeout:<秒>` 开头，取消抛 `aborted`），由 `createBashTool` 转成用户可见文案。
- 远端 `bash` 模式固定用 `bash -lc`（取用户登录环境里的 PATH/go/node）；本地维持现有 Git Bash 配置（`bash-windows.ts`）。
- 远端环境不继承 Windows 的 `PATH` / `SystemRoot` 等；注入 `request.env`（hook env 等）+ `TERM=dumb`、`LANG=C.UTF-8`（若无既有值）。
- 后台进程（`background/registry.ts`）改为持有 `ProcessHandle`，`stop` 调后端 `kill`；URL 解析保留。

### 3.3 连接与状态

```ts
export type ConnectionState =
  | { state: 'unknown' }
  | { state: 'connecting' }
  | { state: 'ready'; home: string; platform: 'linux'; arch: string; helperVersion: string }
  | {
      state: 'unavailable'
      reason:
        | 'not_installed'
        | 'distro_missing'
        | 'distro_unavailable'
        | 'auth_failed'
        | 'host_key'
        | 'unreachable'
        | 'helper_failed'
        | 'protocol_mismatch'
        | 'unsupported_platform'
      message: string
    }

export interface WorkspaceBackend {
  connectionId: ConnectionId
  fs: WorkspaceFs
  exec: WorkspaceExec
  status(): ConnectionState
  ensure(signal?: AbortSignal): Promise<ConnectionState>
  subscribe(listener: (state: ConnectionState) => void): () => void
  dispose(): Promise<void>
}
```

契约：

- `status()` 读缓存，供同步代码（容器列表）使用；真实探测通过 `ensure()` 异步完成并广播 `connections:changed`。
- 每次 fs/exec 调用前 `ensure()`；不可用抛 `RemoteFsError('disconnected')` / 连接错误，绝不返回空结果。
- 连接断开后缓存失效（realpath、目录列表、索引）；旧代际的在途请求结果被丢弃，不能覆盖新状态。
- 运行时状态（不是持久化设置）：`electron/main/workspace/connections.ts` 持有连接表、backend 实例、状态广播。

## 4. 传输层：helper 与协议

### 4.1 Helper

- 源码 `helper/`（Go module，无第三方依赖优先），产物 `pilot-helper`，`CGO_ENABLED=0`，目标 `linux/amd64` 与 `linux/arm64`。
- 构建：`scripts/build-remote-helper.mjs` 交叉编译到 `resources/remote-helper/pilot-helper-linux-<arch>`；开发环境脚本按需构建；发布流水线构建并随 `electron-builder.json` 的 extraResources 打包。版本号与客户端常量一致，握手版本不一致时重新上传。
- 协议：stdio 上 **4 字节大端长度 + UTF-8 JSON**。stdout 只走协议帧；stderr 只写 helper 日志，客户端保留最近若干 KB 用于报错。
  - 握手：客户端发 `{ id, method: 'hello', params: { protocol: 1, clientVersion } }`；helper 回 `{ os, arch, home, uid, helperVersion, protocol }`。
  - 请求/响应：`{ id, method, params }` → `{ id, ok: true, result }` 或 `{ id, ok: false, error: { code, message } }`。
  - 事件：`{ event: 'proc.stdout' | 'proc.stderr' | 'proc.exit', params: { procId, ... } }`。
  - 方法（v1，M0 已实现）：
    - `hello`（`{ protocol, clientVersion }` → `{ protocol, helperVersion, os, arch, home, uid }`；协议或版本不匹配报 `protocol_mismatch`）
    - `ping`
    - `fs.stat`（`{ path }` → `{ type, size, mode, mtimeMs }`；`type` 为 `file|dir|symlink|other`，跟随符号链接）
    - `fs.list`（`{ path }` → `{ entries: [{ name, type }] }`）
    - `fs.realpath`（`{ path }` → `{ path }`）
    - `fs.read`（`{ path, offset, length }` → `{ dataBase64, eof }`；默认 1 MiB，上限 4 MiB）
    - `fs.writeOpen`（`{ path, createMode? }` → `{ writeId }`，以 `O_WRONLY|O_CREATE|O_TRUNC` 打开：已有文件保留原 mode，新文件 `createMode & umask`）、`fs.writeChunk`（`{ writeId, dataBase64 }`）、`fs.writeClose`（`{ writeId }` → `{ mode }`）
    - `fs.mkdir`（`{ path, recursive }`，0755）、`fs.remove`（`{ path, recursive }`，路径不存在报 `not_found`）、`fs.rename`（`{ from, to }`）、`fs.chmod`（`{ path, mode }` → `{ mode }`）
    - `proc.start`（`{ cwd, mode: 'argv' | 'bash-login', program?, args?, command?, env? }` → `{ procId, pid }`；helper 以新进程组启动，`bash-login` 用 `bash -lc`，环境合并 helper 继承环境 + 覆盖项，缺省补 `TERM=dumb` / `LANG=C.UTF-8`）
    - `proc.kill`（`{ procId, signal?: 'TERM' | 'KILL' }`；对进程组发信号，2s 后升级 `SIGKILL`；未知 procId 幂等返回成功）
    - `cancel`（`{ id }`；客户端超时/中止时尽力发送，仅标记型请求响应）
  - 错误码：`ENOENT→not_found`、`EACCES/EPERM→permission`、`EEXIST→exists`、`EISDIR→is_dir`、`ENOTDIR→not_dir`、`ENOTEMPTY→not_empty`，参数/请求错误 `invalid`，未知方法 `unsupported`，其余 `io`。
  - 事件：`proc.output` `{ procId, stream: 'stdout'|'stderr', dataBase64 }`（32 KiB 分块）、`proc.exit` `{ procId, exitCode, signal }`。
  - 二进制字段 v1 用 base64。帧上限 8 MiB；写请求超时/中止由客户端 `writeClose` 收尾。
- 部署：
  - 路径 `$HOME/.cache/pilot/helper/<version>/pilot-helper`（`XDG_CACHE_HOME` 优先）；当前 `pilot-helper` 版本 `0.1.1`，与 `protocol.ts` 的 `remoteHelperVersion` 保持一致（不一致时握手指报 `protocol_mismatch`）。
  - 上传：先 `sh -c` 检查可执行文件是否存在；缺失时通过 stdin 管道写入临时文件、`chmod 755`、`mv` 到目标路径。
  - 启动：`spawn` 启动器进程并用 stdio 管道承载 helper 协议；helper stdin EOF 时关闭未完成的写句柄并向已跟踪进程组发 SIGTERM（超时升级 SIGKILL）后退出。
  - 二进制定位（`helper-binary.ts`）：`PILOT_HELPER_BINARY` 优先，其次依次查找 `process.resourcesPath/remote-helper`、`APP_ROOT/resources/remote-helper`、`process.cwd()/resources/remote-helper`（测试环境会继承安装版应用的 `APP_ROOT`，因此必须检查文件存在而不是只取第一个路径）。
  - 构建：`scripts/build-remote-helper.mjs` 输出到 `resources/remote-helper/`（含 `manifest.json`，已 gitignore）；宿主无 `go` 且平台为 Windows 时回退到 WSL 发行版内交叉编译（可用 `PILOT_WSL_DISTRO` 指定）；`build:helper` 按源码 hash 与 manifest 按需编译（`--force`/`PILOT_FORCE_HELPER_BUILD=1` 强制），`build:app` 只校验产物不编译，`release` 强制构建，发布工作流通过 `actions/setup-go` 提供 Go。
  - **WSL 调用约定（M0 实测陷阱）**：执行 Linux 命令必须用 `wsl.exe -d <distro> -e <cmd...>`，不要用 `--`——`--` 经默认 shell 预处理会展开/破坏脚本里的 `$VAR`。`wsl.exe -l -q` 与自身错误输出按 UTF-16LE 解码。
  - `HelperClient`（`electron/main/workspace/helper-client.ts`）：握手校验协议与版本，请求超时/中止、进程输出事件按 procId 分发；在 handle 创建前到达的输出先进入进程 backlog（首个监听者订阅时补发），避免 `proc.start` 响应与首批输出同包时丢输出；连接断开时所有 pending 请求与 `wait()` 以 `disconnected` 拒绝。
- 客户端 `electron/main/workspace/helper-client.ts`：
  - 帧读写、请求 id、并发上限（如 32）、每请求超时、取消联动 `AbortSignal`、进程输出事件订阅、断线时的统一错误与 pending 清理；
  - 传输只依赖“如何启动/上传 helper”的适配器，WSL 与 SSH 各自实现该适配器（见 4.2/4.3）。

### 4.2 WSL 适配器（`electron/main/workspace/transports/wsl.ts`）

- 列发行版：`wsl.exe -l -q`，输出按 UTF-16LE 解码（去 BOM/NUL/CR），过滤空行；`wsl.exe` 缺失时视为 `not_installed`。
- 状态探测：先确认发行版存在；启动 helper 时 `wsl.exe -d <distro> -- <helperPath>`（首次会唤醒发行版，设置连接超时与重试提示）。
- 上传 helper：`wsl.exe -d <distro> -- sh -c 'mkdir -p ...; cat > ...tmp'`，二进制写 stdin；后续 `chmod`/`mv` 同一条脚本；退出码与 stderr（UTF-16 混编需按错误场景分别解码）映射到失败原因。
- 断开/关机：helper 进程退出或写管道 EPIPE → 状态 `unavailable`；下次操作 `ensure()` 重新启动 helper（`wsl --shutdown` 后首次可能多花数秒启动 VM，给用户“连接中”状态）。
- reveal 映射到 `\\wsl.localhost\<distro>\...`（仅用于资源管理器，不用于数据访问）。
- 无发行版时弹窗/入口明确说明。

### 4.3 SSH 适配器（M5，`electron/main/workspace/transports/ssh.ts`）

- 使用系统 OpenSSH 客户端（`ssh`），不引入 `ssh2`。启动前检查 `ssh -V`；缺失 → `not_installed`。
- 连接参数：根据连接配置拼装 `ssh -T` 选项；`Host` 优先允许用户填 `~/.ssh/config` 的别名以复用既有配置；`Port`/`User` 仅在显式配置时传参。支持连接配置里的 `ProxyCommand`（转成 `-o ProxyCommand=...` 或依赖 config 条目）。
- host key：默认 `StrictHostKeyChecking=yes`。首次连接未知主机时，尝试 `ssh-keyscan` 取指纹并经渲染进程确认后再写入 known_hosts（绝不静默信任）。
- 认证：agent / 私钥优先；密码或私钥 passphrase 通过 `SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force`（需在 M5 首日验证 Windows OpenSSH 行为）从主进程 credentialStore 注入，不写命令行。
- 上传 helper：`ssh -T ... -- sh -c 'mkdir -p ...; cat > tmp'` 写 stdin，之后 `chmod`/`mv`；启动 `ssh -T ... -- <helperPath>`。
- 断线/重连：保持 keepalive（`ServerAliveInterval`），失败进入 `unavailable` 并分类 `unreachable` / `auth_failed` / `host_key`；下次操作或用户点重试时重连。
- 与 Codespaces：M6 通过 `gh codespace ssh` 或 ssh config 的 `ProxyCommand` 使用同一 SSH 适配器；额外做休眠/启动状态与端口转发。

## 5. 工具层改造

### 5.1 运行上下文

- `ToolHost`（`electron/main/tools/types.ts`）增加连接身份与后端访问：`connectionId`、`workspace: { location, fs, exec, path }`（或等价的 `backend` 句柄）；`roots` 由 `NamedRoot` 扩展带上 `connectionId`（`shared/chat/workspace-labels.ts`）。
- `chat-run.ts` 构建 host 时从 container 的连接创建/获取 backend；`worker`/`explore`/`subagent`/`codemode` 沿用同一 host；`declarationHost` 也要能在不连接的情况下构造声明（只用路径语义，不发起远端 IO）。
- 所有工具在远程 workspace 上拿到的 cwd 是远端 POSIX 路径。

### 5.2 文件工具（`read` / `write` / `edit` / `ls`）

- 不能复用 pi 工具的路径解析：pi `utils/paths.js` 的 `normalizePath`/`resolvePath` 使用宿主 `node:path`/`homedir()`/`realpathSync`，在 Windows 宿主上会把 `/home/u/code` 解析成带盘符路径，`~` 指向 Windows 家目录。
- 方案：把 `electron/main/tools/file-tools.ts` 现有的字节级逻辑抽成与传输无关的纯函数（`ByteSample`、`inspectTextBytes`、`preserveExistingFormat`、`edit-diagnostics.ts` 的匹配/缩进修复），本地工具保持 pi 工厂 + operations 不变；远程 workspace 使用自有实现，schema、输出格式、提示文案与 pi 保持一致：
  - `read`：按后端 `readFile`/`readRange` 读取（带大小上限/截断规则），二进制/非 UTF-8 提示、图片（按 magic MIME）输出与原工具一致；行号规则一致。
  - `write`：先做 BOM/CRLF 保留计算，再 `fs.writeFile`（默认保留已有 mode，新文件 0644）；编码保护（U+FFFD 覆盖非 UTF-8）一致。
  - `edit`：读 Buffer → 与原逻辑相同的错误诊断/缩进修复/多重 edit 原子性 → `fs.writeFile` 保留 mode；全有或全无。
  - `ls`：后端 `stat`/`list`，输出格式同 pi。
- 工具描述保持与本地一致（不因远程改 schema），路径解析由 `host.resolvePath` 统一完成后再传后端。

### 5.3 `grep` / `find`

- `grep`：新增自有模块（注册替换 pi 的 `createGrepTool`），参数签名与输出格式沿用 pi：在目标后端执行 `rg --json --no-config --hidden --line-number`（及 `--ignore-case`/`--fixed-strings`/`--glob`/`--context`），解析事件生成同样的输出文本与 `details`。
  - 本地继续使用随包附带的 `rg.exe`（`tools/paths.ts` 的 PATH 方案保留）；远端使用发行版/服务器上的 `rg`，缺失时回明确错误（提示安装 ripgrep），不静默退化为慢速遍历。
  - 结果路径保持目标环境绝对路径/相对搜索目录的现有规则；返回给模型的路径是远端 POSIX 路径。
- `find`：`electron/main/tools/find.ts` 的遍历改为后端能力：
  - 优先在后端执行 `git -C <base> ls-files --cached --others --exclude-standard -z -- <prefix>`（与现有 `listWithGit` 同样的语义，只是跑在目标环境）；
  - 非 git 目录：后端执行 `rg --files --hidden`（若可用），否则 helper 实现受限广度遍历（沿用 `SKIP_DIRS` 与 `walkFiles` 的限额语义）；忽略规则通过后端读取 `.gitignore` 链在 JS 侧过滤，与现有 `git-ignore.ts` 用同一套规则。
  - 保留现有模式匹配与排序逻辑（纯计算部分不动）。

### 5.4 `bash`

- pi 的 `createBashTool` 支持注入 `operations`（`BashOperations.exec`），无需重写工具本体；`electron/main/tools/builtins.ts` 按 workspace 后端选择：
  - 本地：维持 `bash-windows.ts` 现有 Git Bash / `commandPrefix` / proxy 注入；
  - 远端：`operations.exec` 调后端 `exec.spawn`，`mode: 'bash-login'`，`command` 由 pi 传入；输出到 `onData`；取消（signal）→ 杀远端进程组并抛 `aborted`；超时 → 抛 `timeout:<秒>`（与 pi 的格式化逻辑一致）；cwd 不存在时按 pi 文案报错（先 `stat` 校验或映射 helper 错误）。
- `bash` 工具描述/guideline 保持现状（不向模型暴露传输细节，但 prompt 中 workspace 路径已是远端路径）。
- 后台模式 `withBackgroundMode`（`tools/bash-background.ts`）+ `background/registry.ts` 改用后端 `spawn` 与 `ProcessHandle`；`ChatBackgroundProcess` 增加 `connectionId` 与运行环境展示字段；`stop` 走后端杀进程组。
- 环境变量：`host.env` 的 hook env 透传；不携带 Windows 专有变量；远端 UTF-8，无 `chcp`。

### 5.5 远程不支持时的行为

- 未迁移到后端的工具/入口（例如远程 `.code-workspace` 导入、远程文件 reveal）必须返回明确的“不支持”错误文案，不能落到本机路径实现。

## 6. Workspace 周边模块

### 6.1 `@` 文件索引（`electron/main/file-index.ts`、`file-walk.ts`、`workspace-files.ts`）

- `searchWorkspaceFiles` 的 roots 改为带连接身份；缓存 key 包含连接 id 与根路径。
- 后端加载：优先在目标环境执行一次 `git ls-files`（或 `rg --files`）取全量，再本地模糊匹配；非 git 时 helper 批量遍历返回（一次 RPC 返回列表，避免逐目录往返）。
- `mentionPathOf` / `files.mention` / 提及 HTML 中的路径：带连接身份；预览/打开时按 location 解析。
- 失败（连接不可用）时返回明确错误/空态由 UI 表达，不缓存空结果。

### 6.2 Git 面板（`electron/main/git-diff.ts`）

- `git` 调用全部改为后端 `capture`（`git -c core.quotepath=false ...`），cwd 为后端根；文件读取/字节数统计走 `fs.readRange` 或 `fs.readFile`；`discardUnstaged` 经后端执行。
- `GitFileRequest`/`project` 等 IPC 参数带上连接/位置；返回的路径展示远端路径。
- `files.reveal` 对 WSL 映射 UNC；SSH 隐藏/禁用。
- 连接不可用时面板显示不可用状态，不显示“无变更”。

### 6.3 Checkpoint / rewind（`electron/main/checkpoints.ts`）

- 捕获时机：`captureBefore` 从同步改为异步（`createCallGate` 在工具执行前 await），从后端读取文件与 `stat`（大小上限与现在一致 256 KiB）。
- 记录增加：`connectionId`、远端路径、原文件 mode、目标指纹（连接类型+distro/host+port+user）。恢复到目标不匹配的连接时拒绝。
- Blob 仍保存在本机数据目录（内容寻址不变）。
- 恢复：经后端写入并 `chmod` 回原 mode；删除经后端 `remove`；恢复前冲突检测（当前内容哈希）与断线部分成功提示；写请求结果未知（例如连接在写入后断开）标记为“未知”，要求重新读取确认，不自动重放。
- `rollbackPreview`/`rollback`/`turnBefore` 等 IPC 改为按 location 读取；`rollbackPreview` 已是异步 IPC 可直接 await。
- 相关测试（`checkpoints-*.test.ts`）保留并新增远端后端 fake 的权限/冲突/断线用例。

### 6.4 文件预览（`electron/main/file-preview.ts`）

- `files.read` 参数从裸 path 改为带 location（或 `{ connectionId, path }`）；预览内容经后端读取（MAX_BYTES 截断规则保留）。
- PDF 流：`pilot-preview://` 的授权 token 绑定 `{ connectionId, path }`，由主进程经后端 `readRange` 流式输出（不再 `net.fetch(file://)`）；SSH 同理。
- `files.reveal`：仅本地/WSL 提供，WSL 映射 UNC。

### 6.5 项目配置发现（`instructions.ts`、`skills.ts`、`command-discovery.ts`、`agents.ts`、`hooks`、`system-prompt.ts`）

- 这些模块按 workspace 根读取本地文件；远程 workspace 下改为经后端读取（缓存按连接失效）。
- 用户级全局配置（`~/.agents`、本机 skills）保持在主机侧，不混入远端来源；来源标识保留（workspace vs user）。
- 已知约束（远端工作区与主机技能）：主机侧技能目录（全局 `~/.agents/skills`、导入目录、`resources/builtin/skills`）在远端工作区仍进入模型技能目录与 `/name` 块，**跨连接访问仅限已登记技能文件夹且只读**：`createPathResolver` 对远端上下文里的宿主机盘符/UNC 路径，落在 `hostSkillRoots()`（`electron/main/skill-roots.ts`，经 `workspacePathOptions()` 注入）内时返回 `local` location，否则明确报错，绝不拼到远端 cwd 下；`withResolvedPath`（`electron/main/tools/builtins.ts`）按 `location.connectionId` 分派，`read`/`ls`/`grep` 走本地后端执行，`find` 消费 location 自动走本地，`edit`/`write` 拒绝并说明只读。
- 约束：**脚本只在文件所在的连接执行**。技能是文件夹（`SKILL.md`、相对引用、`examples/`、`scripts/`），在远端工作区读主机技能的文本与引用文件走上面的只读路由，但在 WSL/SSH 的 `bash` 里执行其脚本必须先把技能显式部署到该连接（后续能力：`<connection home>/.agents/skills/<name>`，复用 `skill-remote.ts` 的 `uploadSkillDir`，并让来源解析为远端连接发现连接全局 `~/.agents/skills`）；不做 `bash`/脚本的静默主机回退。新增带 `path` 的工具或新的主机路径来源时须沿用同一连接身份与路由规则，并由真实 WSL 集成测试（`wsl-tools.integration.test.ts` 从远端工作区读取主机技能引用文件）覆盖。
- hooks：项目级 hook 配置从远端读取；hook 命令的工作目录/执行后端跟随 workspace 连接（与工具一致的 cwd/环境）；用户级 hook 仍在本机执行。若某类 hook 暂不支持远端，明确报错。
- `SettingsWorkspace.roots` 等设置页数据结构增加连接信息（或仅显示远程只读行），`settings/defaultWorkspace` 保持本地。

### 6.6 系统提示与展示

- `workspaceHint`（`system-prompt.ts`）按远端 POSIX 路径和连接名描述。
- 会话标题、工具输出、提及、diff 中的路径统一为远端路径显示；`PanelToolbar` 的复制路径复制远端路径，reveal 按连接映射。

## 7. 连接状态、错误与恢复

- 状态机：`unknown → connecting → ready | unavailable`；任何 fs/exec 错误触发状态复核并广播。区分错误原因（发行版不存在/未运行、认证失败、host key、不可达、helper 失败、协议不匹配、平台不支持）。
- `ChatContainer.available` 不能再用同步 `existsSync`：主进程依据连接状态缓存计算并随 `containers`/`connections` 事件推送；目录本身不存在与连接不可用分开表达。
- 断线语义：
  - 读操作报连接错误；
  - 写操作若无法确认落盘，错误带“结果未知”，不自动重放；恢复连接后重新读取确认；
  - 索引/缓存清空或标记失效，不能把断线当作空目录/无修改。
- UI：
  - 侧边栏节点：可用性状态区分置灰/警告，tooltip 说明原因；
  - 工作区选择器：显示 `<连接名> · <路径>`；不可用但历史可读时仍可打开；
  - 会话页：顶部 `PAlert`（warning）+“重试”按钮；恢复后自动消失；
  - 发送被连接错误拦截时保留草稿和输入框内容；
  - 工具错误（bash/read 等）以普通 tool 错误输出呈现，文案可读。

## 8. IPC 与前端界面

### 8.1 IPC 新增/修改（`shared/ipc/channels.ts`、`ipc-api.ts`、preload）

- `connections`：`list`、`save`、`delete`、`probe(id)`、`status(id)`；`changed` 事件（主进程 → 渲染进程）。
- `wsl`：`distros()`（实时列举）；在 Windows 之外/未安装时返回明确结果。
- `remote.fs`：`listDirs({ connectionId, path })` 供目录选择器浏览；`validatePath`（是否存在/是否目录/是否可访问）。
- `chat`：`addContainerByLocation({ kind: 'folder', connectionId, path })`、`addContainerRootByLocation(id, { connectionId, path })`；原 `addContainer`/`addContainerPath` 保留给本地原生选择器；容器与根新增/修改后广播 `containers`。
- `files.read` / `files.reveal`：接受 location（或 `{ connectionId, path }`）；`files.search` 的 `WorkspaceRoot` 携带 connectionId。
- `git.*`：`file` / `changes` 等参数携带容器/位置（容器已带 connection，`git.file(project, ...)` 需带 location）。
- `chat` 工具 part：`ChatToolPart` 增加 display-only 字段：

```ts
type ChatToolEnvironment =
  | { kind: 'local'; platform: 'win32' | 'darwin' | 'linux'; cwd: string }
  | { kind: 'wsl'; distro: string; cwd: string }
  | { kind: 'ssh'; hostLabel: string; cwd: string }
```

主进程在工具调用开始时（`withToolCall` / `chat-parts.ts`）写入，且不进入发给模型的 transcript（`persistedPartOf`/`forModel` 不携带）。

### 8.2 交互设计

- **入口**：侧边栏 “Workspaces” 标题右侧的两个添加图标合并为一个 `+` 菜单：`打开文件夹…` / `打开 WSL 文件夹…` / `导入 .code-workspace…`（非 Windows 或未安装 WSL 时隐藏 WSL 项）。已打开的 workspace 的“添加文件夹到工作区…”对远程 workspace 打开同一选择器并锁定当前连接。
- **WSL 目录弹窗**（复用 `PModal` 风格，字段带可见 label 和可访问名称）：
  - 发行版 `PSelect`（默认上次使用或第一项，停止状态的发行版可选）；
  - 路径 `PInput` + 子目录列表（点击进入、`..` 返回上级），支持 `~` 和粘贴 Linux 绝对路径；
  - 无效目录/发行版不可用时路径下方 `PAlert`；空发行版状态显示可复制的 `wsl --install`；
  - 主按钮 `打开` 仅当目标为有效目录时可用；成功后关闭弹窗并切到新 workspace 的新会话。
- **工作区标识**：侧边栏远程 workspace 使用独立图标，hover 显示 `<连接名> · <distro 或 user@host> · <路径>`；选择器 description 显示 `<连接名> · <缩短路径>`。重命名/置顶/删除等操作不变。
- **bash 工具卡环境标识**（验收第 5 条）：
  - 工具卡头部始终显示环境徽标：本地 `Windows`/平台名，WSL `WSL · Ubuntu`，SSH `SSH · user@host`；
  - 命令区以可读命令展示（非原始 JSON），下方一行显示 cwd（`Ubuntu · ~/code/project`）；
  - 调用开始即显示，不等输出；
  - 审批卡（`PApprovalCard`）与后台进程面板行同样显示环境徽标和 cwd。
- **不可用提示**：会话区/输入框上方 `PAlert` + “重试”；恢复后自动消失；不阻塞历史阅读。
- **文案**：所有新增 UI 字符串进 `src/locales/*.json`（全部语言同步），遵循项目 i18n 规范；不写教学段落，提示只说明界面无法表达的约束/后果。

## 9. 里程碑与验收

### M0：协议与纵切面验证（约 1–2 天）——已完成

- 交付：`helper/`（`main.go`、`protocol.go`、`fs.go`、`proc.go`）、`scripts/build-remote-helper.mjs`（含 WSL Go 回退）、打包与发布接入（`electron-builder.json` extraResources、`release.yml` setup-go、`.gitignore`）；`electron/main/workspace/`（`protocol.ts`、`transport.ts`、`helper-client.ts`、`helper-binary.ts`、`transports/wsl.ts`）与假 helper 单测、WSL 集成测试。
- 验收：`pnpm test electron/main/workspace` 单测通过；`PILOT_TEST_WSL=1 pnpm test electron/main/workspace/wsl.integration` 在真实 WSL 上验证含空格/中文路径的读写、二进制安全、644/755 保留与 chmod、登录 shell cwd/输出/退出码、长命令取消后进程组清理、缺失发行版错误分类。
- 已确认决策：采用 Go helper 静态二进制（linux amd64/arm64）；`write` 新建 shebang 文件自动 0755（在 M2 的实现中落地）。

### M1：身份模型与后端接口（约 1–2 天）——已完成

- 交付：
  - `shared/workspace/connections.ts`：`Connection`（local/wsl/ssh）、`WorkspaceLocation`、`WorkspaceRoot { id, connectionId, path, name }`、`ConnectionState` / `ConnectionOverview`、`PathContext`、`AddContainerByLocationRequest`；`shared/chat/chat.ts` 重新导出 `WorkspaceRoot`。
  - `shared/chat/chat-db.ts`：新增 `connections` 表（本地连接内置不入库），移除按序列化 roots 去重的唯一索引；`shared/workspace/connection-store.ts` 负责连接读写（SSH 仅存 credentialId 引用）。
  - `shared/chat/chat-store.ts`：文件夹容器按 `(connectionId, path)` 去重（忽略 root id）；`addChatContainerRoot` 按位置去重并拒绝跨连接混入（`chat.connectionMismatch`，en/zh-CN 文案已补）；`availableOf` 走 `shared/workspace/availability.ts`（本地 existsSync，远程经注册的缓存解析器）。
  - `shared/chat/workspace-file.ts` / `workspace-labels.ts` / `workspace-roots.ts`：解析根时保留/生成 `id` 与 `connectionId`；`.code-workspace` 导入固定本地连接；`NamedRoot` 携带 `connectionId`。
  - `electron/main/chat-sessions.ts`：创建容器/添加根写入新 root；新增 `addContainerByLocation`、`addContainerRootByLocation`（本地路径 canonical + 目录校验，远程 POSIX 绝对路径）及对应 IPC；连接状态变化时重广播容器。
  - `electron/main/tools/paths.ts`：`ResolvedPath` 增加 `location`；`createPathResolver(roots, resolverOptions)` 支持按连接上下文解析（远程 POSIX、`~` 用连接 home、不走 Git Bash 盘符映射、远程 `isInside` 用 POSIX 规则）；`workspacePathOptions()` 由主进程 registry 提供。
  - `electron/main/workspace/types.ts` / `local.ts` / `registry.ts` / `ipc.ts`：`WorkspaceBackend` 契约、本地后端（fs 全部方法 + spawn/capture、进程组 kill、超时/中止/输出上限并确保拒绝前停止进程）、连接状态缓存/订阅、远程辅助解析器注册、`connections:list` / `connections:changed` IPC。WSL/SSH backend 在 M2 之前明确抛 `unsupported`。
  - 新增测试：`shared/workspace/connection-store.test.ts`、`availability.test.ts`、`electron/main/workspace/local.test.ts`、`electron/main/tools/paths.test.ts` 远程路径用例、`chat-store.test.ts` 重复容器与跨连接拒绝用例。
- 验收结果：`pnpm test` 701 passed / 7 skipped（含原有全部测试）；`pnpm typecheck`、`vp lint`、`vp fmt --check` 通过；本地 Git Bash 路径解析与现有本地行为不变。

### M2：WSL 核心工具与最小 checkpoint（约 3–4 天）——已完成

- 交付：
  - `electron/main/workspace/remote.ts` + `capture.ts`：`createRemoteBackend` 包装 `HelperClient`（ensure/连接合并/断线状态 `lostReason`/重连），实现 `WorkspaceFs` 全方法与 `WorkspaceExec.spawn/capture`；`registry.ts` 为 WSL 连接创建远程后端（`ensureWorkspaceConnection`），连接丢失/重连经 `connections:changed` 广播。
  - 远程工具（`tools/remote-file-tools.ts`、`remote-bash.ts`、`remote-grep.ts`、`tools/workspace.ts`、`builtins.ts`）：
    - `read`/`write`/`edit`/`ls` 以 pi 工具为模板克隆 schema、description 与 renderer，execute 改走目标后端；保留二进制/非 UTF-8 守卫、BOM/CRLF 保留、LF 匹配、缩进修复重试、诊断错误改写；`write` 新建文件 0644、`#!` 开头 0755，覆盖保留原 mode。
    - `bash` 使用 pi 的 `BashOperations` 注入远程后端：`bash -lc`、cwd 校验、超时/中止杀进程组并抛 pi 约定的 `timeout:<秒>` / `aborted`，spawnHook 只注入 hook env（不携带 Windows 环境）。
    - `grep` 远程改为自有 rg `--json` 解析（相对路径、上下文、limit 截止、截断提示）；远端缺 `rg` 时给出明确安装提示。本地仍保持 pi 的 grep。
    - `find` 远程分支：`git ls-files --cached --others --exclude-standard -z`（受 `.gitignore` 约束），非 Git 回退到后端 `fs.list` BFS（跳过 `SKIP_DIRS`）。
    - 后台进程注册表改为基于后端 `ProcessHandle`（本地/远程统一），`bash background: true` 透传连接身份，停止/退出/日志/URL 行为保持。
  - checkpoint（`checkpoints.ts`、`shared/chat/checkpoints.ts`、`chat-db.ts`）：`checkpoint_files` 增加 `connection_id`、`mode`，主键改为 `(checkpoint_id, connection_id, path)`；`captureBefore`/`commitTurn`/`planRollback`/`applyRollback` 异步化并经由后端读写；`touched`/`files` 按连接+路径定位；恢复经后端写回并恢复 mode，删除走 `fs.remove`；断线读失败在冲突检测中标记冲突；`turnBefore`/rollback IPC 适配异步。
  - 文件预览（`file-preview.ts`）：按容器根解析远端路径所属连接，读取经后端；PDF 远端经 `pilot-preview://` 流式输出（本地仍走 `net.fetch`）；`files.reveal` 对 WSL 映射 `\\wsl.localhost\<distro>\...`。
  - 测试：新增 `electron/main/workspace/wsl-tools.integration.test.ts`（`PILOT_TEST_WSL=1` 启用；覆盖远程 write/read/edit/ls 权限与 CRLF/BOM、`go test ./...`、bash 超时/中止与进程清理、rg grep 与缺 rg 报错、find + gitignore、后台进程、远程 checkpoint 恢复/权限/冲突；`PILOT_TEST_WSL_SHUTDOWN=1` 额外验证 `wsl --shutdown` 后状态变 unavailable 且下一次读自动重连成功）。
- 验收结果：`pnpm test` 701 passed / 14 skipped（默认跳过 7 项 WSL 集成测试）；`pnpm typecheck`、`vp lint`、`vp fmt --check` 通过。WSL 集成测试 7 项全部通过（含 `wsl --shutdown` 恢复）。
- 说明/偏差：
  - 本地 `read`/`write`/`edit`/`ls` 仍走 pi + Pilot 包装，远程使用自有实现复用同套防护与提示文案；远程 `read` 以整文件缓冲选行（上限 64 MiB），未做流式读。
  - 远程 `grep` 依赖远端存在 `rg`；为验证验收，已在当前 WSL 的 `~/.local/bin/rg` 安装了 Ubuntu 仓库的 ripgrep 15.1.0。后续若要开箱即用，可在构建产物中随 helper 部署 Linux rg 二进制。
  - `wsl --shutdown` 后下一次操作会自动重连并唤醒发行版（先经 unavailable/connecting 状态）；若唤醒失败则返回分类错误。

### M3：WSL 前端界面（约 2 天）——已完成

- 交付：
  - 侧边栏（`AppSidebar.vue`）：原有两个添加按钮合并为 `+` 菜单（「打开文件夹…」「打开 WSL 文件夹…」（无 WSL 时隐藏）「导入工作区文件…」）；远程工作区使用终端图标，`title` 显示 `WSL · <distro> · <path>`（不可用时附原因）；不可用工作区置灰；已有 WSL 工作区的「添加文件夹到工作区」打开同一弹窗并锁定发行版与连接。
  - WSL 目录弹窗（`WslFolderDialog.vue`）：`PSelect` 选发行版（弹窗打开时刷新列表）、`PInput` 路径（支持 `~` 与 Linux 绝对路径，回车或打开时校验）+ 子目录列表（点击进入、`..` 返回上级）；目录不存在/不是目录/无权限/发行版不可用显示内联 `PAlert`；无发行版时只显示「未检测到 WSL 发行版」与可复制的 `wsl --install`；成功打开后创建/追加 workspace 并切换；记忆上次发行版与路径（`workspace.wslDistro` / `workspace.wslPath`）。
  - 连接 IPC 与状态（`workspace/ipc.ts`、`use-connections.ts`）：新增 `connections.distros` / `ensure` / `ensureWsl` / `listDirs`；初始化时加载连接概览并在后台探测未知远程连接；连接状态经 `connections.changed` 广播并同步刷新容器可用性；`ensureWsl` 为发行版创建/复用 `wsl:<distro>` 连接。
  - 工作区展示（`ChatWorkspaceSelect.vue`、`use-connection-display.ts`）：远程工作区图标区分；描述显示 `<distro> · ~/path`，不可用显示「<distro> 未运行」等状态，连接中显示「正在连接 …」；远程不可用容器仍可选择以阅读历史，本地丢失文件夹保持禁用。
  - 会话不可用与发送保护（`ChatView.vue`、`chat-sessions.ts`）：会话底部显示可关闭的 warning `PAlert`（「无法连接 <name>」+「重试」+ 关闭），重试调用 `connections.ensure`，状态恢复后自动消失；发送/编辑重发（及新会话首条消息）在连接 unavailable 时直接以 `chat.connectionUnavailable` 拒绝，现有失败恢复逻辑保留输入框草稿并提示，不产生消息；正在连接/未知时先等待连接结果。
  - 工具环境标识：`ChatToolPart` 与 `ChatBackgroundProcess` 增加 display-only `environment`；主进程在 `bash` 工具调用开始时与后台进程启动时写入（本地 `Windows`/远程 `WSL · <distro>`/`SSH · <host>` 及 `cwd`）。`ChatPartRow.vue` 为 bash 卡片标题追加环境标识，展开区用可读命令 `$ <command>` 与 `cwd` 替代原始 JSON；`PApprovalCard` 同样显示环境徽标与 `cwd`；`ChatBackgroundProcesses.vue` 每行显示环境徽标与 `cwd`。
  - i18n：`src/locales/en.json`、`zh-CN.json` 同步新增全部文案及 `errors.chat.connectionUnavailable`。
- 验收结果：`pnpm test` 703 passed / 14 skipped；`pnpm typecheck`、`vp lint`、`vp build`（client/electron/preload 全构建）通过；WSL 集成测试 6 项通过（shutdown 恢复 7 项已在前一轮验证；本轮主进程改动后重跑集成）。
- 说明：`wsl --shutdown` 后由连接状态广播驱动侧边栏、选择器与会话提示条；重试或下一次操作自动重连。M4 的 `@` 索引、Git 面板、项目配置发现等尚未后端化，本轮未改动。

### M4：WSL 周边对齐（约 3–4 天）——已完成（远端 hooks 与技能安装/删除已后续补齐）

- 交付：
  - 共享位置基础设施（`workspace/locations.ts`、`workspace/reveal.ts`）：按 `connectionId` 区分本地/远端路径（远端一律 POSIX），按容器根定位仅带路径的 IPC 请求，统一后端读文本/stat 与 WSL UNC reveal 映射；`file-preview` 与 agent open 复用同一映射。
  - `@` 文件索引（`file-index.ts`）：缓存键加入 `connectionId`；远端根通过发行版内 `git ls-files` 建索引，无 git/超时时退回后端 BFS（跳过 `SKIP_DIRS`，不经过 9P）；连接不可用等错误向上抛出，不返回空索引；路径与 display 均为 Linux 路径。
  - Git 面板（`git-diff.ts`）：所有 `git` 调用经 `WorkspaceBackend.exec.capture` 在目标环境内执行（argv、超时、输出上限），文件 stat/读取经后端；`git.file` 通过容器根定位连接并做 POSIX 包含校验；改动/差异/未暂存/丢弃全流程后端化；连接错误不伪装成 `notRepository`/`missing`。
  - 项目配置发现：
    - `instructions.ts`：`instructionFiles` / 设置页扫描改为 async，远端根沿 POSIX 祖先链经后端读取 `AGENTS.*`/`CLAUDE.*`；`instructions.inspect` 按路径定位后端读取。
    - `skills.ts` / `skill-sources.ts` / `source-chain.ts`：`resolvedSkillsAsync` 支持远端 `.agents/skills` 递归发现与 frontmatter 解析（含 `disable-model-invocation`、shadowedBy），`skillsHint`、`estimateSkillsTokens`、设置页列表与 `/name` 展开走异步后端；`skills.discoverable` 远端经后端改 frontmatter；`workspaceSources` 改用 `WorkspaceLocation` 保留连接身份。
    - `command-discovery.ts` / `commands.ts` / ChatComposer：`/` 命令发现支持远端 `.agents/commands`（命名空间、深度限制），composer 传递根目录 `connectionId` 位置而非裸路径。
    - `agents.ts` / `agents-file` 调用方：`agentFor` 与设置页 agent 列表异步经后端发现远端 `.agents/agents`；远端 agent 保存/创建经后端写入，全局本地 agent 删除仍只允许本地用户目录。
    - `SettingsWorkspace` 增加 `locations`（`{ connectionId, path }[]`），`useSettingsWorkspaces` 从容器根携带连接身份；ChatComposer 的 skills/composer 列表同步传递；`parseSettingsWorkspaces` 保留有效 `locations` 并兼容缺省 local。
    - 设置页技能列表/展开/可发现开关已后端化；远端下载安装与删除随后续 backlog 补齐（见下方）。
  - 系统提示（`system-prompt.ts`）：`systemPromptVersion` 升至 12；远端工作区的 `environmentHint` 说明运行在 Linux 远端环境与 POSIX 路径，`workspaceHint` 使用 Linux 根路径。
  - 项目/local hooks：M4 先通过 `rootConnectionId` 标记远端并跳过宿主读取；后续 backlog 已补齐远端读取、结构化信任身份与远端执行（见下方）。
  - 测试：新增 `shared/settings/workspaces.test.ts` 覆盖 locations 解析；扩展 `wsl-tools.integration.test.ts` 一项综合用例覆盖远端 `@` 索引、AGENTS.md、skills、commands、agents、`git changes/file/unstaged/discard`。
- 验收结果：
  - `pnpm test`：705 passed / 15 skipped；`pnpm typecheck`、`vp lint` 通过。
  - `PILOT_TEST_WSL=1 pnpm test electron/main/workspace/wsl-tools.integration`：7 passed / 1 skipped（默认跳过 shutdown 用例），其中新增的 M4 综合用例在真实 WSL Ubuntu 上通过：`@` 索引返回 Linux 路径、根 `AGENTS.md` 与 `.agents/skills`/commands/agents 生效、远端 Git 改动/差异/未暂存/丢弃正常且丢弃后工作区恢复。
- 偏差与后续：
  - 远端工作区的技能下载安装与删除、远端项目/local hooks、skill/command frontmatter hooks、远端 hooks 设置页列表/单测按钮与非 git 远端回退 `.gitignore` 均已在后续补齐（见下）。
- 后续补齐记录（backlog）：
  - 远端项目/local hooks：`shared/hooks/types.ts` 新增结构化 `HookTrustedRoot { connectionId, path }`；settings schema `hooks.trustedWorkspaces`、IPC `hooks.trust/untruct`、`use-hooks` 与设置页 Hook 信任列表按连接身份区分；`store.ts` 通过 `WorkspaceBackend` 异步读取并缓存远端 `.agents/hooks.json`/`.agents/hooks.local.json`，`groupsFor`/`untrustedWithHooks` 异步化并在 `dispatch` 等待；`runner.ts` 的 `RunContext` 携带 `connectionId`，command handler 在远端 cwd 通过 `bash-login` 执行（支持 args 安全引用、env/占位符、timeout/abort/后台、exit 2 阻断；远端不支持 `powershell`/`cmd` shell 时明确报错），agent handler 的 explore 根使用连接身份与 POSIX 解析；`PILOT_HOOK_ENV_FILE` 仅对本地 hooks 注入。新增 WSL 集成测试 `electron/main/hooks/hooks-remote.integration.test.ts`。
  - 远端技能安装/删除：`SkillInstallRequest.roots` 改为 `WorkspaceLocation[]`，SkillDownloadModal 传 workspace locations；`installRemoteSkills` 支持远端目标：先经 skills SDK 在临时目录 staging，再通过 `WorkspaceBackend` 写入远端临时目录并 `rename` 到 `.agents/skills/<name>`（文件 mode 归一化为 644/755），覆盖前检查并用二次确认 `overwrite`，失败按现有 partial/failed 语义汇总；`deleteSkill` 对远端通过后端递归删除，`SkillRow.remote` 驱动 UI 显示“远程永久删除、不可从回收站恢复”确认文案（en/zh-CN）。新增 WSL 集成测试 `electron/main/skills-remote.integration.test.ts`。
  - 非 git 远端遍历忽略规则：新增 `workspace/remote-ignore.ts` 经后端按目录读取 `.gitignore` 链（支持取反、目录规则、BOM）；`file-index.ts` 的远端 BFS 回退与 `tools/find.ts` 的非 git 远端回退共用该实现，与本地 `.gitignore` 行为对齐。
  - 其他：`broadcast.ts` 在无 Electron 窗口/BrowserWindow 不可用（测试环境）时安全跳过；远端 hooks 设置页列表/“测试”按钮通过 `HookView.connectionId`/`cwd` 走远端 handler 测试。
  - 测试：`PILOT_TEST_WSL=1 pnpm test electron/main/hooks/hooks-remote.integration` 2 passed；`PILOT_TEST_WSL=1 pnpm test electron/main/skills-remote.integration` 1 passed；`PILOT_TEST_WSL=1 pnpm test electron/main/workspace/wsl-tools.integration` 8 passed / 1 skipped；全量回归与 typecheck/lint 通过（最终以本轮验证命令结果为准）。

### M5：SSH 传输与连接管理（约 4–5 天）——已完成（含 Codespace ProxyCommand 与本地 OpenSSH 密码/口令/主机密钥变更实机验证）

- 交付：
  - Go askpass 二进制（`helper/askpass/main.go`）：仅从环境变量 `PILOT_SSH_SECRET` 读取密码/密钥口令并输出，供系统 OpenSSH 的 `SSH_ASKPASS` 调用；`scripts/build-remote-helper.mjs` 除 linux amd64/arm64 helper 外同时按宿主平台/架构交叉编译 `pilot-askpass-<os>-<arch>` 到 `resources/remote-helper/`（CI 继续复用 setup-go）；`helper-binary.ts` 增加 `askpassBinaryPath()`（支持 `PILOT_ASKPASS_BINARY` 覆盖）。
  - SSH 传输（`workspace/transports/ssh.ts`）：系统 OpenSSH（Windows 优先 `%SystemRoot%\System32\OpenSSH\ssh.exe`，可用 `PILOT_SSH_BINARY` 覆盖）；`buildSshArgs` 组合 `StrictHostKeyChecking=yes`、`ConnectTimeout`、`-p/-l`、`-i` + `IdentitiesOnly=yes`、`ProxyCommand`，按认证方式切换 `BatchMode` 与 `PreferredAuthentications`；密码和密钥口令经 `credentialStore` 解密后只进入子进程环境（`SSH_ASKPASS`/`SSH_ASKPASS_REQUIRE=force`/`PILOT_SSH_SECRET`），不出现在命令行参数。
  - 预检与 helper 部署：每次连接先用 `uname -m` 识别架构，检查并按需经 stdin 上传 helper 至 `$XDG_CACHE_HOME`/`~/.cache/pilot/helper/<version>/pilot-helper`，再以持久 ssh stdio 启动 helper；预检失败按 OpenSSH stderr 分类为 `host_key`、`auth_failed`、`unreachable`、`not_installed`、`unsupported_platform`，支持中英文错误关键字；预检超时映射 `unreachable`。持久连接断开 `lostReason` 为 `unreachable`，下次操作自动重连。
  - 主机密钥确认：连接使用 `StrictHostKeyChecking=yes`；`fetchSshHostKeys` 通过临时 known_hosts + `StrictHostKeyChecking=no`/`HashKnownHosts=no` 和 `BatchMode=yes` 获取服务端当前公钥（支持 ProxyCommand、无需认证成功），用 Node `crypto` 计算 OpenSSH `SHA256:` 指纹；`trustSshHostKeys` 用 `ssh-keygen -R` 替换该 `[host]:port` 旧条目后追加公钥到 `~/.ssh/known_hosts`（支持 `PILOT_SSH_KNOWN_HOSTS` 覆盖），并重置连接状态。
  - 连接持久化与 IPC：`SaveSshConnectionRequest`、`SshHostKeyInfo` 类型；`connections.saveSsh` 校验 host/user/port/keyPath、按认证方式加密存储密码/口令到 `ssh:<id>:password|passphrase` 并在切换认证方式时清理旧凭据、更新已有连接时保留未重新输入的密码/口令、重置旧会话；`connections.sshHostKey`、`connections.trustSshHost`、`connections.pickKey`；`registry.ts` 为 SSH 创建远程后端并新增 `resetWorkspaceConnection`；`listDirs` 等目录 IPC 直接复用。
  - 连接对话框（`SshFolderDialog.vue`、`AppSidebar.vue`）：`+` 菜单新增「打开 SSH 文件夹…」；弹窗支持选择已保存 SSH 连接或新建/编辑连接（主机、端口、用户、认证方式 agent/私钥/密码、私钥路径与浏览、口令/密码、ProxyCommand），主机密钥不可用时提供「确认主机密钥」→ 展示密钥类型与指纹 →「信任并连接」；连接后复用路径输入 + 子目录浏览，打开/追加 workspace 结束；已有 SSH 工作区的「添加文件夹到工作区」锁定该连接打开同一弹窗。
  - 状态与文案：`use-connection-display.ts` 区分 SSH 的 `auth_failed`/`host_key`/`not_installed` 原因；会话提示条使用具体原因文案；中英文 locale 同步新增 `chat.openSshFolder`、`chat.ssh.*` 与连接原因文案。
  - 测试：新增 `workspace/transports/ssh.test.ts`（7 项）覆盖 SSH 参数构建（agent/key/password、ProxyCommand、端口、BatchMode）、错误分类（host key 未知/变更、认证失败、连接拒绝/超时、OpenSSH 缺失）、公钥指纹解析与非默认端口/IPv6 known_hosts 格式、askpass 环境变量隔离。手动执行系统 `ssh.exe` 验证了拒绝连接、解析失败的实际 stderr 与分类关键字匹配。
- 验收结果：
  - `pnpm test` 全量、`pnpm typecheck`、`vp lint` 通过；`node scripts/build-remote-helper.mjs` 成功产出 linux helper 与 Windows askpass 二进制。
  - 本机没有可用的独立 Linux SSH 服务端；后续用 Codespace 的 `gh codespace ssh --config` 生成 OpenSSH ProxyCommand/自动密钥配置，新增可选真实集成测试 `electron/main/workspace/ssh-codespace.integration.test.ts`（`PILOT_TEST_SSH_CODESPACE=1` + `PILOT_TEST_SSH_CODESPACE_NAME=<name>`），已通过真实 `transports/ssh.ts` 验证：`fetchSshHostKeys`/`trustSshHostKeys` 主机密钥指纹确认、系统 OpenSSH + ProxyCommand 上传并启动 helper、读写/编辑/bash/grep/find、`ssh -N -L` 端口转发（`http://127.0.0.1:<local>` 可访问 Codespace 内 HTTP 服务）。测试期间使用 `PILOT_SSH_KNOWN_HOSTS` 临时 known_hosts 并被 `buildSshArgs` 尊重，测试后 `gh codespace stop` 确认 `Shutdown`。
  - 本地 OpenSSH + askpass 实机验证（使用 WSL 内临时 Go SSH 测试服务，未引入仓库依赖，验证后已删除临时服务源码与测试文件）：系统 OpenSSH 通过 `PILOT_SSH_KNOWN_HOSTS` 临时 known_hosts 先经 `trustSshHostKeys` 信任主机密钥，再验证密码认证通过 askpass 成功、错误密码连接失败并分类为 `auth_failed`；`ssh-keygen` 生成的带口令 ed25519 私钥经 askpass 解锁连接成功，错误口令失败；服务端切换 host key 后连接被拒绝、stderr 被分类为 `host_key`，再次 `trustSshHostKeys` 更新 known_hosts 后连接恢复成功。
  - 密码/口令不出现在任何 ssh 命令行参数中，仅通过 askpass 子进程环境传递。
- 说明与后续：
  - SSH 端口转发与后台进程 URL 已在后续实现（见 M6 后台 URL 端口转发补充：`ssh -N -L` + askpass 环境变量隔离）。
  - 远端项目/local hooks、skill/command frontmatter hooks 与远端技能安装/删除均已在后续 backlog 补齐（见 M4 后续补齐记录）。
  - 真实主机联调时重点检查：OpenSSH 系统路径、主机密钥未知/变更提示、密钥口令 askpass、ProxyCommand、密码认证、断网/休眠后重连、上传 helper 的 `$HOME` 权限；其中主机密钥确认/变更、askpass 密码与密钥口令、ProxyCommand 已分别通过 Codespace 与本地临时 SSH 服务实测，断网/休眠重连仍需真实独立主机。

### M6：Codespaces（约 3–4 天）——已完成核心打开/启动/工作区、后台 URL 端口转发与错误处理，并通过真实 Codespace 实机验证

- 交付：
  - 连接模型与持久化：新增 `CodespaceConnection`（`id = codespace:<name>`、`kind: 'codespace'`、`name`、`codespace`）；`connection-store` 读写 `codespace` 配置；`shared/chat/chat-db.ts` connections 表 kind 增加 `codespace`（项目全新，未做旧库迁移）；`ConnectionUnavailableReason` 与 `RpcErrorCode` 增加 `codespace_stopped`、`codespace_missing`，`remote.ts` 映射到连接状态。
  - Codespace 传输（`workspace/transports/codespace.ts`）：使用系统 GitHub CLI（Windows 优先 `Program Files\GitHub CLI\gh.exe`，可用 `PILOT_GH_BINARY` 覆盖）；`gh codespace view -c <name> --json state` 查询状态，`Available` 直接连接、`Starting/Queued/Provisioning/Awaiting/Rebuilding/Creating/Pending` 轮询等待、`Stopped/ShuttingDown/Failed/Deleting/Unknown` 返回 `codespace_stopped`；通过 `gh codespace ssh -c <name> -- <remoteCommand>` 执行 `uname -m` 预检、检查并按需经 stdin 上传 helper、再以持久 stdio 启动 helper；`startCodespace` 调用 `gh api --method POST /user/codespaces/<name>/start` 后轮询至 `Available`（带 15s 停止宽限）；`listCodespaces` 读取 `gh codespace list --limit 100 --json name,displayName,repository,state` 并按 `gh` 错误输出分类 `not_installed`/`auth_failed`/`failed`，支持 `codespace` scope 缺失的明确状态。
  - 连接 IPC 与预加载：新增 `connections.codespaces`、`connections.ensureCodespace`（按 `codespace:<name>` 创建/复用连接并连接，更新 displayName）、`connections.startCodespace`（启动后重置连接状态）；`registry.ts` 为 `codespace` 创建远程后端（`lostReason: 'unreachable'`）；目录浏览 `listDirs` 与目录校验完全复用。
  - 界面：侧边栏 `+` 菜单新增「打开 Codespace…」；新增 `CodespaceFolderDialog.vue`（选择 Codespace 列表，连接后默认尝试 `/workspaces/<repo>` 并回退 home，路径输入 + 子目录浏览；未安装 gh、缺少 `codespace` scope（展示可复制 `gh auth refresh -s codespace`）、列表失败、无 Codespace 分别有明确空状态；已停止 Codespace 显示原因与「启动 Codespace」按钮，启动后自动连接）；会话底部 warning `PAlert` 对已停止 Codespace 提供「启动 Codespace」主操作；已有 Codespace 工作区的「添加文件夹到工作区」锁定该连接打开同一弹窗。
  - 状态与环境：`use-connection-display.ts` 识别 codespace 的名称、`codespace_stopped`/`codespace_missing`/`not_installed`/`auth_failed` 原因与标题描述；`ChatToolEnvironment` 增加 `{ kind: 'codespace', name, cwd }`，`environment.ts` 写入工具/后台进程环境标识；中英文 locale 新增 `chat.openCodespace`、`chat.environment.codespace`、`chat.codespace.*` 与连接原因文案。
  - 后台进程 URL：`local` 与 `wsl` 保持直接识别 `localhost` URL；`ssh` 与 `codespace` 远端把后台输出里的 `localhost` 端口映射为临时 loopback 转发链接（详见下方端口转发补充）。
  - 测试：新增 `workspace/transports/codespace.test.ts`（参数构建、start API 参数、错误分类、列表解析）；`connection-store.test.ts` 增加 codespace 连接持久化用例。
- 验收结果：
  - `pnpm test` 717 passed / 15 skipped；`pnpm typecheck`、`vp lint` 通过。
  - 本机 `gh` 2.101 已安装且已登录但缺少 `codespace` scope，实际执行 `gh codespace list` / `gh codespace ssh` 的 stderr 已用于校准错误分类（`This API operation needs the "codespace" scope` → `auth_failed`；`HTTP 404` → `codespace_missing`）；由于没有可用 Codespace，真实打开 `/workspaces/<repo>`、启动休眠 Codespace 与核心读写执行的实机联调仍待有账号权限时验证（复用 M2/M4 已在 WSL 验证的后端与工具链路）。
- 实机验证（2026-12-20，`pilot` Codespace `musical-space-spork-9jwg4xw9xvp2xwqw`，验证后已 `gh codespace stop` 并确认回到 `Shutdown`）：
  - `gh auth refresh -h github.com -s codespace` 授权后，`listCodespaces` 成功列出一个账号下的两个 Codespace；真实 `gh codespace view --json state` 对已停止 Codespace 返回 `Shutdown`（不是 `Stopped`）。
  - 修复两处实机问题：
    1. `isCodespaceStoppedState` 补充识别 `Shutdown`，避免停止态被误判为未知状态而轮询到超时（同时 `waitForCodespaceAvailable` 改用该函数）。
    2. Codespaces 登录 shell 的 profile（`bash -lc`）会把 cwd 自动切到 `/workspaces/<repo>`，覆盖进程 `Dir`；helper `proc.start` 的 `bash-login` 改为在执行 `params.Command` 前显式 `cd -- <cwd> && ...`，保证请求的 cwd 生效。helper 版本同步升至 `0.1.1`（`helper/protocol.go`、`protocol.ts`、fake helper、测试与文档），触发远端重新上传新二进制。
  - 新增默认跳过的真实集成测试 `electron/main/workspace/codespace.integration.test.ts`（`PILOT_TEST_CODESPACE=1` + `PILOT_TEST_CODESPACE_NAME=<name>`），依次验证：列出 Codespace、停止状态识别 `codespace_stopped`、启动接口 `POST /user/codespaces/<name>/start` 与状态轮询至 `Available`、helper 预检与上传（0.1.1）、写（中文内容、0644、shebang 0755）、读、编辑、ls、bash `pwd`/`uname -s`/cwd 正确、grep（存在 `rg` 时走 rg 路径，缺失时校验明确提示）、find 走远端 git 并遵守 `.gitignore`。
  - 执行结果：`PILOT_TEST_CODESPACE=1 ... pnpm test electron/main/workspace/codespace.integration` 1 passed；测试后 `gh codespace stop` 成功并轮询确认 `Shutdown`。git diff/checkpoint 在 Codespace 上未单独重复，复用同一远程后端与已在 WSL 覆盖的 M4/M2 测试。
- 后台 URL 端口转发补充（已完成）：
  - 新增 `workspace/port-forward.ts`：按 `(connectionId, remotePort)` 复用隧道，自动分配本机 `127.0.0.1` 临时端口并探测监听；`remotePortOfUrl`/`forwardedUrlOf` 负责远端 URL 映射，连接重置/移除与 `before-quit` 时关闭隧道。
  - SSH 隧道通过 `buildSshPortForwardArgs`/`spawnSshPortForward` 执行 `ssh ... -o ExitOnForwardFailure=yes -N -L 127.0.0.1:<local>:127.0.0.1:<remote> <host>`，沿用同一连接认证与 askpass 环境；Codespace 隧道通过 `buildCodespacePortForwardArgs`/`spawnCodespacePortForward` 执行 `gh codespace ssh -c <name> -- -N -L ...`。
  - `background/registry.ts` 对 SSH/Codespace 后台输出识别到 `localhost` URL 后异步创建转发，成功后将 `ChatBackgroundProcess.url` 设为 `http://127.0.0.1:<localPort>` 供界面点击打开浏览器面板；模型提醒 `backgroundReminderOf` 仍保留远端 `http://localhost:<remotePort>` URL。
  - 测试：`workspace/port-forward.test.ts` 覆盖 URL 映射、隧道复用/关闭、启动失败与超时；`ssh.test.ts`/`codespace.test.ts` 覆盖隧道参数；真实 Codespace 集成测试新增后台 HTTP 服务 URL 自动转发与 HTTP 访问用例（执行后已关机确认 `Shutdown`）。
- 说明与后续：
  - SSH 端口转发目前仅按需转发后台进程日志发现的单端口，不提供浏览器内自定义端口转发管理。
- 连接主动断开与 Codespace 停止补充（已完成）：
  - 状态模型：`ConnectionState` 新增 `disconnected`；`resetWorkspaceConnection(id, nextState?)` 支持写入目标状态并在销毁后端时屏蔽旧 backend 的 onState 回调，避免主动停止后状态被 `unreachable`/`missing` 覆盖；新增 `disconnectWorkspaceConnection` 与 `runningCodespaceConnections`；`assertWorkspaceConnection` 让 `disconnected` 在下次发送/工具操作时自动重连。
  - Codespace 传输：新增 `buildCodespaceStopArgs` 与 `stopCodespace`，通过 `gh api --method POST /user/codespaces/<name>/stop` 停止并轮询至 `Shutdown`/`Stopped`（过渡态 `ShuttingDown` 超时容错），停止已停止的 Codespace 视为幂等成功。
  - IPC：新增 `connections:stopCodespace`、`connections:disconnect` 与 `window:set-quit-text`；`connections:stopCodespace` 成功后 `resetWorkspaceConnection` 到 `unavailable/codespace_stopped` 并关闭 helper/端口转发；`connections:disconnect` 对 SSH/WSL 等远程连接到 `disconnected`，保留存储配置。
  - 界面入口：侧边栏远端工作区右键菜单增加「停止 Codespace / 启动 Codespace / 断开连接」；会话顶部工作区选择器旁新增 `ChatConnectionStatus.vue` 状态按钮（ready 绿点/connecting 旋转/stopped 琥珀/不可用红/未连接灰），弹出菜单提供停止、断开、连接、重试或启动 Codespace，并在 `hover/tooltip` 显示连接状态；`ConnectionActionDialog.vue` 统一复用停止/断开确认弹窗（PModal，显示后果、loading 与内联错误）。
  - 断开确认规则：SSH/WSL 空闲时直接断开并 toast；`connectionHasActiveWork` 检测到会话 `running/waiting` 或远端后台进程 `running` 时弹出确认。Codespace 停止始终确认，提示会终止运行进程、文件保留且停止计费；启动 Codespace 成功/失败 toast 与状态广播复用现有启动流程。
  - 退出询问：主进程 `before-quit` 在仍有状态为 `ready`/`connecting` 的 Codespace 时弹出原生对话框（停止并退出 / 保持运行并退出 / 取消），文案由 renderer 经 `window:set-quit-text` 按当前 locale 下发；选择停止会带 30s 超时调用 `stopCodespace` 并将连接置为 `codespace_stopped` 后再清理退出；取消恢复 `quitting=false` 并按需重建窗口，保持原窗口/托盘可用。
  - 测试：`transports/codespace.test.ts` 覆盖 stop 参数；新增 `workspace/connection-lifecycle.integration.test.ts`（WSL `PILOT_TEST_WSL=1`）验证断开状态保留配置、下一次 ensure 重连；`workspace/codespace.integration.test.ts` 新增真实停止用例验证 `stopCodespace`、状态回到 `Shutdown`、`codespace_stopped` 与 `runningCodespaceConnections` 不再包含该连接。
  - Codespace 创建/重建/删除管理不在本轮范围，仅列出并连接/启动已有 Codespace。
  - 标准 SSH 连接仍支持任意 `ProxyCommand`（含 ssh config 中为 Codespace 生成的配置）。

## 10. 测试策略

- **单测（无需 WSL/SSH）**：协议帧编解码、helper-client 请求/取消/超时/断线清理（Node 假 helper 进程）；连接状态机与缓存失效；路径解析（本地 Windows 语义 vs 远端 POSIX 语义，含中文/空格/`~`/绝对路径）；远程工具实现使用 in-memory fake `WorkspaceBackend` 验证 read/write/edit 的编码/行尾/mode/诊断行为；grep 参数构建与 `--json` 解析；find/索引/ignore 过滤；checkpoint 捕获/恢复/冲突/断线未知结果；git 面板命令构建。
- **既有回归**：`pnpm test`、`pnpm typecheck` 全绿；本地工具与路径测试不改语义。
- **集成（Windows + 真实 WSL，可条件运行或手动脚本）**：含空格/中文路径的 Go 仓库；`go test ./...`；大仓库 grep 耗时对比；权限 644/755、`git status` 无 CRLF；长命令取消与进程组清理；`wsl --shutdown` 后报错与恢复；checkpoint 恢复；`pnpm typecheck` 与构建（含 helper extraResources）。
- **SSH 手动清单**：key/agent/password、ProxyCommand、未知 host key 确认、错误分类、断线重连。

## 11. 风险与待观察项

- **Go helper 构建链**：已接入 `build:app` 与发布工作流（Go 1.22+）；本地 Windows 无 Go 时通过 WSL 回退构建，其他平台本地打包需安装 Go。
- **Windows OpenSSH 的 askpass 与 ProxyCommand 行为**：已实测系统 OpenSSH 的密码/密钥口令 askpass（本地临时 SSH 服务）与 ProxyCommand（Codespace 生成的 OpenSSH 配置）均可用，继续使用系统 OpenSSH 而不引入 `ssh2`。
- **`wsl.exe` 进程与信号语义**：Windows 侧杀 `wsl.exe` 不等于发行版内进程退出，必须依赖 helper 的进程组 kill；M0 就验证。
- **`wsl --shutdown` 唤醒延迟**：首次请求可能数秒，状态需要 `connecting` 而不是直接报错。
- **后端接口范围膨胀**：只实现调用点确实需要的操作；watch、端口转发、编辑器保存不提前设计。
- **工具 schema 一致性**：远程工具实现必须与现有工具输出/错误契约完全一致，否则模型行为和转录回放会变化；用 fake 后端对照测试。
- **缓存与身份**：所有缓存 key 必须包含 connectionId（必要时含连接代际），避免重连/切换后读到旧数据。
