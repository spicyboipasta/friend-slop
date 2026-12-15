import test from "node:test";
import assert from "node:assert/strict";
import worker, { StudioHubDO } from "../src/worker.js";
import { HISTORY_LIMIT, StudioHub } from "../src/hub-core.js";

// A serializable, copy-on-write subset of DurableObjectStorage.
class Storage {
  rows = new Map();
  tail = Promise.resolve();

  transaction(fn) {
    const run = this.tail.then(async () => {
      const rows = new Map(this.rows);
      const result = await fn({
        get: async key => structuredClone(rows.get(key)),
        put: async (key, value) => rows.set(key, structuredClone(value)),
        delete: async key => rows.delete(key),
        list: async ({ prefix, reverse, limit }) => {
          const keys = [...rows.keys()].filter(key => key.startsWith(prefix)).sort();
          if (reverse) keys.reverse();
          return new Map(keys.slice(0, limit).map(key => [key, structuredClone(rows.get(key))]));
        },
      });
      this.rows = rows;
      return result;
    });
    this.tail = run.catch(() => {});
    return run;
  }
}

const agent = { agentId: "dev-codex", developer: "dev", provider: "codex", department: "engine", branch: "feature", status: "busy" };
const claim = { path: "game/scenes/main.tscn", agentId: agent.agentId, developer: "dev", reason: "lighting" };
const post = { agentId: agent.agentId, text: "Ready" };
const review = { branchOrRef: "feature", files: ["game/scenes/main.tscn"], summary: "lighting", authorAgent: agent.agentId, targetReviewer: "peer-claude" };
const proposal = { contractId: "player", version: "1", summary: "speed", schemaJson: '{"type":"object"}', proposedBy: agent.agentId };
const origin = "https://studio.example";
const rpcMessage = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });

function fixture(vars = {}, send = async () => { throw new Error("Unexpected network"); }) {
  let time = Date.parse("2026-07-01T00:00:00Z");
  const storage = new Storage();
  const env = { STUDIO_API_TOKEN: "secret", ...vars };
  const instance = new StudioHubDO({ storage }, env);
  instance.hub = new StudioHub(storage, { env, fetch: send, now: () => time });
  env.STUDIO_HUB = { idFromName: name => name, get(id) { assert.equal(id, "studio"); return instance; } };

  function request(path, { token = "secret", method = "GET", body, headers, base = origin } = {}) {
    return worker.fetch(new Request(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }), env);
  }
  const rpc = body => request("/mcp", { method: "POST", body });
  async function call(name, args, expectedError = false) {
    const res = await rpc(rpcMessage("tools/call", { name: "studio_" + name, arguments: args }));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.id, 1);
    assert.equal(data.jsonrpc, "2.0");
    assert.equal(data.error, undefined);
    const { result } = data;
    assert.equal(result.isError, expectedError, JSON.stringify(result));
    assert.equal(result.content[0].type, "text");
    return JSON.parse(result.content[0].text);
  }
  return { request, rpc, call, storage, advance: ms => { time += ms; } };
}

test("health and discovery are public and disclose no secrets", async () => {
  const { request } = fixture({ DISCORD_WEBHOOK_URL: "secret-hook" });
  assert.equal((await (await request("/health", { token: null })).json()).ok, true);
  const card = await (await request("/.well-known/agent.json", { token: null })).json();
  assert.equal(card.url, origin + "/mcp");
  assert.equal(card.securitySchemes.bearer.scheme, "bearer");
  assert.ok(card.skills.length);
  assert.doesNotMatch(JSON.stringify(card), /secret/);
  assert.equal((await request("/unknown")).status, 404);
});

