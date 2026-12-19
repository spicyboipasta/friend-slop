import { createHash, timingSafeEqual } from "node:crypto";
import {
  inferMediaKind,
  renderAssetViewerHtml,
  renderGalleryHtml,
  verifyViewerSignature,
} from "./asset-viewer.js";
import {
  applyAssetApproval,
  applyAssetRevision,
  handleDiscordInteraction,
  publishAssetPreview,
  renderDesignDocPayload,
  renderPanelPayload,
  syncDiscordAfterCommit,
} from "./discord-bot.js";
import { HubError, StudioHub } from "./hub-core.js";
import { handleMcp, json, PROTOCOL, readJson, SERVER } from "./mcp-handler.js";

const digest = value => createHash("sha256").update(value).digest();
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_MARKUP_BYTES = 6 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["model/gltf-binary", "glb"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/x-wav", "wav"],
  ["audio/ogg", "ogg"],
]);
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
    description: "Friend Slop studio coordination via MCP Streamable HTTP, two-way Discord Control Panel, and Interactive Asset Viewer",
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
      { id: "dispatch", name: "Fair task dispatch", description: "Two-way Discord control panel, provider toggles, auto-threads, and interactive 3D/art/audio viewer", tags: ["discord", "tasks", "assets"] },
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
    if (url.pathname === "/discord/interactions" || url.pathname === "/viewer" || url.pathname.startsWith("/viewer/")) {
      try {
        const stub = env.STUDIO_HUB.get(env.STUDIO_HUB.idFromName("studio"));
        return await stub.fetch(request);
      } catch (err) {
        console.error("worker_public_dispatch_failed", err?.name ?? "Error");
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
  ["/api/v1/design-doc", { GET: "studio_get_design_doc" }],
]);

function detectMime(file) {
  const declared = String(file.type ?? "").split(";")[0].trim().toLowerCase();
  if (ALLOWED_UPLOAD_TYPES.has(declared)) return declared;
  const name = String(file.name ?? "").toLowerCase();
  if (name.endsWith(".glb")) return "model/gltf-binary";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".mp3")) return "audio/mpeg";
  if (name.endsWith(".wav")) return "audio/wav";
  if (name.endsWith(".ogg")) return "audio/ogg";
  return "";
}

