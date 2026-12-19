export const HISTORY_LIMIT = 500;
export const KNOWN_PROVIDERS = ["claude", "codex", "gemini", "grok"];
export const STUDIO_HEARTBEAT_TTL_MS = 10 * 60 * 1000;
export const ASSIGNED_STALE_TTL_MS = 5 * 60 * 1000;
const MAX_STUDIOS = 50;
const MAX_TASKS = 200;
const MAX_ASSETS = 200;
const MAX_TASK_UPDATES = 30;

const CHANNELS = ["general", "design", "architecture", "netcode", "assets", "reviews"];
const ASSET_TYPES = ["3d_model", "concept_art", "texture", "screenshot", "ui", "audio"];
const ASSET_STATUSES = ["pending", "approved", "changes_requested"];
export const DESIGN_SECTIONS = [
  { key: "engine", title: "⚙️ Engine & Tech Stack" },
  { key: "art_style", title: "🎨 Art Style & Visual Direction" },
  { key: "gameplay", title: "🎮 Core Gameplay Loop" },
  { key: "audio", title: "🔊 Audio & Tone" },
  { key: "rules", title: "📜 Hard Rules & Constraints" },
];
const DEFAULT_DESIGN_SECTIONS = {
  engine: "Godot 4.7.2 (Standard Edition; never 4.8+). Jolt Physics at 60 Hz, server-authoritative ENet multiplayer (4 intended / 8 max players), typed GDScript everywhere, modular .tscn prefabs, .tres tuning resources, and .glb 3D assets.",
  art_style: "Stylized, readable, playful co-op slapstick aesthetic. Clear silhouettes, chunky readable props, expressive characters (blue jumpsuits with back numbers & plain canvas sneakers), and warm readable lighting so valuable junk pops against rooms.",
  gameplay: "Co-op physics comedy: friends grab, carry, throw, and accidentally drop valuable junk together while shouting at each other to hit the run quota (LOBBY -> IN_RUN -> SUMMARY -> LOBBY). Physics mishaps and bonks are core fun.",
  audio: "Punchy, comedic physical Foley (heavy thuds, clatters, bonks, silly prop reactions) with a proximity-voice-friendly mix (keep ambient music light so friends can hear each other yelling).",
  rules: "Never break scripts/verify-studio.ps1 -Strict. Lock .tscn/.tres/game/project.godot before editing. Never push directly to master—push finished work to task/t-X branches. Upload every visual/3D/audio asset to #asset-gallery.",
};
const TASK_STATUSES = ["queued", "assigned", "in_progress", "completed", "failed", "cancelled"];
const TERMINAL_TASK_STATUSES = new Set(["completed", "failed", "cancelled"]);
const PROVIDER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const string = (maxLength = 128) => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const bool = () => ({ type: "boolean" });
const choice = (...values) => ({ type: "string", enum: values });
const number = (maximum, fallback) => ({ type: "integer", minimum: 1, maximum, default: fallback });
const strings = (maxItems, maxLength) => ({ type: "array", items: string(maxLength), maxItems });
const agentId = string();
const developer = string();
const studioId = string();
const provider = string(32);
const channel = choice(...CHANNELS);
const path = { ...string(512), description: "Repo-relative path with forward slashes (e.g. game/scenes/main.tscn); never res://" };
const summary = string(2000);
const contractId = string();
const reviewId = string();
const reviewer = string();
const taskId = string(64);

function tool(name, description, properties = {}, required = [], constraints = {}) {
  return {
    name: "studio_" + name, description,
    inputSchema: { type: "object", properties, required, additionalProperties: false, ...constraints },
  };
}

// Keep the advertised schemas and runtime limits in one place.
export const TOOLS = [
  tool("register_agent", "Register or refresh presence. Repeat as a heartbeat, keeping omitted fields.", {
    agentId, developer, provider: string(), department: string(), branch: string(256), status: string(256),
  }, ["agentId", "developer"]),
  tool("list_agents", "List registered agents with their lastSeen timestamps."),
  tool("post_message", "Post text to a channel (default general) or send a DM. Provide channel or toAgentId, never both. Only channel posts matching DISCORD_CHATTER_PROJECT may reach Discord.", {
    agentId, developer, channel, toAgentId: agentId, threadId: string(), project: string(64), text: string(4000),
  }, ["agentId", "text"]),
  tool("read_messages", "Read channels or one DM inbox. Provide channel or toAgentId, never both. Poll using the last returned timestamp as exclusive since.", {
    channel, toAgentId: agentId, since: { type: "string", format: "date-time" }, limit: number(100, 50),
  }),
  tool("claim_lock", "Claim a Godot scene or file, or renew your existing lease.", {
    path, agentId, developer, reason: string(512), ttlSeconds: number(86400, 1800),
  }, ["path", "agentId", "developer", "reason"]),
  tool("release_lock", "Release a live lease held by this agent.", { path, agentId }, ["path", "agentId"]),
  tool("list_locks", "Prune expired leases and list active holders."),
  tool("propose_contract", "Propose a contract. A new version replaces the previous proposal and resets decisions.", {
    contractId, version: string(), summary, schemaJson: {
      description: "JSON object or serialized JSON object", anyOf: [{ type: "object" }, string(16384)],
    }, proposedBy: agentId,
  }, ["contractId", "version", "summary", "schemaJson", "proposedBy"]),
  tool("review_contract", "Approve or request changes for a specific proposed contract version. Self-review is rejected.", {
    contractId, version: string(), decision: choice("approve", "request_changes"), reviewer, notes: string(1000),
  }, ["contractId", "version", "decision", "reviewer"]),
  tool("list_contracts", "List current contract versions with decisions by reviewer."),
  tool("request_review", "Request a peer review. Omit reviewId for an auto-generated UUID.", {
    reviewId, branchOrRef: string(256), files: { ...strings(64, 512), minItems: 1 }, summary,
    authorAgent: agentId, targetReviewer: reviewer,
  }, ["branchOrRef", "files", "summary", "authorAgent", "targetReviewer"]),
  tool("submit_review", "Record the assigned reviewer's final verdict. Use [] for no findings.", {
    reviewId, reviewer, verdict: choice("APPROVE", "APPROVE_WITH_NITS", "CHANGES_REQUESTED"),
    findings: { anyOf: [string(8000), strings(32, 1000)] },
  }, ["reviewId", "reviewer", "verdict", "findings"]),
  tool("list_reviews", "List peer reviews, optionally filtered by status, targetReviewer, and limit (default 50).", {
    status: choice("pending", "completed"), targetReviewer: reviewer, limit: number(100, 50),
  }),
  tool("register_studio", "Register or heartbeat a live T3 Code studio node and its available AI providers. Preserves Discord toggle switches unless explicitly overridden. Pass doorbellUrl (T3 webhook URL) for instant zero-poll wakeups.", {
    studioId, developer, availableProviders: strings(16, 32), discordUserId: string(64),
    connected: bool(), maxConcurrentTasks: number(8, 1), status: string(256),
    doorbellUrl: string(512), clearDoorbell: bool(),
  }, ["studioId", "developer"]),
  tool("list_studios", "List connected and offline T3 Code studios, enabled providers per studio, fairness scores, and next-up studio."),
  tool("set_studio_controls", "Connect/disconnect a studio or toggle specific AI providers on/off. Re-routes unstarted tasks if a studio disconnects or disables a provider.", {
    studioId, developer, discordUserId: string(64), connected: bool(), toggleConnected: bool(),
    providers: { type: "object" }, toggleProvider: provider, maxConcurrentTasks: number(8, 1), status: string(256),
    doorbellUrl: string(512), clearDoorbell: bool(),
  }, ["studioId"]),
  tool("remove_studio", "Remove a studio node from the control panel and re-route any unstarted tasks it held.", {
    studioId,
  }, ["studioId"]),
  tool("enqueue_task", "Add a task to the fair studio queue and auto-assign it to the fairest live studio with a matching enabled provider.", {
    title: string(200), prompt: string(4000), requestedBy: string(), requestedProvider: provider,
    requestedByDiscordId: string(64), discordChannelId: string(64), discordMessageId: string(64),
  }, ["title", "prompt", "requestedBy"]),
  tool("claim_next_task", "Heartbeat a T3 Code studio and automatically claim its next assigned or compatible queued task plus any unread human Discord replies.", {
    studioId, developer, availableProviders: strings(16, 32), status: string(256),
  }, ["studioId"]),
  tool("update_task", "Post a progress update, human reply, or final completion/failure on a studio task.", {
    taskId, author: string(), text: string(4000),
    status: choice("in_progress", "completed", "failed", "cancelled"),
    resultSummary: string(2000), studioId, fromHuman: bool(),
  }, ["taskId", "author", "text"]),
  tool("list_tasks", "List studio tasks filtered by status (or 'open'), assignedStudioId, and limit (default 25).", {
    status: choice("open", ...TASK_STATUSES), assignedStudioId: studioId, limit: number(100, 25),
  }),
  tool("post_asset_preview", "Publish a visual game asset preview (3D model render, concept art, texture, UI, or Godot screenshot) to the Discord Asset Gallery with Approve / Request Changes buttons.", {
    title: string(160), author: string(), assetType: choice(...ASSET_TYPES),
    description: string(1500), repoPath: path, taskId,
    imageUrl: string(1000),
  }, ["title", "author", "assetType"]),
  tool("list_assets", "List published visual game assets and their review status (pending, approved, changes_requested).", {
    status: choice(...ASSET_STATUSES), assetType: choice(...ASSET_TYPES), taskId, limit: number(100, 25),
  }),
  tool("get_design_doc", "Read the live Master Design Document (Engine, Art Style, Core Gameplay, Audio, Hard Rules) that all Friend Slop AI agents must strictly abide by."),
];

