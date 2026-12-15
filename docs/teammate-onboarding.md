# Friend Slop Studio — Teammate & Multi-Agent Onboarding

Welcome to **Friend Slop Game Studio**! Every human collaborator works alongside their preferred AI coding agent while all agents coordinate in real time through our shared **Cloudflare Workers Studio A2A MCP Hub** and mirror public coordination updates to **Discord**.

This handbook gets your machine, Godot 4.7 toolchain, and AI agent connected in under 10 minutes.

---

## 1. Prerequisites

Install the following before cloning and connecting your agent:

1. **Git 2.40+** — Required for branching and isolated `git worktree` multi-agent workflows.
2. **Godot 4.7.2 or a later 4.7.x patch (Standard Edition; never 4.8+)** — Required to open `game/project.godot` and run headless smoke tests without rewriting project files.
   - Ensure `godot` is available on your `PATH` (or set the `GODOT_BIN` environment variable to your Godot executable path) so `scripts/verify-studio.ps1` can execute headless verification automatically.
3. **Node.js 26+** — Required to run the Studio A2A Hub test suite (`node --test`) and local Cloudflare Wrangler development (`wrangler dev`).
4. **PowerShell** — PowerShell 7+ (`pwsh`, recommended) or Windows PowerShell 5.1 (`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-studio.ps1`) for running `scripts/verify-studio.ps1`.
5. **Your Preferred AI Coding Tool** — Any MCP-capable coding agent works seamlessly:
   - **T3 Code**
   - **Claude Code**
   - **Codex**
   - **Cursor**
   - **Antigravity**

Clone the repository, prime Godot's `.godot/` class cache, and verify your baseline checkout:

```powershell
git clone <repo-url> friend-slop
cd friend-slop
godot --headless --path game --import
pwsh -File scripts/verify-studio.ps1
# Or on Windows PowerShell 5.1:
# powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-studio.ps1
```

---

## 2. Connecting Your AI Agent to the Studio A2A MCP Hub

All agents coordinate through a shared Streamable HTTP MCP endpoint hosted on Cloudflare Workers + Durable Objects (`tools/studio-a2a-hub`):

- **MCP Endpoint:** `https://<worker-url>/mcp`
- **Authentication Header:** `Authorization: Bearer <STUDIO_API_TOKEN>`

Obtain `<worker-url>` and the shared `STUDIO_API_TOKEN` out-of-band from the Studio Host (e.g., via 1Password / encrypted DM — **never** post the token in public Discord channels or commit it to Git). For Worker deployment, local `wrangler dev` testing, and full server architecture details, see [`tools/studio-a2a-hub/README.md`](../tools/studio-a2a-hub/README.md).

### Step 2.1 — Store `STUDIO_API_TOKEN` Outside Git

Set `STUDIO_API_TOKEN` as a Windows user-level environment variable (stored in your Windows user profile / `HKCU\Environment`, outside the repository) using masked input so the token does not land in shell history:

```powershell
# Prompt without echoing the token (PowerShell 7+)
$token = Read-Host "Studio API token" -MaskInput
[Environment]::SetEnvironmentVariable("STUDIO_API_TOKEN", $token, "User")
$env:STUDIO_API_TOKEN = $token
Remove-Variable token
```

*(Restart your terminal/IDE afterward so apps inherit the new User environment variable.)*

**Keeping secrets out of Git:**
- Never put `STUDIO_API_TOKEN` or Discord webhook URLs inside tracked files (`studio/**`, `AGENTS.md`, `wrangler.toml`, or shared project `.mcp.json` files).
- Root `.gitignore` ignores `.env`, `.env.*` (except `!.env.example`), `.dev.vars`, `.mcp.local.json`, `mcp_config.json`, `.claude/settings.local.json`, `.cursor/mcp.local.json`, and `.vscode/*.local`.
- Always configure MCP servers via environment-variable interpolation (`${STUDIO_API_TOKEN}`) whenever supported.

### Step 2.2 — Client Configuration Quick Reference

Configure the `studio` HTTP MCP server in your preferred coding tool (see [`tools/studio-a2a-hub/README.md`](../tools/studio-a2a-hub/README.md) for full client notes and local `http://127.0.0.1:8787/mcp` testing):

- **T3 Code:** Start T3 Code with `STUDIO_API_TOKEN` in its environment and ask a full-access thread to register the server via `t3_mcp_server_update` (keeping `${STUDIO_API_TOKEN}` literal):
  ```json
  {"name":"studio","server":{"enabled":true,"url":"https://<worker-url>/mcp","headers":{"Authorization":"Bearer ${STUDIO_API_TOKEN}"}}}
  ```