async function handleAssetUpload(request, hub, env, origin) {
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
  const mime = detectMime(file);
  const ext = ALLOWED_UPLOAD_TYPES.get(mime);
  if (!ext) {
    return json({ error: "Unsupported file type (use .png, .jpg, .webp, .glb, .mp3, .wav, or .ogg)" }, 415);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
    return json({ error: "File must be between 1 byte and 10 MiB" }, 413);
  }

  let previewUpload = null;
  const previewFile = form.get("preview");
  if (previewFile && typeof previewFile.arrayBuffer === "function") {
    const prevMime = detectMime(previewFile);
    const prevExt = ALLOWED_IMAGE_TYPES.get(prevMime);
    if (prevExt) {
      const prevBytes = new Uint8Array(await previewFile.arrayBuffer());
      if (prevBytes.byteLength > 0 && prevBytes.byteLength <= MAX_MARKUP_BYTES) {
        previewUpload = { contentType: prevMime, ext: prevExt, bytes: prevBytes };
      }
    }
  }

  const inferredType = mime === "model/gltf-binary"
    ? "3d_model"
    : (mime.startsWith("audio/") ? "audio" : "screenshot");
  const args = {
    title: String(form.get("title") ?? ""),
    author: String(form.get("author") ?? ""),
    assetType: String(form.get("assetType") || inferredType),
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

  await hub.setPublicOrigin(origin);
  const filename = `${created.asset.assetId.toLowerCase()}.${ext}`;
  const preview = previewUpload
    ? { filename: `${created.asset.assetId.toLowerCase()}-thumb.${previewUpload.ext}`, contentType: previewUpload.contentType, bytes: previewUpload.bytes }
    : null;

  const discord = await publishAssetPreview(
    created.asset,
    hub,
    env,
    hub.fetch,
    { filename, contentType: mime, bytes },
    { origin, previewUpload: preview },
  );
  const latest = (await hub.getAsset(created.asset.assetId)) ?? created.asset;
  return json({ asset: latest, discord });
}

async function handleDiscordSetup(request, hub, env, origin) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  const body = await readJson(request);
  await hub.setPublicOrigin(origin);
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
  let designPanel = null;
  if (typeof body.designChannelId === "string" && body.designChannelId.trim() && env.DISCORD_BOT_TOKEN) {
    const channelId = body.designChannelId.trim();
    const designDoc = await hub.getDesignDoc();
    const payload = renderDesignDocPayload(designDoc);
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
        designPanel = await hub.setDesignPanel(channelId, posted.id);
        await send(`https://discord.com/api/v10/channels/${channelId}/pins/${posted.id}`, {
          method: "PUT",
          redirect: "manual",
          headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}` },
        }).catch(() => {});
      }
    }
  }
  return json({ ok: true, channels: await hub.getChannels(), panel, designPanel });
}

async function streamAssetMedia(asset, variant, hub, env) {
  const send = hub.fetch;
  let targetUrl = variant === "preview" ? asset.previewImageUrl : (asset.fileUrl ?? asset.imageUrl);
  let fallbackMime = variant === "preview" ? "image/png" : (asset.contentType ?? "application/octet-stream");

  // Refresh Discord attachment URL on-demand so viewer links never expire!
  if (env.DISCORD_BOT_TOKEN && asset.discordChannelId && asset.discordMessageId) {
    try {
      const msgRes = await send(
        `https://discord.com/api/v10/channels/${asset.discordChannelId}/messages/${asset.discordMessageId}`,
        { method: "GET", redirect: "manual", headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}` } },
      );
      if (msgRes.ok) {
        const msg = await msgRes.json();
        const atts = msg?.attachments ?? [];
        const picked = variant === "preview" ? (atts[1] ?? atts[0]) : atts[0];
        const embedImgUrl = msg?.embeds?.[0]?.image?.url ?? null;
        if (picked?.url) {
          targetUrl = picked.url;
          if (picked.content_type) fallbackMime = picked.content_type;
        } else if (embedImgUrl) {
          targetUrl = embedImgUrl;
          fallbackMime = "image/png";
        }
      }
    } catch {}
  }

  if (!targetUrl) return json({ error: "Asset file not available" }, 404);
  const upstream = await send(targetUrl, { method: "GET", redirect: "follow" });
  if (!upstream.ok) return json({ error: "Unable to load asset file" }, 502);
  const contentType = upstream.headers.get("content-type") || fallbackMime;
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=120",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function handleViewer(request, url, hub, env) {
  const sig = url.searchParams.get("sig") ?? "";
  const origin = url.origin;
  await hub.setPublicOrigin(origin);

  // Full gallery page: GET /viewer?sig=...
  if (url.pathname === "/viewer" || url.pathname === "/viewer/") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    if (!verifyViewerSignature(env, "gallery", sig)) return new Response("Unauthorized viewer link", { status: 401 });
    const assets = await hub.listAllAssets();
    return new Response(renderGalleryHtml(assets, origin, env), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  // Media proxy: GET /viewer/media/<assetId>?sig=...
  const mediaMatch = /^\/viewer\/media\/([^/]+)$/.exec(url.pathname);
  if (mediaMatch) {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    const assetId = decodeURIComponent(mediaMatch[1]);
    if (!verifyViewerSignature(env, `asset:${assetId}`, sig)) return new Response("Unauthorized", { status: 401 });
    const asset = await hub.getAsset(assetId);
    if (!asset) return json({ error: "Unknown asset" }, 404);
    return streamAssetMedia(asset, url.searchParams.get("variant"), hub, env);
  }

  // Interactive API actions from the viewer: POST /viewer/api/(approve|revise|markup)/<assetId>?sig=...
  const apiMatch = /^\/viewer\/api\/(approve|revise|markup)\/([^/]+)$/.exec(url.pathname);
  if (apiMatch) {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
    const action = apiMatch[1];
    const assetId = decodeURIComponent(apiMatch[2]);
    if (!verifyViewerSignature(env, `asset:${assetId}`, sig)) return json({ error: "Unauthorized" }, 401);
    const asset = await hub.getAsset(assetId);
    if (!asset) return json({ error: "Unknown asset" }, 404);

    if (action === "approve") {
      const body = await readJson(request);
      const reviewer = String(body.reviewer ?? "Studio Dev").trim().slice(0, 64) || "Studio Dev";
      const { asset: updated } = await applyAssetApproval(assetId, reviewer, hub, env, hub.fetch, { origin });
      return json({ ok: true, asset: updated });
    }

    if (action === "revise") {
      const body = await readJson(request);
      const reviewer = String(body.reviewer ?? "Studio Dev").trim().slice(0, 64) || "Studio Dev";
      const notes = String(body.notes ?? "").trim().slice(0, 1500);
      if (!notes) return json({ error: "Missing revision notes" }, 400);
      const outcome = await applyAssetRevision(assetId, { reviewer, notes, origin }, hub, env, hub.fetch);
      return json({
        ok: true,
        taskId: outcome.task.taskId,
        message: `Sent changes to ${outcome.task.taskId} & rang the studio doorbell!`,
      });
    }

    if (action === "markup") {
      const contentType = request.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
        return json({ error: "Expected multipart/form-data" }, 415);
      }
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file.arrayBuffer !== "function") return json({ error: "Missing sketch image" }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_MARKUP_BYTES) {
        return json({ error: "Markup image must be under 6 MiB" }, 413);
      }
      const reviewer = String(form.get("reviewer") ?? "Studio Dev").trim().slice(0, 64) || "Studio Dev";
      const notes = String(form.get("notes") ?? "").trim().slice(0, 1500) || "See attached redline sketch markup.";
      const outcome = await applyAssetRevision(assetId, {
        reviewer,
        notes,
        origin,
        markupUpload: {
          filename: `${assetId.toLowerCase()}-markup.png`,
          contentType: "image/png",
          bytes,
        },
      }, hub, env, hub.fetch);
      return json({
        ok: true,
        taskId: outcome.task.taskId,
        markupUrl: outcome.markupUrl,
        message: `Redline sketch posted to Discord & sent to ${outcome.task.taskId}!`,
      });
    }
  }

  // Single-asset interactive viewer: GET /viewer/<assetId>?sig=...
  const assetMatch = /^\/viewer\/([^/]+)$/.exec(url.pathname);
  if (assetMatch) {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
    const assetId = decodeURIComponent(assetMatch[1]);
    if (!verifyViewerSignature(env, `asset:${assetId}`, sig)) return new Response("Unauthorized viewer link", { status: 401 });
    const asset = await hub.getAsset(assetId);
    if (!asset) return new Response("Asset not found", { status: 404 });
    return new Response(renderAssetViewerHtml(asset, origin, env), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return json({ error: "Not found" }, 404);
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
    if (url.pathname === "/viewer" || url.pathname.startsWith("/viewer/")) {
      try {
        return await handleViewer(request, url, this.hub, this.env);
      } catch (err) {
        if (err instanceof HubError) return json(err.data, err.status);
        console.error("viewer_internal_error", err?.name ?? "Error");
        return json({ error: "Internal error" }, 500);
      }
    }
    if (url.pathname === "/mcp") return handleMcp(request, this.hub);
    if (url.pathname === "/api/v1/assets/upload") {
      try {
        return await handleAssetUpload(request, this.hub, this.env, url.origin);
      } catch (err) {
        console.error("asset_upload_internal_error", err?.name ?? "Error");
        return json({ error: "Internal error" }, 500);
      }
    }
    if (url.pathname === "/api/v1/discord/setup") {
      try {
        return await handleDiscordSetup(request, this.hub, this.env, url.origin);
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
