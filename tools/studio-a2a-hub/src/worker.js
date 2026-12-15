import { createHash, timingSafeEqual } from "node:crypto";
import { HubError, StudioHub } from "./hub-core.js";
import { handleMcp, json, PROTOCOL, readJson, SERVER } from "./mcp-handler.js";

const digest = value => createHash("sha256").update(value).digest();
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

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
    description: "Friend Slop studio coordination via MCP Streamable HTTP",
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
]);

export class StudioHubDO {
  constructor(state, env) {
    this.hub = new StudioHub(state.storage, { env });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") return handleMcp(request, this.hub);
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
