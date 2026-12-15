export const HISTORY_LIMIT = 500;
const CHANNELS = ["general", "design", "architecture", "netcode", "assets", "reviews"];
const string = (maxLength = 128) => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const choice = (...values) => ({ type: "string", enum: values });
const number = (maximum, fallback) => ({ type: "integer", minimum: 1, maximum, default: fallback });
const strings = (maxItems, maxLength) => ({ type: "array", items: string(maxLength), maxItems });
const agentId = string();
const developer = string();
const channel = choice(...CHANNELS);
const path = { ...string(512), description: "Repo-relative path with forward slashes (e.g. game/scenes/main.tscn); never res://" };
const summary = string(2000);
const contractId = string();
const reviewId = string();
const reviewer = string();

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
  tool("post_message", "Post text to a channel (default general) or send a DM. Provide channel or toAgentId, never both. Only channel posts may reach Discord.", {
    agentId, developer, channel, toAgentId: agentId, threadId: string(), text: string(4000),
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

async function save(tx, prefix, id, record, exists) {
  if (!exists) {
    const rows = await tx.list({ prefix, limit: 100 });
    if (rows.size >= 100) {
      // Only rotate stale presence and finished reviews. Never evict an open request or contract.
      let oldest;
      for (const [key, row] of rows) {
        const time = row.lastSeen ?? row.submittedAt;
        if (time && (!oldest || time < oldest.time)) oldest = { key, time };
      }
      if (!oldest) throw new HubError("Collection full (100 records)", 409);
      await tx.delete(oldest.key);
    }
  }
  await tx.put(prefix + id, record);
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
  }
}

export class StudioHub {
  constructor(storage, { env = {}, fetch = globalThis.fetch, now = Date.now } = {}) {
    this.storage = storage;
    this.env = env;
    this.fetch = fetch;
    this.now = now;
  }

  async call(name, args = {}) {
    validate(name, args);
    const result = await this.storage.transaction(tx => execute(tx, name, args, this.now()));
    // A transaction can retry. External side effects must happen only after commit.
    if (result.message) result.discord = await mirror(result.message, this.env, this.fetch);
    return result;
  }
}