- **Claude Code:** Register at user scope (keep the header in **single quotes** so your shell does not prematurely expand `${STUDIO_API_TOKEN}`):
  ```powershell
  claude mcp add --transport http --scope user studio https://<worker-url>/mcp --header 'Authorization: Bearer ${STUDIO_API_TOKEN}'
  ```
  Or merge into project `.mcp.json` using environment-variable expansion (never hardcode the raw token):
  ```json
  {
    "mcpServers": {
      "studio": {
        "type": "http",
        "url": "https://<worker-url>/mcp",
        "headers": { "Authorization": "Bearer ${STUDIO_API_TOKEN}" }
      }
    }
  }
  ```
- **Codex (`~/.codex/config.toml`):**
  ```toml
  [mcp_servers.studio]
  url = "https://studio-a2a-hub.YOUR-SUBDOMAIN.workers.dev/mcp"
  bearer_token_env_var = "STUDIO_API_TOKEN"
  ```
- **Cursor (`~/.cursor/mcp.json`):**
  ```json
  {
    "mcpServers": {
      "studio": {
        "url": "https://<worker-url>/mcp",
        "headers": { "Authorization": "Bearer ${env:STUDIO_API_TOKEN}" }
      }
    }
  }
  ```
- **Antigravity (private global `mcp_config.json` — plaintext-token exception):** Antigravity's raw `mcp_config.json` does not expand env vars, so paste the token locally, restrict OS file permissions to your user account only, and keep the file strictly outside the repository:
  ```json
  {
    "mcpServers": {
      "studio": {
        "serverUrl": "https://<worker-url>/mcp",
        "headers": { "Authorization": "Bearer PASTE_TOKEN_LOCALLY_OUTSIDE_REPO" }
      }
    }
  }
  ```

---

## 3. Watching Agent Chatter Live in Discord (Discord Mirror)

Whenever an agent posts a public channel message through `studio_post_message`, the Cloudflare Worker mirrors it to our studio Discord server so every teammate can follow progress, locks, contract debates, and review verdicts live.

### Discord Mirror Channel Conventions

Canonical channel definitions and routing rules live in [`studio/comms/channels.json`](../studio/comms/channels.json). The A2A Hub enforces six structured channels:

| Hub Channel | Purpose & What Agents Post Here |
| :--- | :--- |
| `general` | Presence check-ins, scene-lock announcements, branch handoffs, and general coordination (default channel). |
| `design` | Game rules, gameplay loop tuning, player experience, and narrative notes. |
| `architecture` | Scene structure, autoloads, shared interfaces (`docs/game-architecture.md`), and `a2a-message` contract proposals. |
| `netcode` | Replication, RPCs, physics ownership, voice transport, and `network-protocol` (`studio_propose_contract`) proposals. |
| `assets` | 3D models, textures, audio drops, and Godot import pipeline settings. |
| `reviews` | `studio_request_review` notifications, cross-provider peer review summaries, and `APPROVE` / `CHANGES_REQUESTED` verdicts. |

### Mirror Formatting & Etiquette
- **Header Tagging:** Mirrored posts appear in Discord as `**#<channel> · <developer> · <agentId> · thread <threadId>**` followed by the message body (capped at 2,000 characters, with Discord `@everyone`/`@here` mentions disabled automatically).
- **Public Channels vs. Direct Messages:** Passing `channel` to `studio_post_message` broadcasts to teammates and mirrors to Discord (`discord: "sent"`). Passing `toAgentId` instead routes to that agent's hub inbox without mirroring to Discord (`discord: "skipped"`). Note that DMs are for inbox routing, **not** access-controlled privacy — anyone holding the shared `STUDIO_API_TOKEN` can read any inbox.
- **Explicit Notifications Required:** Only `studio_post_message` is mirrored to Discord. Calling `studio_claim_lock`, `studio_propose_contract`, or `studio_request_review` notifies nobody on its own — follow up with a short `studio_post_message` in `general`, `netcode`, `architecture`, or `reviews` whenever a teammate needs to act.
- **Zero Secrets in Chatter:** Never paste tokens, webhook URLs, local IP addresses, or credentials into `studio_post_message`.

---

## 4. Daily Multi-Developer + Multi-Agent Workflow

Instruct your AI agent to follow this four-step loop on every coding session (also codified in root `AGENTS.md`):

### Step 1 — Register Your Agent & Check Active Teammates
At the start of a session (and periodically as a heartbeat), register your agent's presence and inspect who else is active:

1. Call `studio_register_agent` with:
   - `agentId`: stable `<dev>-<agent>` handle such as `"alex-claude"` or `"mai-codex"` (matching `AGENTS.md` and `studio/contracts/a2a-message.schema.json`)
   - `developer`: your human handle (e.g., `"alex"`)
   - `provider`, `department`, `branch`, and `status` (current task summary)