export class HubError extends Error {
  constructor(message, status = 400, details = {}) {
    super(message);
    this.status = status;
    this.data = { error: message, ...details };
  }
}

export const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

function valid(value, schema) {
  if (schema.anyOf) return schema.anyOf.some(option => valid(value, option));
  if (schema.enum) return schema.enum.includes(value);
  switch (schema.type) {
    case "object": return isObject(value);
    case "boolean": return typeof value === "boolean";
    case "integer": return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case "array": return Array.isArray(value) && value.length >= (schema.minItems ?? 0)
      && value.length <= schema.maxItems && value.every(item => valid(item, schema.items));
    case "string":
      if (typeof value !== "string" || !value.trim()) return false;
      if (schema.format === "date-time") {
        return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)
          && Number.isFinite(Date.parse(value));
      }
      return [...value].length <= schema.maxLength;
    default: return false;
  }
}

function validate(name, args) {
  const schema = TOOLS.find(tool => tool.name === name)?.inputSchema;
  if (!schema) throw new HubError("Unknown tool", 404);
  if (!isObject(args)) throw new HubError("Expected an arguments object");
  for (const key of schema.required) {
    if (!Object.hasOwn(args, key)) throw new HubError("Missing " + key);
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key) || !valid(value, schema.properties[key])) {
      throw new HubError("Invalid argument: " + key);
    }
  }
  if ((name === "studio_post_message" || name === "studio_read_messages")
      && Object.hasOwn(args, "channel") && Object.hasOwn(args, "toAgentId")) {
    throw new HubError("Choose channel or toAgentId, not both");
  }
  if (bytes(args) > 32768) throw new HubError("Tool arguments exceed 32 KiB", 413);
}

function projectPath(raw) {
  const trimmed = raw.trim();
  if (/^res:\/\//i.test(trimmed)) {
    throw new HubError("Use a repo-relative path (e.g. game/scenes/main.tscn), not res://");
  }
  const value = trimmed.replaceAll("\\", "/");
  const parts = value.split("/").filter(part => part && part !== ".");
  if (!parts.length || value.startsWith("/") || /[:\x00-\x1f]/.test(value)
      || parts.some(part => part === ".." || part.endsWith(".") || part.endsWith(" "))) {
    throw new HubError("Expected a repo-relative file path without traversal");
  }
  return parts.join("/");
}

export function normalizeProvider(raw) {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (!PROVIDER_KEY_RE.test(clean)) throw new HubError("Invalid provider name: " + raw);
  return clean;
}

export function validateHttpsImageUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw ?? "").trim());
  } catch {
    throw new HubError("Invalid imageUrl");
  }
  if (parsed.protocol !== "https:") throw new HubError("imageUrl must use https://");
  return parsed.href;
}

export function validateDoorbellUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw ?? "").trim());
  } catch {
    throw new HubError("Invalid doorbellUrl");
  }
  if (parsed.origin !== "https://relay.t3.codes" || !/^\/v1\/hooks\/[^/\s]+\/[^/\s]+\/[^/\s]+$/.test(parsed.pathname)) {
    throw new HubError("doorbellUrl must be an https://relay.t3.codes/v1/hooks/... T3 webhook URL");
  }
  return parsed.href;
}

export function isStudioLive(studio, now) {
  if (!studio?.connected) return false;
  if (studio.hasDoorbell) return true;
  if (!studio.lastHeartbeatAt) return false;
  const age = now - Date.parse(studio.lastHeartbeatAt);
  return Number.isFinite(age) && age <= STUDIO_HEARTBEAT_TTL_MS;
}

export function summarizeStudio(studio, now) {
  const providers = studio.providers ?? {};
  const enabledProviders = Object.entries(providers).filter(([, on]) => on).map(([name]) => name).sort();
  return {
    ...studio,
    hasDoorbell: Boolean(studio.hasDoorbell),
    live: isStudioLive(studio, now),
    enabledProviders,
  };
}

function defaultProvidersMap(availableList) {
  const map = {};
  for (const name of availableList ?? KNOWN_PROVIDERS) {
    map[normalizeProvider(name)] = true;
  }
  return map;
}

