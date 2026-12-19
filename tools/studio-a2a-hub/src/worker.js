import { createHash, timingSafeEqual } from "node:crypto";
import { handleDiscordInteraction, publishAssetPreview, renderPanelPayload, syncDiscordAfterCommit } from "./discord-bot.js";
import { HubError, StudioHub } from "./hub-core.js";
import { handleMcp, json, PROTOCOL, readJson, SERVER } from "./mcp-handler.js";

const digest = value => createHash("sha256").update(value).digest();
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
]);

function authorized(request, env, url) {
  const secret = env.STUDIO_API_TOKEN;
  if (typeof secret !== "string" || !secret.trim()) {
    return env.ALLOW_INSECURE_LOCAL === "true" && loopback.has(url.hostname);
  }
  const match = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  return !!match && timingSafeEqual(digest(match[1]), digest(secret));
}

function agentCard(origin) {
  return {
    ...SERVER,
    description: "Friend Slop studio coordination via MCP Streamable HTTP and two-way Discord Control Panel",
    url: origin + "/mcp",
    preferredTransport: "MCP",
    protocolVersion: PROTOCOL,
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    security: [{ bearer: [] }],
    skills: [
      { id: "messaging", name: "Studio chat", description: "Presence, channels and direct messages", tags: ["agents", "chat"] },
      { id: "locks", name: "File leases", description: "Coordinate Godot scene edits", tags: ["godot"] },
      { id: "reviews", name: "Review", description: "Negotiate contracts and request peer review", tags: ["contracts", "reviews"] },
      { id: "dispatch", name: "Fair task dispatch", description: "Two-way Discord control panel, provider toggles, auto-threads, and visual asset gallery", tags: ["discord", "tasks", "assets"] },
    ],
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET") {
      if (url.pathname === "/health") return json({ ok: true, ...SERVER });
      if (url.pathname === "/.well-known/agent.json") return json(agentCard(url.origin));
    }
    if (url.pathname === "/discord/interactions") {
      try {
        const stub = env.STUDIO_HUB.get(env.STUDIO_HUB.idFromName("studio"));
        return await stub.fetch(request);
      } catch (err) {
        console.error("worker_discord_dispatch_failed", err?.name ?? "Error");
        return json({ error: "Studio unavailable" }, 503);
      }
    }
    if (url.pathname !== "/mcp" && !url.pathname.startsWith("/api/v1/")) return json({ error: "Not found" }, 404);
    if (!authorized(request, env, url)) {
      return json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": 'Bearer realm="studio"' });
    }
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== url.origin) return json({ error: "Forbidden origin" }, 403);
    try {
      // Every caller must reach the same authority, regardless of Worker location.
      const stub = env.STUDIO_HUB.get(env.STUDIO_HUB.idFromName("studio"));
      return await stub.fetch(request);
    } catch (err) {
      console.error("worker_do_dispatch_failed", err?.name ?? "Error");
      return json({ error: "Studio unavailable" }, 503);
    }
  },
};

const routes = new Map([
  ["/api/v1/messages", { GET: "studio_read_messages", POST: "studio_post_message" }],
  ["/api/v1/agents", { GET: "studio_list_agents", POST: "studio_register_agent" }],
  ["/api/v1/locks", { GET: "studio_list_locks", POST: "studio_claim_lock", DELETE: "studio_release_lock" }],
  ["/api/v1/studios", { GET: "studio_list_studios", POST: "studio_register_studio", PATCH: "studio_set_studio_controls", DELETE: "studio_remove_studio" }],
  ["/api/v1/tasks", { GET: "studio_list_tasks", POST: "studio_enqueue_task", PATCH: "studio_update_task" }],
  ["/api/v1/assets", { GET: "studio_list_assets", POST: "studio_post_asset_preview" }],
]);