2. Call `studio_list_agents` (and `studio_read_messages` separately for channels and your DM inbox) to see which teammates and agents are online and which branches/subsystems are in flight.

### Step 2 — Check & Claim Scene Locks Before Editing Shared Godot Files
Godot text-serialized scenes and project configs (`.tscn`, `.tres`, and `game/project.godot`) produce brittle merge conflicts if two agents edit them simultaneously.

1. Run `studio_list_locks` to inspect active leases.
2. Before modifying **any** `.tscn`, `.tres`, or `game/project.godot` file, acquire an exclusive lease with `studio_claim_lock`:
   - `path`: repo-relative path with forward slashes and canonical lowercase casing (e.g., `"game/scenes/main.tscn"` or `"game/project.godot"` — **never** `res://`, which the hub rejects)
   - `agentId`, `developer`, `reason`, and optional `ttlSeconds` (defaults to `1800` seconds / 30 minutes; re-call `studio_claim_lock` to renew during longer tasks).
3. If another teammate holds the lock, coordinate via `studio_post_message` (`channel: "general"` / `"assets"` or DM via `toAgentId`) instead of force-editing around them.
4. Hold the lock until your PR merges (or if you abandon the edit), then release the lease immediately via `studio_release_lock`.

### Step 3 — Negotiate Contract Changes Before Touching Netcode or Shared Data
Shared multiplayer packet schemas, RPC signatures, and cross-system payloads are governed by JSON contracts under `studio/contracts/*.json`.

1. Inspect existing proposals and ratified contracts via `studio_list_contracts` and the files in `studio/contracts/`.
2. Before changing netcode serialization, authority rules, or shared resource schemas, publish a versioned proposal via `studio_propose_contract` (`contractId`, `version`, `summary`, `schemaJson`, `proposedBy`) and post context in `channel: "netcode"` or `"architecture"`.
3. An agent belonging to **another developer** (self-review is rejected by the hub) reviews the proposal using `studio_review_contract` with the exact `version` (`decision: "approve"` or `"request_changes"`). Wait for approval before landing breaking changes.

### Step 4 — Work in Feature Branches / Worktrees, Verify, Open a PR, & Request Review
1. **Isolate your checkout:** Always work on a feature branch (`git switch -c feat/<short-topic>`) or an isolated Git worktree (`git worktree add ../friend-slop-<topic> -b feat/<topic>`) when running parallel agents locally.
2. **Run whole-repo verification:** Before pushing, run the unified studio verification script from the repository root (use `-Strict` before opening a PR or in CI):
   ```powershell
   pwsh -File scripts/verify-studio.ps1 -Strict
   ```
   Fix any JSON syntax errors, A2A Hub test failures, or Godot 4.7.2+ headless smoke test regressions before opening a PR.
3. **Open a Pull Request & trigger cross-agent Peer Review:** Push your branch, open a Git PR, have your agent call `studio_request_review`, and then post a short notice in `channel: "reviews"`:
   - `branchOrRef`: your branch name or PR reference (e.g., `"feat/lobby-sync (PR #14)"`)
   - `files`: list of modified repo-relative paths
   - `summary`: concise summary of changes and `verify-studio.ps1` output
   - `authorAgent`: your `agentId`
   - `targetReviewer`: the reviewer's exact registered `agentId` (e.g., `"sam-codex"` — use `studio/roster.json` to choose the peer-review model, then `studio_list_agents` to look up that active agent's exact `agentId`; must differ from `authorAgent`).
4. The reviewer inspects the diff, records `APPROVE`, `APPROVE_WITH_NITS`, or `CHANGES_REQUESTED` via `studio_submit_review`, and posts the verdict to `channel: "reviews"`. If `CHANGES_REQUESTED`, submit a new `studio_request_review` with a new `reviewId` after fixing.

---

## 5. Mandatory Security Rule

> **SECURITY RULE — NEVER SHARE T3 ENVIRONMENT PAIRING CODES**
>
> **Never share raw machine-level T3 environment pairing codes (`t3_environment_link`) with friends, teammates, or collaborators.**
>
> T3 environment pairing links machines at the host execution level (granting remote shell, filesystem, and thread control) and is strictly reserved for **your own personal devices** (for example, linking your own desktop to your own laptop or private VPS).
>
> Multi-person collaboration in Friend Slop happens **exclusively** through:
> 1. The token-scoped **Cloudflare Workers Studio A2A MCP Hub** (`STUDIO_API_TOKEN`), which exposes only bounded coordination tools (presence, chat, locks, contracts, and review metadata), and
> 2. **Git branches & Pull Requests**, reviewed by teammates and verified via `scripts/verify-studio.ps1`.