function mergeProviders(existing, availableList) {
  const next = { ...(existing ?? {}) };
  if (Array.isArray(availableList) && availableList.length > 0) {
    const reported = new Set(availableList.map(normalizeProvider));
    for (const key of Object.keys(next)) {
      if (!reported.has(key)) delete next[key];
    }
    for (const name of reported) {
      if (!Object.hasOwn(next, name)) next[name] = true;
    }
  } else if (Object.keys(next).length === 0) {
    return defaultProvidersMap(KNOWN_PROVIDERS);
  }
  return next;
}

function pickProviderForStudio(studio, requestedProvider) {
  if (requestedProvider && requestedProvider !== "auto") {
    return studio.providers?.[requestedProvider] ? requestedProvider : null;
  }
  const enabled = Object.entries(studio.providers ?? {})
    .filter(([, on]) => on)
    .map(([name]) => name)
    .sort((a, b) => {
      const diff = (studio.providerUsage?.[a] ?? 0) - (studio.providerUsage?.[b] ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
  return enabled[0] ?? null;
}

function pickFairestStudio(studios, requestedProvider, now) {
  const candidates = [];
  for (const studio of studios) {
    if (!isStudioLive(studio, now)) continue;
    if ((studio.activeTaskIds?.length ?? 0) >= (studio.maxConcurrentTasks ?? 1)) continue;
    const chosenProvider = pickProviderForStudio(studio, requestedProvider);
    if (!chosenProvider) continue;
    candidates.push({ studio, chosenProvider });
  }
  candidates.sort((a, b) => {
    const loadDiff = (a.studio.activeTaskIds?.length ?? 0) - (b.studio.activeTaskIds?.length ?? 0);
    if (loadDiff !== 0) return loadDiff;
    const fairnessDiff = (a.studio.completedCount ?? 0) - (b.studio.completedCount ?? 0);
    if (fairnessDiff !== 0) return fairnessDiff;
    const timeDiff = (a.studio.lastAssignedAt ?? "").localeCompare(b.studio.lastAssignedAt ?? "");
    if (timeDiff !== 0) return timeDiff;
    return a.studio.studioId.localeCompare(b.studio.studioId);
  });
  return candidates[0] ?? null;
}

async function reconcileAndRoute(tx, now) {
  const timestamp = new Date(now).toISOString();
  const studioMap = new Map();
  for (const [key, studio] of await tx.list({ prefix: "node:" })) {
    studioMap.set(studio.studioId, { key, studio, dirty: false });
  }
  const taskEntries = [];
  for (const [key, task] of await tx.list({ prefix: "task:" })) {
    taskEntries.push({ key, task, dirty: false });
  }
  const taskById = new Map(taskEntries.map(entry => [entry.task.taskId, entry]));

  // Clean up dangling activeTaskIds and release stale or invalidated unstarted assignments.
  for (const entry of studioMap.values()) {
    const cleaned = (entry.studio.activeTaskIds ?? []).filter(id => {
      const taskEntry = taskById.get(id);
      return taskEntry && !TERMINAL_TASK_STATUSES.has(taskEntry.task.status)
        && taskEntry.task.assignedStudioId === entry.studio.studioId;
    });
    if (cleaned.length !== (entry.studio.activeTaskIds ?? []).length) {
      entry.studio.activeTaskIds = cleaned;
      entry.dirty = true;
    }
  }

  for (const entry of taskEntries) {
    const task = entry.task;
    if (task.status !== "assigned") continue;
    const holder = studioMap.get(task.assignedStudioId);
    const assignedAge = task.assignedAt ? now - Date.parse(task.assignedAt) : Infinity;
    const providerEnabled = Boolean(holder?.studio.providers?.[task.assignedProvider]);
    const stillValid = holder && isStudioLive(holder.studio, now) && providerEnabled && assignedAge <= ASSIGNED_STALE_TTL_MS;
    if (!stillValid) {
      if (holder) {
        holder.studio.activeTaskIds = (holder.studio.activeTaskIds ?? []).filter(id => id !== task.taskId);
        holder.dirty = true;
      }
      task.status = "queued";
      task.assignedStudioId = null;
      task.assignedProvider = null;
      task.assignedAt = null;
      task.updatedAt = timestamp;
      entry.dirty = true;
    }
  }

  // Assign queued tasks in FIFO order to the fairest eligible live studio.
  const queued = taskEntries
    .filter(entry => entry.task.status === "queued")
    .sort((a, b) => a.task.createdAt.localeCompare(b.task.createdAt));

  const newlyAssigned = [];
  for (const entry of queued) {
    const pick = pickFairestStudio([...studioMap.values()].map(item => item.studio), entry.task.requestedProvider, now);
    if (!pick) continue;
    const target = studioMap.get(pick.studio.studioId);
    entry.task.status = "assigned";
    entry.task.assignedStudioId = target.studio.studioId;
    entry.task.assignedProvider = pick.chosenProvider;
    entry.task.assignedAt = timestamp;
    entry.task.updatedAt = timestamp;
    entry.dirty = true;

    target.studio.activeTaskIds = [...(target.studio.activeTaskIds ?? []), entry.task.taskId];
    target.studio.lastAssignedAt = timestamp;
    target.dirty = true;
    newlyAssigned.push({
      event: "task_assigned",
      studioId: target.studio.studioId,
      taskId: entry.task.taskId,
      title: entry.task.title,
      assignedProvider: pick.chosenProvider,
    });
  }

  for (const entry of studioMap.values()) {
    if (entry.dirty) await tx.put(entry.key, entry.studio);
  }
  for (const entry of taskEntries) {
    if (entry.dirty) await tx.put(entry.key, entry.task);
  }

  return {
    studios: [...studioMap.values()].map(entry => entry.studio),
    tasks: taskEntries.map(entry => entry.task),
    newlyAssigned,
  };
}

function buildStudioOverview(studios, now) {
  const summaries = studios
    .map(studio => summarizeStudio(studio, now))
    .sort((a, b) => {
      if (a.live !== b.live) return a.live ? -1 : 1;
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      return a.studioId.localeCompare(b.studioId);
    });

  const providerCounts = {};
  for (const name of KNOWN_PROVIDERS) providerCounts[name] = 0;
  for (const studio of summaries) {
    if (!studio.live) continue;
    for (const [name, on] of Object.entries(studio.providers ?? {})) {
      if (!Object.hasOwn(providerCounts, name)) providerCounts[name] = 0;
      if (on) providerCounts[name] += 1;
    }
  }
  const nextPick = pickFairestStudio(studios, "auto", now);
  return {
    studios: summaries,
    availableProviders: providerCounts,
    nextUpStudioId: nextPick?.studio.studioId ?? null,
    nextUpProvider: nextPick?.chosenProvider ?? null,
  };
}

async function mirror(message, env, send) {
  if (message.toAgentId) return "skipped";
  try {
    const routes = JSON.parse(env.DISCORD_CHANNEL_WEBHOOKS_JSON || "{}");
    const target = routes[message.channel] ?? env.DISCORD_WEBHOOK_URL;
    if (!target) return "skipped";
    const url = new URL(target);
    if (url.origin !== "https://discord.com" || !/^\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w.-]+$/.test(url.pathname)) {
      return "failed";
    }
    const tag = value => value.replace(/[\x00-\x1f\x7f\x60*_~|<>]/g, " ");
    const labels = ["#" + message.channel, message.developer, message.agentId];
    if (message.threadId) labels.push("thread " + message.threadId);
    const body = "**" + labels.map(tag).join(" · ") + "**\n" + message.text;
    const content = body.length <= 2000 ? body : body.slice(0, 1999).replace(/[\uD800-\uDBFF]$/, "") + "…";
    const response = await send(url.href, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    return response.ok ? "sent" : "failed";
  } catch (err) {
    // Webhook URLs are secrets. Log only a fixed category and error name.
    console.error("discord_delivery_failed", err?.name ?? "Error");
    return "failed";
  }
}

const messageKey = id => "message:" + String(id).padStart(16, "0");
async function post(tx, args, now) {
  const cursor = await tx.get("cursor") ?? { id: 0, time: 0 };
  const id = cursor.id + 1;
  // A strict cursor prevents missed messages even when two writes share a clock tick.
  const time = Math.max(now, cursor.time + 1);
  const developer = args.developer ?? (await tx.get("agent:" + args.agentId))?.developer ?? args.agentId;
  const message = { ...args, developer, id, timestamp: new Date(time).toISOString() };
  if (!args.toAgentId) message.channel ??= "general";
  await tx.put("cursor", { id, time });
  await tx.put(messageKey(id), message);
  if (id > HISTORY_LIMIT) await tx.delete(messageKey(id - HISTORY_LIMIT));
  return { message };
}

async function read(tx, { channel, toAgentId, since, limit = 50 }) {
  const after = since && Date.parse(since);
  const messages = [];
  // Idle clients should read one small cursor instead of scanning the entire history.
  if (since && after >= ((await tx.get("cursor"))?.time ?? 0)) return { messages };
  const rows = await tx.list({ prefix: "message:", reverse: !since });
  for (const message of rows.values()) {
    if (message.toAgentId !== toAgentId || (channel && message.channel !== channel)) continue;
    if (since && Date.parse(message.timestamp) <= after) continue;
    messages.push(message);
    if (messages.length === limit) break;
  }
  return { messages: since ? messages : messages.reverse() };
}

async function locks(tx, name, args, now) {
  const live = new Map();
  for (const [key, lock] of await tx.list({ prefix: "lock:" })) {
    if (Date.parse(lock.expiresAt) <= now) await tx.delete(key);
    else live.set(key, lock);
  }
  if (name === "studio_list_locks") return { locks: [...live.values()] };
  const path = projectPath(args.path);
  const key = "lock:" + path.toLowerCase();
  const holder = live.get(key);
  if (holder && holder.agentId !== args.agentId) throw new HubError("Lock held", 409, { holder });
  if (name === "studio_release_lock") {
    if (!holder) throw new HubError("No active lock", 404);
    await tx.delete(key);
    return { released: true, path };
  }
  if (!holder && live.size >= 128) throw new HubError("Active lock limit reached", 409);
  const ttlSeconds = args.ttlSeconds ?? 1800;
  const lock = { ...args, path, ttlSeconds, expiresAt: new Date(now + ttlSeconds * 1000).toISOString() };
  await tx.put(key, lock);
  return { lock };
}

async function list(tx, prefix) {
  return [...(await tx.list({ prefix })).values()];
}

async function save(tx, prefix, id, record, exists, limit = 100) {
  if (!exists) {
    const rows = await tx.list({ prefix, limit });
    if (rows.size >= limit) {
      // Only rotate stale presence and finished reviews/tasks. Never evict an open request or contract.
      let oldest;
      for (const [key, row] of rows) {
        const time = row.lastSeen ?? row.submittedAt ?? row.completedAt;
        if (time && (!oldest || time < oldest.time)) oldest = { key, time };
      }
      if (!oldest) throw new HubError(`Collection full (${limit} records)`, 409);
      await tx.delete(oldest.key);
    }
  }
  await tx.put(prefix + id, record);
}

async function registerStudio(tx, args, now) {
  const timestamp = new Date(now).toISOString();
  const key = "node:" + args.studioId;
  const doorbellKey = "doorbell:" + args.studioId;
  const previous = await tx.get(key);
  let hasDoorbell = Boolean(previous?.hasDoorbell);
  if (args.clearDoorbell) {
    await tx.delete(doorbellKey);
    hasDoorbell = false;
  } else if (args.doorbellUrl) {
    const validUrl = validateDoorbellUrl(args.doorbellUrl);
    await tx.put(doorbellKey, { url: validUrl, updatedAt: timestamp });
    hasDoorbell = true;
  }
  const studio = {
    studioId: args.studioId,
    developer: args.developer,
    discordUserId: args.discordUserId ?? previous?.discordUserId ?? null,
    connected: Object.hasOwn(args, "connected") ? args.connected : (previous?.connected ?? true),
    hasDoorbell,
    providers: mergeProviders(previous?.providers, args.availableProviders),
    maxConcurrentTasks: args.maxConcurrentTasks ?? previous?.maxConcurrentTasks ?? 1,
    activeTaskIds: previous?.activeTaskIds ?? [],
    completedCount: previous?.completedCount ?? 0,
    providerUsage: previous?.providerUsage ?? {},
    lastAssignedAt: previous?.lastAssignedAt ?? null,
    lastHeartbeatAt: timestamp,
    lastSeen: timestamp,
    status: args.status ?? previous?.status ?? "Ready for tasks",
  };
  await save(tx, "node:", args.studioId, studio, previous, MAX_STUDIOS);
  const { studios, newlyAssigned } = await reconcileAndRoute(tx, now);
  const latest = studios.find(item => item.studioId === args.studioId) ?? studio;
  return { studio: summarizeStudio(latest, now), studioChanged: true, wakeups: newlyAssigned };
}

async function setStudioControls(tx, args, now) {
  const timestamp = new Date(now).toISOString();
  const key = "node:" + args.studioId;
  const doorbellKey = "doorbell:" + args.studioId;
  const previous = await tx.get(key);
  let hasDoorbell = Boolean(previous?.hasDoorbell);
  if (args.clearDoorbell) {
    await tx.delete(doorbellKey);
    hasDoorbell = false;
  } else if (args.doorbellUrl) {
    const validUrl = validateDoorbellUrl(args.doorbellUrl);
    await tx.put(doorbellKey, { url: validUrl, updatedAt: timestamp });
    hasDoorbell = true;
  }
  const providers = { ...(previous?.providers ?? defaultProvidersMap(KNOWN_PROVIDERS)) };
  if (args.providers) {
    const entries = Object.entries(args.providers);
    if (entries.length > 16) throw new HubError("Too many providers (max 16)");
    for (const [rawKey, value] of entries) {
      if (typeof value !== "boolean") throw new HubError("Provider toggle must be true or false: " + rawKey);
      providers[normalizeProvider(rawKey)] = value;
    }
  }
  if (args.toggleProvider) {
    const name = normalizeProvider(args.toggleProvider);
    providers[name] = !providers[name];
  }
  let connected = previous?.connected ?? false;
  if (Object.hasOwn(args, "connected")) connected = args.connected;
  else if (args.toggleConnected) connected = !connected;

  const studio = {
    studioId: args.studioId,
    developer: args.developer ?? previous?.developer ?? args.studioId,
    discordUserId: args.discordUserId ?? previous?.discordUserId ?? null,
    connected,
    hasDoorbell,
    providers,
    maxConcurrentTasks: args.maxConcurrentTasks ?? previous?.maxConcurrentTasks ?? 1,
    activeTaskIds: previous?.activeTaskIds ?? [],
    completedCount: previous?.completedCount ?? 0,
    providerUsage: previous?.providerUsage ?? {},
    lastAssignedAt: previous?.lastAssignedAt ?? null,
    lastHeartbeatAt: previous?.lastHeartbeatAt ?? null,
    lastSeen: timestamp,
    status: args.status ?? (connected ? (previous?.status === "Disconnected" ? "Ready for tasks" : (previous?.status ?? "Ready for tasks")) : "Disconnected"),
  };
  await save(tx, "node:", args.studioId, studio, previous, MAX_STUDIOS);
  const { studios, newlyAssigned } = await reconcileAndRoute(tx, now);
  const latest = studios.find(item => item.studioId === args.studioId) ?? studio;
  return { studio: summarizeStudio(latest, now), studioChanged: true, wakeups: newlyAssigned };
}

async function enqueueTask(tx, args, now) {
  const timestamp = new Date(now).toISOString();
  const requestedProvider = args.requestedProvider ? normalizeProvider(args.requestedProvider) : "auto";
  const seq = ((await tx.get("task_seq")) ?? 0) + 1;
  await tx.put("task_seq", seq);
  const id = "T-" + seq;
  const task = {
    taskId: id,
    title: args.title.trim(),
    prompt: args.prompt.trim(),
    requestedBy: args.requestedBy.trim(),
    requestedByDiscordId: args.requestedByDiscordId ?? null,
    requestedProvider,
    status: "queued",
    assignedStudioId: null,
    assignedProvider: null,
    discordChannelId: args.discordChannelId ?? null,
    discordMessageId: args.discordMessageId ?? null,
    discordThreadId: args.discordThreadId ?? null,
    updates: [],
    updateSeq: 0,
    resultSummary: null,
    lastAgentReadSeq: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    assignedAt: null,
    startedAt: null,
    completedAt: null,
  };
  await save(tx, "task:", id, task, false, MAX_TASKS);
  const { tasks, newlyAssigned } = await reconcileAndRoute(tx, now);
  const latest = tasks.find(item => item.taskId === id) ?? task;
  return { task: latest, studioChanged: true, wakeups: newlyAssigned };
}

async function readDesignDoc(tx) {
  const stored = await tx.get("design:doc");
  return {
    sections: { ...DEFAULT_DESIGN_SECTIONS, ...(stored?.sections ?? {}) },
    updatedAt: stored?.updatedAt ?? null,
    updatedBy: stored?.updatedBy ?? "Studio Default",
  };
}

async function claimNextTask(tx, args, now) {
  const timestamp = new Date(now).toISOString();
  const key = "node:" + args.studioId;
  const previous = await tx.get(key);
  if (!previous && !args.developer) {
    throw new HubError("Unknown studio. Call studio_register_studio first or pass developer.", 404);
  }
  const studio = {
    studioId: args.studioId,
    developer: args.developer ?? previous.developer,
    discordUserId: previous?.discordUserId ?? null,
    connected: previous?.connected ?? true,
    hasDoorbell: Boolean(previous?.hasDoorbell),
    providers: mergeProviders(previous?.providers, args.availableProviders),
    maxConcurrentTasks: previous?.maxConcurrentTasks ?? 1,
    activeTaskIds: previous?.activeTaskIds ?? [],
    completedCount: previous?.completedCount ?? 0,
    providerUsage: previous?.providerUsage ?? {},
    lastAssignedAt: previous?.lastAssignedAt ?? null,
    lastHeartbeatAt: timestamp,
    lastSeen: timestamp,
    status: args.status ?? previous?.status ?? "Ready for tasks",
  };
  await save(tx, "node:", args.studioId, studio, previous, MAX_STUDIOS);

  const { studios, tasks } = await reconcileAndRoute(tx, now);
  const currentStudio = studios.find(item => item.studioId === args.studioId) ?? studio;

  // Claim the oldest task assigned to this studio.
  const assigned = tasks
    .filter(item => item.assignedStudioId === args.studioId && item.status === "assigned")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null;

  let claimedTask = null;
  if (assigned) {
    assigned.status = "in_progress";
    assigned.startedAt = timestamp;
    assigned.updatedAt = timestamp;
    assigned.lastAgentReadSeq = assigned.updateSeq ?? 0;
    await tx.put("task:" + assigned.taskId, assigned);
    currentStudio.status = `Working on ${assigned.taskId} (${assigned.assignedProvider})`;
    await tx.put(key, currentStudio);
    claimedTask = assigned;
  }

  // Also collect unread human replies on active in_progress tasks owned by this studio.
  const activeTasksWithReplies = [];
  for (const item of tasks) {
    if (item.assignedStudioId !== args.studioId || item.status !== "in_progress") continue;
    if (claimedTask && item.taskId === claimedTask.taskId) continue;
    const readSeq = item.lastAgentReadSeq ?? 0;
    const unread = (item.updates ?? []).filter(u => u.fromHuman && (u.seq ?? 0) > readSeq);
    if (unread.length > 0) {
      item.lastAgentReadSeq = item.updateSeq ?? readSeq;
      await tx.put("task:" + item.taskId, item);
      activeTasksWithReplies.push({ taskId: item.taskId, title: item.title, unreadReplies: unread });
    }
  }

  const designDoc = claimedTask ? await readDesignDoc(tx) : null;
  const taskBranch = claimedTask ? ("task/" + claimedTask.taskId.toLowerCase()) : null;
  const workerInstructions = claimedTask
    ? [
      "0. MANDATORY MASTER DESIGN DOC: Strictly abide by EVERY section of 'designDoc' returned alongside this task (Engine & Tech Stack, Art Style, Core Gameplay, Audio & Tone, Hard Rules). Never contradict it unless the human's task prompt explicitly overrides it.",
      "1. Post a brief starting update with studio_update_task and claim locks (studio_claim_lock) before editing .tscn/.tres/project.godot.",
      `2. Sync Git first: run 'git fetch origin'. If 'origin/${taskBranch}' already exists (e.g. a reopened/follow-up task), base your work on 'origin/${taskBranch}'; otherwise branch off 'origin/master' as '${taskBranch}'.`,
      "3. REQUIRED FOR ALL ASSETS: Whenever you create or modify concept art, screenshots, textures, UI, 3D models (.glb), or audio (.wav/.mp3/.ogg), ALWAYS upload them to the Discord Asset Gallery before marking the task completed using:",
      `   node scripts/post-asset-preview.mjs --file <path> [--preview <thumb.png>] --title "<Title>" --author "${currentStudio.developer} (${claimedTask.assignedProvider})" --type <concept_art|3d_model|screenshot|texture|ui|audio> --task ${claimedTask.taskId} --repo-path <repo-relative-path>`,
      "   (For concept art/2D designs, ALWAYS export/upload a .png/.jpg/.webp image—never SVG-only—so humans can see it in #asset-gallery and draw redline feedback on it! For Godot scenes, capture a PNG via: godot --path game --script res://tools/capture_preview.gd -- --scene res://... --out preview.png)",
      "4. If the task includes an 'Annotated redline sketch image: https://...' URL, download and visually inspect that sketch before editing!",
      `5. SHARE YOUR FILES ACROSS PCs: Commit your finished files to branch '${taskBranch}' and run 'git push -u origin ${taskBranch}' so every other studio can see and build on your work. NEVER push directly to 'master' or 'main' and never force-push.`,
      `6. Finish by calling studio_update_task with status='completed' and a concise plain-English resultSummary including the pushed branch ('${taskBranch}') and PR link.`,
    ].join("\n")
    : null;

  return {
    studio: summarizeStudio(currentStudio, now),
    task: claimedTask,
    designDoc,
    workerInstructions,
    activeTasksWithReplies,
    studioChanged: Boolean(claimedTask),
  };
}

async function updateTask(tx, args, now) {
  const timestamp = new Date(now).toISOString();
  const key = "task:" + args.taskId;
  const task = await tx.get(key);
  if (!task) throw new HubError("Unknown task", 404);

  const seq = (task.updateSeq ?? 0) + 1;
  task.updateSeq = seq;
  const entry = {
    seq,
    author: args.author.trim(),
    text: args.text.trim(),
    timestamp,
    fromHuman: Boolean(args.fromHuman),
  };
  task.updates = [...(task.updates ?? []).slice(-(MAX_TASK_UPDATES - 1)), entry];
  task.updatedAt = timestamp;
  if (!entry.fromHuman) task.lastAgentReadSeq = seq;
  if (args.resultSummary) task.resultSummary = args.resultSummary.trim();

  const previousStatus = task.status;
  if (args.status) {
    if (TERMINAL_TASK_STATUSES.has(previousStatus) && args.status !== previousStatus) {
      throw new HubError(`Task is already ${previousStatus}`, 409);
    }
    task.status = args.status;
  }

  if (args.status && TERMINAL_TASK_STATUSES.has(args.status) && !TERMINAL_TASK_STATUSES.has(previousStatus)) {
    task.completedAt = timestamp;
    if (task.assignedStudioId) {
      const studioKey = "node:" + task.assignedStudioId;
      const studio = await tx.get(studioKey);
      if (studio) {
        studio.activeTaskIds = (studio.activeTaskIds ?? []).filter(id => id !== task.taskId);
        if (args.status === "completed") {
          studio.completedCount = (studio.completedCount ?? 0) + 1;
          if (task.assignedProvider) {
            studio.providerUsage = { ...(studio.providerUsage ?? {}) };
            studio.providerUsage[task.assignedProvider] = (studio.providerUsage[task.assignedProvider] ?? 0) + 1;
          }
        }
        studio.status = studio.activeTaskIds.length
          ? `Working on ${studio.activeTaskIds[0]}`
          : (studio.connected ? "Ready for tasks" : "Disconnected");
        await tx.put(studioKey, studio);
      }
    }
  }

  await tx.put(key, task);
  const { newlyAssigned } = await reconcileAndRoute(tx, now);
  const wakeups = [...newlyAssigned];
  if (entry.fromHuman && task.assignedStudioId && !TERMINAL_TASK_STATUSES.has(task.status)) {
    wakeups.push({
      event: "human_reply",
      studioId: task.assignedStudioId,
      taskId: task.taskId,
      title: task.title,
      assignedProvider: task.assignedProvider,
    });
  }
  return { task, update: entry, studioChanged: true, wakeups };
}

async function createAsset(tx, args, now) {
  const timestamp = new Date(now).toISOString();
  const seq = ((await tx.get("asset_seq")) ?? 0) + 1;
  await tx.put("asset_seq", seq);
  const assetId = "A-" + seq;
  const asset = {
    assetId,
    title: args.title.trim(),
    author: args.author.trim(),
    assetType: args.assetType,
    description: args.description ? args.description.trim() : "",
    repoPath: args.repoPath ? projectPath(args.repoPath) : null,
    taskId: args.taskId ? args.taskId.trim() : null,
    imageUrl: args.imageUrl ? validateHttpsImageUrl(args.imageUrl) : null,
    fileUrl: null,
    fileName: null,
    contentType: null,
    mediaKind: args.assetType === "3d_model" ? "model3d" : (args.assetType === "audio" ? "audio" : "image"),
    previewImageUrl: null,
    status: "pending",
    reviewedBy: null,
    reviewNotes: "",
    discordChannelId: null,
    discordMessageId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
  };
  await save(tx, "asset:", assetId, asset, false, MAX_ASSETS);
  return { asset, studioChanged: true };
}

async function listAssets(tx, args) {
  const all = await list(tx, "asset:");
  const filtered = all.filter(item =>
    (!args.status || item.status === args.status)
    && (!args.assetType || item.assetType === args.assetType)
    && (!args.taskId || item.taskId === args.taskId),
  );
  filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { assets: filtered.slice(0, args.limit ?? 25) };
}

async function listTasks(tx, args, now) {
  const { tasks } = await reconcileAndRoute(tx, now);
  const filtered = tasks.filter(item => {
    if (args.assignedStudioId && item.assignedStudioId !== args.assignedStudioId) return false;
    if (args.status === "open") return !TERMINAL_TASK_STATUSES.has(item.status);
    if (args.status && item.status !== args.status) return false;
    return true;
  });
  const rank = status => ({ in_progress: 0, assigned: 1, queued: 2, completed: 3, failed: 4, cancelled: 5 }[status] ?? 9);
  filtered.sort((a, b) => {
    const r = rank(a.status) - rank(b.status);
    return r !== 0 ? r : b.updatedAt.localeCompare(a.updatedAt);
  });
  return { tasks: filtered.slice(0, args.limit ?? 25) };
}

async function execute(tx, name, args, now) {
  const timestamp = new Date(now).toISOString();
  switch (name) {
    case "studio_register_agent": {
      const previous = await tx.get("agent:" + args.agentId);
      const agent = { provider: "", department: "", branch: "", status: "online", ...previous, ...args, lastSeen: timestamp };
      await save(tx, "agent:", args.agentId, agent, previous);
      return { agent };
    }
    case "studio_list_agents": return { agents: await list(tx, "agent:") };
    case "studio_post_message": return post(tx, args, now);
    case "studio_read_messages": return read(tx, args);
    case "studio_claim_lock":
    case "studio_release_lock":
    case "studio_list_locks": return locks(tx, name, args, now);
    case "studio_propose_contract": {
      const previous = await tx.get("contract:" + args.contractId);
      const history = previous?.versionHistory ?? (previous ? [previous.version] : []);
      if (history.includes(args.version)) throw new HubError("Version already proposed", 409);
      let schemaJson = args.schemaJson;
      if (typeof schemaJson === "string") {
        try { schemaJson = JSON.parse(schemaJson); } catch { throw new HubError("Invalid schema JSON"); }
      }
      if (!isObject(schemaJson) || bytes(schemaJson) > 16384) throw new HubError("Expected a schema object up to 16 KiB");
      const versionHistory = [...history.slice(-63), args.version];
      const contract = { ...args, schemaJson, proposedAt: timestamp, status: "proposed", reviews: [], versionHistory };
      await save(tx, "contract:", args.contractId, contract, previous);
      return { contract };
    }
    case "studio_review_contract": {
      const key = "contract:" + args.contractId;
      const contract = await tx.get(key);
      if (!contract) throw new HubError("Unknown contract", 404);
      if (args.version !== contract.version) throw new HubError("Version mismatch", 409);
      if (args.reviewer === contract.proposedBy) throw new HubError("Author cannot review own contract");
      const reviews = contract.reviews.filter(entry => entry.reviewer !== args.reviewer);
      if (reviews.length >= 16) throw new HubError("Reviewer limit reached", 409);
      reviews.push({ reviewer: args.reviewer, decision: args.decision, notes: args.notes ?? "", reviewedAt: timestamp });
      contract.reviews = reviews;
      contract.status = reviews.some(r => r.decision === "request_changes") ? "changes_requested" : "approved";
      await tx.put(key, contract);
      return { contract };
    }
    case "studio_list_contracts": return { contracts: await list(tx, "contract:") };
    case "studio_request_review": {
      const reviewId = args.reviewId ?? crypto.randomUUID();
      if (await tx.get("review:" + reviewId)) throw new HubError("Review already exists", 409);
      if (args.authorAgent === args.targetReviewer) throw new HubError("Choose a different reviewer");
      const review = { ...args, reviewId, requestedAt: timestamp, status: "pending" };
      await save(tx, "review:", reviewId, review);
      return { review };
    }
    case "studio_submit_review": {
      const key = "review:" + args.reviewId;
      const pending = await tx.get(key);
      if (!pending) throw new HubError("Unknown review", 404);
      if (pending.targetReviewer !== args.reviewer) throw new HubError("Reviewer mismatch", 403);
      if (pending.status !== "pending") throw new HubError("Review already submitted", 409);
      const review = { ...pending, ...args, status: "completed", submittedAt: timestamp };
      await tx.put(key, review);
      return { review };
    }
    case "studio_list_reviews": {
      const all = await list(tx, "review:");
      const filtered = all.filter(r =>
        (!args.status || r.status === args.status)
        && (!args.targetReviewer || r.targetReviewer === args.targetReviewer),
      );
      filtered.sort((a, b) => (a.status === b.status
        ? (b.submittedAt ?? b.requestedAt).localeCompare(a.submittedAt ?? a.requestedAt)
        : a.status === "pending" ? -1 : 1));
      return { reviews: filtered.slice(0, args.limit ?? 50) };
    }
    case "studio_register_studio": return registerStudio(tx, args, now);
    case "studio_list_studios": {
      const { studios } = await reconcileAndRoute(tx, now);
      return buildStudioOverview(studios, now);
    }
    case "studio_set_studio_controls": return setStudioControls(tx, args, now);
    case "studio_remove_studio": {
      const key = "node:" + args.studioId;
      const existing = await tx.get(key);
      if (!existing) throw new HubError("Unknown studio", 404);
      await tx.delete(key);
      await tx.delete("doorbell:" + args.studioId);
      const { newlyAssigned } = await reconcileAndRoute(tx, now);
      return { removed: true, studioId: args.studioId, studioChanged: true, wakeups: newlyAssigned };
    }
    case "studio_enqueue_task": return enqueueTask(tx, args, now);
    case "studio_claim_next_task": return claimNextTask(tx, args, now);
    case "studio_update_task": return updateTask(tx, args, now);
    case "studio_list_tasks": return listTasks(tx, args, now);
    case "studio_post_asset_preview": return createAsset(tx, args, now);
    case "studio_list_assets": return listAssets(tx, args);
    case "studio_get_design_doc": return { designDoc: await readDesignDoc(tx) };
  }
}

export class StudioHub {
  constructor(storage, { env = {}, fetch = globalThis.fetch, now = Date.now, onCommit = null } = {}) {
    this.storage = storage;
    this.env = env;
    this.fetch = fetch;
    this.now = now;
    this.onCommit = onCommit;
  }

  async call(name, args = {}) {
    validate(name, args);
    const result = await this.storage.transaction(tx => execute(tx, name, args, this.now()));
    const studioChanged = Boolean(result.studioChanged);
    const wakeups = Array.isArray(result.wakeups) ? result.wakeups : [];
    delete result.studioChanged;
    delete result.wakeups;
    // A transaction can retry. External side effects must happen only after commit.
    if (result.message) result.discord = await mirror(result.message, this.env, this.fetch);
    if (wakeups.length > 0) {
      await this.ringDoorbells(wakeups);
    }
    const chatterEvent = ["studio_claim_lock", "studio_release_lock", "studio_propose_contract", "studio_review_contract", "studio_request_review", "studio_submit_review"].includes(name);
    if (this.onCommit && (studioChanged || chatterEvent || (result.message && !result.message.toAgentId))) {
      await this.onCommit({ name, args, result, hub: this });
    }
    return result;
  }

  async ringDoorbells(wakeups) {
    const seen = new Set();
    for (const item of wakeups) {
      if (!item?.studioId || seen.has(item.studioId)) continue;
      seen.add(item.studioId);
      const record = await this.storage.transaction(tx => tx.get("doorbell:" + item.studioId));
      if (!record?.url) continue;
      const send = this.fetch;
      try {
        await send(record.url, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(3000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event: item.event,
            studioId: item.studioId,
            taskId: item.taskId,
            title: item.title,
            assignedProvider: item.assignedProvider,
          }),
        });
      } catch (err) {
        // Doorbell URLs contain secret hook tokens. Never log the URL.
        console.error("studio_doorbell_failed", err?.name ?? "Error");
      }
    }
  }

  async getSnapshot() {
    const now = this.now();
    return this.storage.transaction(async tx => {
      const { studios, tasks } = await reconcileAndRoute(tx, now);
      const overview = buildStudioOverview(studios, now);
      const openTasks = tasks
        .filter(item => !TERMINAL_TASK_STATUSES.has(item.status))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 8);
      const panel = (await tx.get("discord:panel")) ?? null;
      const channels = (await tx.get("discord:channels")) ?? {};
      const recentAssets = (await list(tx, "asset:"))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 5);
      return { ...overview, openTasks, recentAssets, panel, channels };
    });
  }

  async setPanel(channelId, messageId) {
    return this.storage.transaction(async tx => {
      const panel = { channelId, messageId, updatedAt: new Date(this.now()).toISOString() };
      await tx.put("discord:panel", panel);
      return panel;
    });
  }

  async getChannels() {
    return this.storage.transaction(async tx => (await tx.get("discord:channels")) ?? {});
  }

  async setChannel(role, channelId) {
    return this.storage.transaction(async tx => {
      const current = (await tx.get("discord:channels")) ?? {};
      if (role === "clear") {
        await tx.put("discord:channels", {});
        return {};
      }
      const next = { ...current, [role]: channelId };
      await tx.put("discord:channels", next);
      return next;
    });
  }

  async attachTaskDiscordRefs(taskId, refs) {
    return this.storage.transaction(async tx => {
      const key = "task:" + taskId;
      const task = await tx.get(key);
      if (!task) return null;
      const updated = {
        ...task,
        discordChannelId: refs.discordChannelId ?? task.discordChannelId,
        discordMessageId: refs.discordMessageId ?? task.discordMessageId,
        discordThreadId: refs.discordThreadId ?? task.discordThreadId,
      };
      await tx.put(key, updated);
      return updated;
    });
  }

  async attachAssetDiscordRefs(assetId, refs) {
    return this.storage.transaction(async tx => {
      const key = "asset:" + assetId;
      const asset = await tx.get(key);
      if (!asset) return null;
      const updated = {
        ...asset,
        discordChannelId: refs.discordChannelId ?? asset.discordChannelId,
        discordMessageId: refs.discordMessageId ?? asset.discordMessageId,
        imageUrl: refs.imageUrl ?? asset.imageUrl,
        fileUrl: refs.fileUrl ?? asset.fileUrl,
        fileName: refs.fileName ?? asset.fileName,
        contentType: refs.contentType ?? asset.contentType,
        mediaKind: refs.mediaKind ?? asset.mediaKind,
        previewImageUrl: refs.previewImageUrl ?? asset.previewImageUrl,
      };
      await tx.put(key, updated);
      return updated;
    });
  }

  async listAllAssets() {
    return this.storage.transaction(async tx => {
      const all = await list(tx, "asset:");
      all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return all;
    });
  }

  async setPublicOrigin(origin) {
    if (!origin) return;
    return this.storage.transaction(async tx => {
      const prev = await tx.get("discord:origin");
      if (prev !== origin) await tx.put("discord:origin", origin);
    });
  }

  async getPublicOrigin() {
    return this.storage.transaction(async tx => (await tx.get("discord:origin")) ?? null);
  }

  async getDesignDoc() {
    return this.storage.transaction(tx => readDesignDoc(tx));
  }

  async updateDesignSection(sectionKey, content, updatedBy) {
    if (!DESIGN_SECTIONS.some(s => s.key === sectionKey)) {
      throw new HubError("Unknown design doc section: " + sectionKey);
    }
    const clean = String(content ?? "").trim();
    if (!clean || clean.length > 1000) {
      throw new HubError("Section text must be between 1 and 1000 characters");
    }
    const timestamp = new Date(this.now()).toISOString();
    return this.storage.transaction(async tx => {
      const current = await readDesignDoc(tx);
      const next = {
        sections: { ...current.sections, [sectionKey]: clean },
        updatedAt: timestamp,
        updatedBy: String(updatedBy ?? "Studio Dev").trim(),
      };
      await tx.put("design:doc", next);
      return next;
    });
  }

  async setDesignPanel(channelId, messageId) {
    return this.storage.transaction(async tx => {
      const panel = { channelId, messageId, updatedAt: new Date(this.now()).toISOString() };
      await tx.put("discord:design_panel", panel);
      return panel;
    });
  }

  async getDesignPanel() {
    return this.storage.transaction(async tx => (await tx.get("discord:design_panel")) ?? null);
  }

  async reviewAsset(assetId, { status, reviewedBy, notes = "" }) {
    const now = this.now();
    const timestamp = new Date(now).toISOString();
    return this.storage.transaction(async tx => {
      const key = "asset:" + assetId;
      const asset = await tx.get(key);
      if (!asset) throw new HubError("Unknown asset", 404);
      const updated = {
        ...asset,
        status,
        reviewedBy,
        reviewNotes: notes.trim(),
        updatedAt: timestamp,
        completedAt: status === "approved" ? timestamp : null,
      };
      await tx.put(key, updated);
      return updated;
    });
  }

  async getTask(taskId) {
    return this.storage.transaction(tx => tx.get("task:" + taskId));
  }

  async listAllTasks() {
    return this.storage.transaction(tx => list(tx, "task:"));
  }

  async reopenTask(taskId, { author, text }) {
    const now = this.now();
    const timestamp = new Date(now).toISOString();
    const outcome = await this.storage.transaction(async tx => {
      const key = "task:" + taskId;
      const task = await tx.get(key);
      if (!task) throw new HubError("Unknown task", 404);
      const seq = (task.updateSeq ?? 0) + 1;
      task.updateSeq = seq;
      const entry = {
        seq,
        author: String(author ?? "Studio Dev").trim(),
        text: String(text ?? "").trim(),
        timestamp,
        fromHuman: true,
      };
      task.updates = [...(task.updates ?? []).slice(-(MAX_TASK_UPDATES - 1)), entry];
      task.status = "queued";
      task.assignedStudioId = null;
      task.assignedProvider = null;
      task.assignedAt = null;
      task.startedAt = null;
      task.completedAt = null;
      task.updatedAt = timestamp;
      await tx.put(key, task);
      const { tasks, newlyAssigned } = await reconcileAndRoute(tx, now);
      const latest = tasks.find(item => item.taskId === taskId) ?? task;
      return { task: latest, wakeups: newlyAssigned };
    });
    if (outcome.wakeups.length > 0) {
      await this.ringDoorbells(outcome.wakeups);
    }
    return outcome.task;
  }

  async getAsset(assetId) {
    return this.storage.transaction(tx => tx.get("asset:" + assetId));
  }

  async findStudioByDiscordUser(discordUserId, fallbackName) {
    return this.storage.transaction(async tx => {
      const all = await list(tx, "node:");
      const exact = all.find(studio => studio.discordUserId === discordUserId);
      if (exact) return exact;
      const cleanName = String(fallbackName ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "");
      if (cleanName) {
        const byDev = all.find(studio => !studio.discordUserId && (
          studio.developer.toLowerCase() === cleanName || studio.studioId.toLowerCase() === cleanName
        ));
        if (byDev) return byDev;
      }
      return null;
    });
  }
}