test("MCP and REST fail closed and accept only the correct bearer token", async () => {
  for (const path of ["/mcp", "/api/v1/agents", "/api/v1/unknown"]) {
    const { request } = fixture();
    for (const token of [null, "bad", "secreT", "secret-extra"]) {
      const response = await request(path, { token });
      assert.equal(response.status, 401);
      assert.match(response.headers.get("www-authenticate"), /Bearer/);
    }
    for (const secret of [undefined, "", "   "]) {
      assert.equal((await fixture({ STUDIO_API_TOKEN: secret }).request(path)).status, 401);
    }
    assert.equal((await request(path, { headers: { Authorization: "Basic secret" } })).status, 401);
    assert.equal((await request(path, { headers: { Origin: "https://wrong.example" } })).status, 403);
  }
  const { request } = fixture();
  assert.equal((await request("/api/v1/agents", { headers: { Origin: origin } })).status, 200);
  const response = await request("/mcp");
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("insecure development requires explicit opt-in, loopback and no configured token", async () => {
  const path = "/api/v1/locks";
  const opts = { token: null, base: "http://127.0.0.1:8787" };
  const vars = { STUDIO_API_TOKEN: undefined, ALLOW_INSECURE_LOCAL: "true" };
  assert.equal((await fixture(vars).request(path, opts)).status, 200);
  assert.equal((await fixture(vars).request(path)).status, 401);
  assert.equal((await fixture({ ALLOW_INSECURE_LOCAL: "true" }).request(path, opts)).status, 401);
  assert.equal((await fixture({ STUDIO_API_TOKEN: undefined }).request(path, opts)).status, 401);
});

test("MCP negotiation, initialized, ping, response handling and tool schemas", async () => {
  const { rpc } = fixture();
  const init = await (await rpc(rpcMessage("initialize", { protocolVersion: "2025-03-26" }, "init"))).json();
  assert.equal(init.id, "init");
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.serverInfo.name, "studio-a2a-hub");
  const notification = { jsonrpc: "2.0", method: "notifications/initialized" };
  const accepted = await rpc(notification);
  assert.equal(accepted.status, 202);
  assert.equal(await accepted.text(), "");
  assert.equal((await rpc({ jsonrpc: "2.0", id: 0, result: {} })).status, 202);
  const [ping, list] = await (await rpc([notification, rpcMessage("ping", {}, 0), rpcMessage("tools/list")])).json();
  assert.deepEqual(ping, { jsonrpc: "2.0", id: 0, result: {} });
  assert.equal(new Set(list.result.tools.map(t => t.name)).size, 13);
  for (const { name, description, inputSchema } of list.result.tools) {
    assert.match(name, /^studio_/);
    assert.ok(description);
    assert.equal(inputSchema.type, "object");
    assert.equal(inputSchema.additionalProperties, false);
    assert.equal(inputSchema.not, undefined);
    for (const key of inputSchema.required) assert.ok(inputSchema.properties[key]);
  }
});

test("protocol errors, content type, batch and body limits", async () => {
  const { rpc, request } = fixture();
  for (const [body, code, expectedId] of [
    ["{", -32700, null], [[], -32600, null], [{ id: 5 }, -32600, 5], [rpcMessage("bad"), -32601, 1],
    [rpcMessage("tools/call", { name: "bad" }), -32602, 1],
    [rpcMessage("tools/call", { name: "studio_list_agents", arguments: null }), -32602, 1],
  ]) {
    const reply = await (await rpc(body)).json();
    assert.equal(reply.error.code, code);
    assert.equal(reply.id, expectedId);
  }
  assert.equal((await rpc("x".repeat(65537))).status, 413);
  assert.equal((await rpc(Array(17).fill(rpcMessage("ping")))).status, 413);
  assert.equal((await request("/mcp", { method: "POST", body: "{}", headers: { "Content-Type": "text/plain" } })).status, 415);
});

test("heartbeats retain metadata and advance lastSeen", async () => {
  const { call, advance } = fixture();
  const first = (await call("register_agent", agent)).agent;
  advance(1234);
  const args = { agentId: agent.agentId, developer: agent.developer, status: "idle" };
  const updated = (await call("register_agent", args)).agent;
  assert.deepEqual(updated, { ...agent, status: "idle", lastSeen: "2026-07-01T00:00:01.234Z" });
  assert.ok(first.lastSeen < updated.lastSeen);
  assert.deepEqual(await call("list_agents"), { agents: [updated] });
});

test("channel history excludes DMs, respects limits and has an exclusive, collision-free cursor", async () => {
  const { call } = fixture();
  const a = await call("post_message", post);
  assert.equal(a.message.channel, "general");
  assert.equal(a.discord, "skipped");
  const b = await call("post_message", { ...post, channel: "netcode", text: "second" });
  const dm = await call("post_message", { ...post, toAgentId: "peer" });
  const c = await call("post_message", { ...post, channel: "netcode", text: "third" });
  const messages = async args => (await call("read_messages", args)).messages;
  assert.deepEqual(await messages(), [a.message, b.message, c.message]);
  assert.deepEqual(await messages({ channel: "netcode" }), [b.message, c.message]);
  assert.deepEqual(await messages({ toAgentId: "peer" }), [dm.message]);
  assert.deepEqual(await messages({ toAgentId: "other" }), []);
  assert.deepEqual(await messages({ limit: 1 }), [c.message]);
  assert.deepEqual(await messages({ since: a.message.timestamp, limit: 1 }), [b.message]);
  assert.deepEqual(await messages({ since: b.message.timestamp }), [c.message]);
  assert.deepEqual(await messages({ since: c.message.timestamp }), []);
});

test("history is bounded across reinstantiations", async () => {
  const { storage } = fixture();
  const hub = new StudioHub(storage);
  for (let i = 0; i < HISTORY_LIMIT + 3; i++) await hub.call("studio_post_message", post);
  assert.equal(storage.rows.size, HISTORY_LIMIT + 1);
  const afterRestart = new StudioHub(storage);
  const { messages } = await afterRestart.call("studio_read_messages", { since: "1970-01-01T00:00:00Z" });
  assert.equal(messages[0].id, 4);
  assert.equal(messages.length, 50);
});

test("Discord routing, tags, mention suppression, length limit, post-commit delivery and DM exclusion", async () => {
  const sent = [];
  const url = "https://discord.com/api/webhooks/123/default";
  const custom = "https://discord.com/api/webhooks/456/custom";
  const { call, storage } = fixture({
    DISCORD_WEBHOOK_URL: url, DISCORD_CHANNEL_WEBHOOKS_JSON: JSON.stringify({ assets: custom }),
  }, async (target, options) => {
    assert.equal(options.redirect, "manual");
    sent.push({ target, content: JSON.parse(options.body), committed: storage.rows.has("cursor") });
    return new Response(null, { status: 204 });
  });
  await call("register_agent", agent);
  const result = await call("post_message", { ...post, channel: "assets", threadId: "t1", text: "@everyone " + "a".repeat(2300) });
  assert.equal(result.discord, "sent");
  assert.equal(sent[0].target, custom);
  assert.equal(sent[0].committed, true);
  assert.match(sent[0].content.content, /#assets · dev · dev-codex · thread t1/);
  assert.equal(sent[0].content.content.length, 2000);
  assert.deepEqual(sent[0].content.allowed_mentions, { parse: [] });
  await call("post_message", post);
  assert.equal(sent[1].target, url);
  assert.equal((await call("post_message", { ...post, toAgentId: "peer" })).discord, "skipped");
  assert.equal(sent.length, 2);
});

test("Discord errors are nonfatal and never reveal webhook credentials", async () => {
  const vars = { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/private" };
  for (const [config, send] of [
    [vars, async () => { throw new Error("private"); }],
    [vars, async () => new Response("private", { status: 429 })],
    [{ ...vars, DISCORD_CHANNEL_WEBHOOKS_JSON: "{" }],
    [{ DISCORD_WEBHOOK_URL: "https://example.com/private" }],
  ]) {
    const { call } = fixture(config, send);
    const result = await call("post_message", post);
    assert.equal(result.discord, "failed");
    assert.doesNotMatch(JSON.stringify(result), /private/);
    assert.deepEqual((await call("read_messages")).messages, [result.message]);
  }
});

test("contended aliases (including case variants) share a lease, res:// is rejected, holder can renew and only holder releases", async () => {
  const { call, advance } = fixture();
  assert.match((await call("claim_lock", { ...claim, path: "res://scenes/main.tscn" }, true)).error, /res:\/\//);
  const other = { ...claim, agentId: "peer-claude", path: ".\\game\\Scenes//Main.tscn" };
  const [first, conflict] = await Promise.all([call("claim_lock", claim), call("claim_lock", other, true)]);
  assert.equal(first.lock.ttlSeconds, 1800);
  assert.deepEqual(conflict.holder, first.lock);
  const release = { path: claim.path, agentId: "peer-claude" };
  assert.deepEqual((await call("release_lock", release, true)).holder, first.lock);
  advance(1000);
  const renewed = await call("claim_lock", claim);
  assert.ok(renewed.lock.expiresAt > first.lock.expiresAt);
  assert.deepEqual(await call("list_locks"), { locks: [renewed.lock] });
  assert.ok((await call("release_lock", { ...release, agentId: claim.agentId })).released);
  assert.deepEqual(await call("list_locks"), { locks: [] });
});

test("expiry at exact TTL permits takeover and expired rows are pruned", async () => {
  const { call, advance, storage } = fixture();
  await call("claim_lock", { ...claim, ttlSeconds: 1 });
  advance(1000);
  await call("claim_lock", { ...claim, agentId: "peer", ttlSeconds: 1 });
  advance(1000);
  assert.deepEqual(await call("list_locks"), { locks: [] });
  assert.equal(storage.rows.size, 0);
});

test("contracts keep outstanding change requests, replace votes and reject stale versions", async () => {
  const { call } = fixture();
  const proposed = await call("propose_contract", proposal);
  assert.deepEqual(proposed.contract.schemaJson, { type: "object" });
  await call("propose_contract", proposal, true);
  const vote = { contractId: "player", decision: "approve", reviewer: "peer-claude", version: "1" };
  const change = { ...vote, reviewer: "second-grok", decision: "request_changes", notes: "range?" };
  await call("review_contract", { ...vote, reviewer: agent.agentId }, true);
  await call("review_contract", { contractId: "player", decision: "approve", reviewer: "peer-claude" }, true);
  await call("review_contract", change);
  assert.equal((await call("review_contract", vote)).contract.status, "changes_requested");
  const approved = await call("review_contract", { ...vote, reviewer: "second-grok" });
  assert.equal(approved.contract.status, "approved");
  assert.equal(approved.contract.reviews.length, 2);
  assert.deepEqual((await call("list_contracts")).contracts, [approved.contract]);
  const next = await call("propose_contract", { ...proposal, version: "2", schemaJson: {} });
  assert.deepEqual(next.contract.reviews, []);
  await call("propose_contract", { ...proposal, version: "1", schemaJson: {} }, true);
  await call("review_contract", vote, true);
});

test("peer requests have unique IDs and only assigned reviewers can finalize once", async () => {
  const { call } = fixture();
  const { review: pending } = await call("request_review", review);
  assert.ok(pending.reviewId);
  const verdict = { reviewId: pending.reviewId, reviewer: "peer-claude", verdict: "APPROVE_WITH_NITS", findings: ["rename node"] };
  await call("request_review", { ...review, reviewId: pending.reviewId }, true);
  await call("submit_review", { ...verdict, reviewer: "other" }, true);
  assert.equal((await call("list_reviews", { status: "pending", targetReviewer: "peer-claude" })).reviews.length, 1);
  assert.equal((await call("list_reviews", { status: "completed" })).reviews.length, 0);
  const done = await call("submit_review", verdict);
  assert.equal(done.review.verdict, verdict.verdict);
  assert.deepEqual(done.review.findings, verdict.findings);
  await call("submit_review", verdict, true);
  assert.deepEqual((await call("list_reviews", { status: "completed", limit: 10 })).reviews, [done.review]);
});

test("retention rotates the oldest heartbeat and only completed peer reviews", async () => {
  const { storage } = fixture();
  let now = 1000;
  const hub = new StudioHub(storage, { now: () => now++ });
  for (let i = 0; i < 100; i++) {
    await hub.call("studio_register_agent", { ...agent, agentId: String(i) });
    await hub.call("studio_request_review", { ...review, reviewId: String(i) });
  }
  await hub.call("studio_register_agent", { ...agent, agentId: "0" });
  await hub.call("studio_register_agent", { ...agent, agentId: "100" });
  assert.equal((await hub.call("studio_list_agents")).agents.length, 100);
  assert.ok(storage.rows.has("agent:0"));
  assert.ok(!storage.rows.has("agent:1"));
  await assert.rejects(hub.call("studio_request_review", review), /Collection full/);
  await hub.call("studio_submit_review", { reviewId: "2", reviewer: "peer-claude", verdict: "APPROVE", findings: [] });
  await hub.call("studio_request_review", review);
  assert.equal((await hub.call("studio_list_reviews", { limit: 100 })).reviews.length, 100);
  assert.ok(!storage.rows.has("review:2"));
  assert.ok(storage.rows.has("review:0"));
});

test("a failing store returns a sanitized error and never triggers a Discord post", async () => {
  let deliveries = 0;
  const { rpc, storage } = fixture({ DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/private" },
    async () => { deliveries++; });
  storage.transaction = async () => { throw new Error("private"); };
  const response = await rpc(rpcMessage("tools/call", { name: "studio_post_message", arguments: post }));
  const data = await response.json();
  assert.equal(data.error.code, -32603);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal(deliveries, 0);
});

test("schema and domain errors are MCP tool errors with no writes", async () => {
  const { call, storage } = fixture();
  for (const [name, args] of [
    ["register_agent", { agentId: "" }], ["list_agents", { extra: 1 }],
    ["post_message", { ...post, channel: "other" }], ["post_message", { ...post, channel: "assets", toAgentId: "peer" }],
    ["post_message", { ...post, text: "x".repeat(4001) }], ["read_messages", { since: "yesterday" }],
    ["read_messages", { limit: 101 }], ["claim_lock", { ...claim, ttlSeconds: -1 }],
    ["claim_lock", { ...claim, path: "res://../main.tscn" }], ["claim_lock", { ...claim, path: "C:\\private" }],
    ["propose_contract", { ...proposal, schemaJson: "{" }], ["review_contract", { contractId: "missing", version: "1", reviewer: "a", decision: "approve" }],
    ["request_review", { ...review, files: [] }], ["request_review", { ...review, targetReviewer: review.authorAgent }],
    ["submit_review", { reviewId: "1", reviewer: "peer", verdict: "LGTM", findings: [] }],
  ]) assert.ok((await call(name, args, true)).error);
  assert.equal(storage.rows.size, 0);
});

test("REST and MCP share presence, messages, locks and error semantics", async () => {
  const { call, request } = fixture();
  const send = (path, body, method = "POST") => request("/api/v1/" + path, { body, method });
  assert.equal((await send("agents", agent)).status, 200);
  assert.equal((await call("list_agents")).agents.length, 1);
  const { message } = await (await send("messages", post)).json();
  assert.deepEqual(await (await request("/api/v1/messages?channel=general&limit=1")).json(), { messages: [message] });
  assert.equal((await send("locks", claim)).status, 200);
  assert.equal((await send("locks", { ...claim, agentId: "other" })).status, 409);
  assert.equal((await send("locks", { agentId: claim.agentId, path: claim.path }, "DELETE")).status, 200);
  assert.deepEqual(await call("list_locks"), { locks: [] });
  assert.equal((await send("agents", null, "PATCH")).status, 405);
  assert.equal((await send("messages", "{")).status, 400);
  assert.equal((await send("unknown", {})).status, 404);
});