async function handleAssetUpload(request, hub, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return json({ error: "Expected multipart/form-data" }, 415);
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Invalid multipart body" }, 400);
  }
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") {
    return json({ error: "Missing file field" }, 400);
  }
  const mime = (file.type || "").split(";")[0].trim().toLowerCase();
  const ext = ALLOWED_IMAGE_TYPES.get(mime);
  if (!ext) {
    return json({ error: "Unsupported image type (use image/png, image/jpeg, or image/webp)" }, 415);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
    return json({ error: "Image must be between 1 byte and 4 MiB" }, 413);
  }

  const args = {
    title: String(form.get("title") ?? ""),
    author: String(form.get("author") ?? ""),
    assetType: String(form.get("assetType") ?? "screenshot"),
  };
  for (const field of ["description", "repoPath", "taskId"]) {
    const raw = form.get(field);
    if (typeof raw === "string" && raw.trim()) args[field] = raw.trim();
  }

  let created;
  try {
    hub._suppressAssetAutoPublish = true;
    created = await hub.call("studio_post_asset_preview", args);
  } catch (err) {
    if (err instanceof HubError) return json(err.data, err.status);
    throw err;
  } finally {
    hub._suppressAssetAutoPublish = false;
  }

  const filename = `${created.asset.assetId.toLowerCase()}-preview.${ext}`;
  const discord = await publishAssetPreview(created.asset, hub, env, hub.fetch, {
    filename,
    contentType: mime,
    bytes,
  });
  const latest = (await hub.getAsset(created.asset.assetId)) ?? created.asset;
  return json({ asset: latest, discord });
}

async function handleDiscordSetup(request, hub, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  const body = await readJson(request);
  for (const role of ["tasks", "assets", "chatter"]) {
    if (typeof body[role] === "string" && body[role].trim()) {
      await hub.setChannel(role, body[role].trim());
    }
  }
  let panel = null;
  if (typeof body.controlChannelId === "string" && body.controlChannelId.trim() && env.DISCORD_BOT_TOKEN) {
    const channelId = body.controlChannelId.trim();
    const snapshot = await hub.getSnapshot();
    const payload = renderPanelPayload(snapshot);
    const send = hub.fetch;
    const res = await send(`https://discord.com/api/v10/channels/${channelId}/messages`, {
      method: "POST",
      redirect: "manual",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const posted = await res.json();
      if (posted?.id) {
        panel = await hub.setPanel(channelId, posted.id);
        await send(`https://discord.com/api/v10/channels/${channelId}/pins/${posted.id}`, {
          method: "PUT",
          redirect: "manual",
          headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}` },
        }).catch(() => {});
      }
    }
  }
  return json({ ok: true, channels: await hub.getChannels(), panel });
}

export class StudioHubDO {
  constructor(state, env) {
    this.env = env;
    this.hub = new StudioHub(state.storage, {
      env,
      onCommit: event => syncDiscordAfterCommit(event, env, this.hub.fetch),
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/discord/interactions") {
      return handleDiscordInteraction(request, this.hub, this.env, this.hub.fetch);
    }
    if (url.pathname === "/mcp") return handleMcp(request, this.hub);
    if (url.pathname === "/api/v1/assets/upload") {
      try {
        return await handleAssetUpload(request, this.hub, this.env);
      } catch (err) {
        console.error("asset_upload_internal_error", err?.name ?? "Error");
        return json({ error: "Internal error" }, 500);
      }
    }
    if (url.pathname === "/api/v1/discord/setup") {
      try {
        return await handleDiscordSetup(request, this.hub, this.env);
      } catch (err) {
        if (err instanceof HubError) return json(err.data, err.status);
        console.error("discord_setup_internal_error", err?.name ?? "Error");
        return json({ error: "Internal error" }, 500);
      }
    }
    const route = routes.get(url.pathname);
    if (!route) return json({ error: "Not found" }, 404);
    if (!Object.hasOwn(route, request.method)) {
      return json({ error: "Method not allowed" }, 405, { Allow: Object.keys(route).join(", ") });
    }
    try {
      const args = request.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(request);
      if (request.method === "GET" && "limit" in args) args.limit = Number(args.limit);
      return json(await this.hub.call(route[request.method], args));
    } catch (err) {
      if (err instanceof HubError) return json(err.data, err.status);
      console.error("rest_internal_error", err?.name ?? "Error");
      return json({ error: "Internal error" }, 500);
    }
  }
}
