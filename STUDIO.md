# Friend Slop — Multi-Provider Game Development Studio

This workspace and thread are configured as a multi-provider game development studio orchestrated from T3 Code. Every enabled provider owns the disciplines where expert consensus and 2026 benchmarks rate it strongest, every deliverable receives an independent cross-provider **Peer Review** from a second top-rated model in that discipline, and the **Studio Director** (this thread, running **Gemini 4 Neon** on Antigravity) consolidates, resolves trade-offs, and performs final sign-off.

---

## 1. Studio Org Chart & Peer-Review Matrix

| Department | Primary Owner (`provider` / `model`) | Why Consensus Picks Primary | Peer Reviewer (`provider` / `model`) | Why Consensus Picks Reviewer |
| :--- | :--- | :--- | :--- | :--- |
| **Game Design, Narrative & Core Gameplay Architecture** | **Claude** (`claudeAgent` / `claude-opus-5-5`)<br>_Specialist:_ `claude-fable-5-2` for deep systems math, procedural gen, & narrative craft | #1 consensus for complex multi-file architecture, clean game state machines, gameplay loop cohesion, and low-drift refactoring. | **Codex** (`codex` / `gpt-6.3-astra`) | Independent frontier reasoner top-ranked on Terminal-Bench / engineering rigor; catches state-machine edge cases, perf bottlenecks, and implementation gaps. |
| **Engine, Physics, Shaders, Netcode & Build/Tooling** | **Codex** (`codex` / `gpt-6.3-astra`) | Top-rated for autonomous terminal loops, C++/engine integration, math/physics/HLSL-GLSL shaders, persistent debugging, and audio/video multimodal technical tasks. | **Claude** (`claudeAgent` / `claude-fable-5-2` for math/physics/shaders; `claude-opus-5-5` for engine architecture) | Peak technical/scientific reasoning (`claude-fable-5-2`) and structural code cleanliness (`claude-opus-5-5`) to audit correctness and maintainability. |
| **QA, Playtest Verification, Live-Ops & Rapid Prototyping** | **Grok Build** (`cursor` / `grok-4.7`)<br>_Fast multi-file sprint partner:_ `cursor` / `composer-2.5` | `grok-4.7` excels at multi-step self-verification (DeepSWE / CursorBench), adversarial bug/exploit hunting, and multiplayer/live-data prototyping; `composer-2.5` delivers ultra-fast multi-file UI/HUD wiring & boilerplate. | **Antigravity** (`antigravity` / `gemini-4-carbon`) | Premier deep-reasoning & security/vulnerability validation model with 1M context to audit test coverage, race conditions, and exploit surfaces. |
| **Whole-Repo Integration, SDK/Docs Research & Multimodal Audit** | **Antigravity** (`antigravity` / `gemini-4-carbon`)<br>_High-speed batch partner:_ `antigravity` / `gemini-4-hydrogen` | Unified 1M-token context + top intelligence for ingesting entire game repos, engine SDK manuals, playtest video/screenshots, and cross-system dependency audits. | **Claude** (`claudeAgent` / `claude-opus-5-5`) _or_ **Codex** (`codex` / `gpt-6.3-astra`) | Claude audits architectural alignment & API contracts; Codex audits visual/audio/engine-tool fidelity. |
| **Studio Director — Consolidator & Final Reviewer** | **Antigravity** (`antigravity` / `gemini-4-neon`, this thread) | Fast, low-hallucination repo-wide orchestrator bridging all providers, MCP tools, and final build verification. | **User (Executive Producer)** | Final creative direction, milestone approval, and release decisions. |

> **Inactive Providers (Checked & Currently Disabled):** `opencode`, `fx`, `kiro`, `muse`, `pi`. If any are enabled later, re-run `orchestrator_capabilities` and update `studio/roster.json`.

---

## 2. Locked Studio Stack & Production Tooling

- **Game Engine:** **Godot 4.7.2** (or later 4.7.x patch; never 4.8+) inside `game/` — typed GDScript, modular `.tscn` prefabs, `.tres` tuning resources, server-authoritative ENet (`docs/game-architecture.md`).
- **Cross-Developer Agent-to-Agent Comms:** **Cloudflare Workers + SQLite Durable Objects Studio A2A MCP Hub** (`tools/studio-a2a-hub/`) with optional **Discord Mirror** and append-only **Git Mailbox** fallback (`studio/comms/`). See `AGENTS.md` and `docs/teammate-onboarding.md`.
- **Verification Gate:** `pwsh -File scripts/verify-studio.ps1 -Strict` (validates studio JSON, runs A2A Hub `node --test` suite, and runs Godot 4.7.2 headless `--import` + `res://tests/smoke_test.gd`).
- **3D Asset Pipeline (`meshy` MCP):** Text/image-to-3D generation, remeshing, texturing, rigging, and animation exported as `.glb` wrapped in Godot prefabs (`game/scenes/props/*.tscn`).
- **2D Concept Art, Textures & UI Mockups (`image-generator` subagent):** Rapid visual exploration, sprite/icon sheets, moodboards, and material references.

---

## 3. Studio Production Pipeline

Every non-trivial task follows a strict 4-stage pipeline:

1. **Stage 1 — Scope & Dispatch (Studio Director)**
   - Break the request into clear departmental work orders using `studio/templates/work-order.md`.
   - When multiple departments write code concurrently, dispatch each writer in an isolated checkout (`isolation: "worktree"`). Read-only research/design/review tasks run in `isolation: "shared"`.
   - Never rely on parent conversation memory; every child brief is self-contained with exact paths, constraints, and acceptance criteria.

2. **Stage 2 — Execution (Primary Department Owner)**
   - The assigned provider implements the feature, design doc, shader, test suite, or integration and reports changed files, decisions, and verification output.

3. **Stage 3 — Cross-Provider Peer Review (Assigned Reviewer)**
   - Dispatch a **fresh** `delegate_task` (`role: "review"`) to the department's designated Peer Reviewer using `studio/templates/review-brief.md`.
   - Reviewer outputs a structured verdict:
     - `APPROVE` — Ready for consolidation.
     - `APPROVE_WITH_NITS` — Minor polish items only; Studio Director applies small fixes directly without spawning another delegate.
     - `CHANGES_REQUESTED` — Blocking bugs, architectural flaws, or spec violations; routed back to the Primary Owner (or resolved by Studio Director if minor), then re-checked with a fresh review delegate if substantial.

4. **Stage 4 — Consolidation & Final Sign-Off (Studio Director)**
   - Merge/integrate approved worktree outputs cleanly into the main workspace.
   - Resolve cross-department conflicts (naming, data schemas, interfaces, performance budgets).
   - Run final build, lint, test, or viewport/visual verification.
   - Deliver a concise milestone summary to the user citing exact files, reviewer verdicts, and any open creative decisions.

---

## 4. Machine-Readable Configuration & Key Docs

- Universal agent onboarding: `AGENTS.md` (and `CLAUDE.md` -> `@AGENTS.md`)
- Teammate & MCP onboarding: `docs/teammate-onboarding.md`
- Game & netcode architecture: `docs/game-architecture.md`
- Shared contracts: `studio/contracts/` (`network-protocol.schema.json`, `a2a-message.schema.json`)
- Comms channels & Git mailbox: `studio/comms/`
- Hosted A2A MCP Hub: `tools/studio-a2a-hub/`
- Roster & routing table: `studio/roster.json`
- Primary work-order template: `studio/templates/work-order.md`
- Peer-review brief template: `studio/templates/review-brief.md`
