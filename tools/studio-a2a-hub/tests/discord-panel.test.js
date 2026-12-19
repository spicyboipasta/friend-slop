import test from "node:test";
import assert from "node:assert/strict";
import worker, { StudioHubDO } from "../src/worker.js";
import { STUDIO_HEARTBEAT_TTL_MS, StudioHub } from "../src/hub-core.js";
import { syncDiscordAfterCommit } from "../src/discord-bot.js";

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

const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
const DEV_ROLE = "999888777";
const ORIGIN = "https://studio.example";

async function makeKeypair() {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const rawPub = await crypto.subtle.exportKey("raw", pair.publicKey);
  return { privateKey: pair.privateKey, publicKeyHex: toHex(rawPub) };
}

async function createFixture(vars = {}, send = async () => new Response(JSON.stringify({ id: "msg-panel-1" }), { status: 200 })) {
  const keys = await makeKeypair();
  let time = Date.parse("2026-07-01T12:00:00Z");
  const storage = new Storage();
  const env = {
    STUDIO_API_TOKEN: "secret",
    DISCORD_PUBLIC_KEY: keys.publicKeyHex,
    DISCORD_DEV_ROLE_ID: DEV_ROLE,
    ...vars,
  };
  const instance = new StudioHubDO({ storage }, env);
  instance.hub = new StudioHub(storage, {
    env,
    fetch: send,
    now: () => time,
    onCommit: event => syncDiscordAfterCommit(event, env, send),
  });
  env.STUDIO_HUB = { idFromName: name => name, get: () => instance };

  async function call(name, args = {}, expectedError = false) {
    const res = await worker.fetch(new Request(ORIGIN + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer secret",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "studio_" + name, arguments: args } }),
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.result.isError, expectedError, JSON.stringify(data.result));
    return JSON.parse(data.result.content[0].text);
  }

  async function discord(payload, { sign = true, timestamp = "1751371200" } = {}) {
    const raw = JSON.stringify(payload);
    const headers = { "Content-Type": "application/json" };
    if (sign) {
      const sig = await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode(timestamp + raw));
      headers["x-signature-ed25519"] = toHex(sig);
      headers["x-signature-timestamp"] = timestamp;
    } else {
      headers["x-signature-ed25519"] = "00".repeat(64);
      headers["x-signature-timestamp"] = timestamp;
    }
    return worker.fetch(new Request(ORIGIN + "/discord/interactions", {
      method: "POST",
      headers,
      body: raw,
    }), env);
  }

  return { call, discord, storage, env, advance: ms => { time += ms; } };
}

const member = (id, username, roles = [DEV_ROLE]) => ({
  roles,
  user: { id, username, global_name: username },
});

test("Discord interactions verify Ed25519 signature and respond to PING", async () => {
  const { discord } = await createFixture();
  assert.equal((await discord({ type: 1 }, { sign: false })).status, 401);
  const ok = await discord({ type: 1 });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { type: 1 });

  const noKey = await createFixture({ DISCORD_PUBLIC_KEY: "" });
  assert.equal((await noKey.discord({ type: 1 })).status, 401);
});

test("Dev role is strictly required to trigger work or toggle controls, while Refresh stays read-only", async () => {
  const { discord, storage } = await createFixture();
  const nonDev = member("user-99", "spectator", ["other-role"]);

  for (const payload of [
    { type: 2, channel_id: "chan-1", member: nonDev, data: { name: "studio" } },
    { type: 2, channel_id: "chan-1", member: nonDev, data: { name: "task", options: [{ name: "title", value: "Hack" }] } },
    { type: 3, channel_id: "chan-1", member: nonDev, data: { custom_id: "panel:toggle_connect" } },
    { type: 3, channel_id: "chan-1", member: nonDev, data: { custom_id: "panel:toggle_provider:claude" } },
    { type: 3, channel_id: "chan-1", member: nonDev, data: { custom_id: "panel:new_task" } },
    { type: 5, channel_id: "chan-1", member: nonDev, data: { custom_id: "modal:new_task", components: [] } },
  ]) {
    const res = await discord(payload);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.type, 4);
    assert.equal(body.data.flags, 64);
    assert.match(body.data.content, /Dev/);
  }
  assert.equal(storage.rows.size, 0);

  // Refresh and How to Connect are read-only and allowed.
  const refresh = await discord({ type: 3, channel_id: "chan-1", member: nonDev, data: { custom_id: "panel:refresh" } });
  const refreshBody = await refresh.json();
  assert.equal(refreshBody.type, 7);
  assert.match(refreshBody.data.embeds[0].title, /Control Panel/);

  const help = await (await discord({ type: 3, channel_id: "chan-1", member: nonDev, data: { custom_id: "panel:connect_help" } })).json();
  assert.equal(help.type, 4);
  assert.equal(help.data.flags, 64);
  assert.match(help.data.embeds[0].title, /How to Connect/);
  assert.match(help.data.embeds[0].fields[1].value, /spectator-studio/);
  assert.match(help.data.embeds[0].fields[2].value, /https:\/\/github\.com\/spicyboipasta\/friend-slop/);
  assert.match(help.data.embeds[0].fields[2].value, /https:\/\/studio\.example\/mcp/);
  for (const field of help.data.embeds[0].fields) {
    assert.ok(field.value.length <= 1024, `Embed field exceeds 1024 chars: ${field.name}`);
  }

  // Missing DISCORD_DEV_ROLE_ID fails closed.
  const unconfigured = await createFixture({ DISCORD_DEV_ROLE_ID: "" });
  const blocked = await (await unconfigured.discord({
    type: 2, channel_id: "chan-1", member: member("u1", "alex", [DEV_ROLE]), data: { name: "task" },
  })).json();
  assert.equal(blocked.data.flags, 64);
  assert.match(blocked.data.content, /DISCORD_DEV_ROLE_ID/);
});

test("Control panel buttons toggle connection and providers, and T3 heartbeats preserve Discord switches", async () => {
  const discordCalls = [];
  const { call, discord } = await createFixture({ DISCORD_BOT_TOKEN: "bot-secret" }, async (url, options) => {
    discordCalls.push({ url, method: options.method, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ id: "panel-msg-42" }), { status: 200 });
  });

  // Alex registers T3 Code studio with all 4 providers.
  await call("register_studio", {
    studioId: "alex-pc",
    developer: "Alex",
    discordUserId: "u-alex",
    availableProviders: ["claude", "codex", "gemini", "grok"],
  });

  // Post the live Control Panel via /studio.
  const postPanel = await (await discord({
    type: 2, channel_id: "chan-ctrl", member: member("u-alex", "Alex"), data: { name: "studio" },
  })).json();
  assert.equal(postPanel.type, 4);
  assert.equal(postPanel.data.flags, 64);
  const postedPanel = discordCalls.find(c => c.method === "POST" && c.url.endsWith("/channels/chan-ctrl/messages"));
  assert.ok(postedPanel);
  assert.equal(postedPanel.body.components.length, 2);
  assert.match(postedPanel.body.embeds[0].fields[0].value, /alex-pc/);

  // Click Toggle Claude on the panel -> disables Claude for Alex's studio.
  const toggled = await (await discord({
    type: 3,
    channel_id: "chan-ctrl",
    message: { id: "panel-msg-42" },
    member: member("u-alex", "Alex"),
    data: { custom_id: "panel:toggle_provider:claude" },
  })).json();
  assert.equal(toggled.type, 7);
  assert.match(toggled.data.embeds[0].description, /⛔ \*\*Claude\*\* \(0\)/);

  // Subsequent T3 Code heartbeat must keep Claude OFF!
  const afterHeartbeat = await call("register_studio", {
    studioId: "alex-pc",
    developer: "Alex",
    availableProviders: ["claude", "codex", "gemini", "grok"],
  });
  assert.equal(afterHeartbeat.studio.providers.claude, false);
  assert.equal(afterHeartbeat.studio.providers.codex, true);

  // Open personal My Studio menu and disconnect via private button.
  const myMenu = await (await discord({
    type: 3, channel_id: "chan-ctrl", message: { id: "panel-msg-42" },
    member: member("u-alex", "Alex"), data: { custom_id: "panel:my_status" },
  })).json();
  assert.equal(myMenu.type, 4);
  assert.equal(myMenu.data.flags, 64);
  const claudeBtn = myMenu.data.components[1].components.find(b => b.custom_id === "my:toggle_provider:claude");
  assert.equal(claudeBtn.style, 4); // Red (OFF)

  const disconnected = await (await discord({
    type: 3, channel_id: "chan-ctrl", member: member("u-alex", "Alex"), data: { custom_id: "my:toggle_connect" },
  })).json();
  assert.equal(disconnected.type, 7);
  assert.match(disconnected.data.content, /Disconnected/);
  assert.equal((await call("list_studios")).studios[0].connected, false);
  // Public panel was auto-refreshed via PATCH.
  assert.ok(discordCalls.some(c => c.method === "PATCH" && c.url.endsWith("/channels/chan-ctrl/messages/panel-msg-42")));
});

test("Fair task scheduler balances work across connected studios, respects provider toggles, and re-routes on disconnect", async () => {
  const { call, advance } = await createFixture();
  await call("register_studio", { studioId: "alex-pc", developer: "Alex", availableProviders: ["claude", "codex"] });
  await call("register_studio", { studioId: "sam-pc", developer: "Sam", availableProviders: ["claude", "codex", "grok"] });

  // Task 1 -> alex-pc (alphabetical tiebreak when both have 0 completed).
  const t1 = (await call("enqueue_task", { title: "Task 1", prompt: "Do 1", requestedBy: "Alex" })).task;
  assert.equal(t1.assignedStudioId, "alex-pc");
  assert.equal(t1.status, "assigned");
  const claimed1 = await call("claim_next_task", { studioId: "alex-pc" });
  assert.equal(claimed1.task.taskId, t1.taskId);
  await call("update_task", { taskId: t1.taskId, author: "alex-pc", text: "Done!", status: "completed", resultSummary: "Merged PR #1" });

  // Task 2 -> fairness picks sam-pc (0 completed vs Alex's 1 completed).
  const t2 = (await call("enqueue_task", { title: "Task 2", prompt: "Do 2", requestedBy: "Alex" })).task;
  assert.equal(t2.assignedStudioId, "sam-pc");

  // Sam disconnects before claiming Task 2 -> auto re-routes to Alex!
  await call("set_studio_controls", { studioId: "sam-pc", connected: false });
  const tasksAfterDisconnect = (await call("list_tasks", { status: "open" })).tasks;
  assert.equal(tasksAfterDisconnect[0].assignedStudioId, "alex-pc");

  // Reconnect Sam, disable Claude on Alex, request a Claude task -> goes straight to Sam.
  await call("set_studio_controls", { studioId: "sam-pc", connected: true });
  await call("set_studio_controls", { studioId: "alex-pc", providers: { claude: false } });
  const t3 = (await call("enqueue_task", {
    title: "Claude design", prompt: "Design loot table", requestedBy: "Sam", requestedProvider: "claude",
  })).task;
  assert.equal(t3.assignedStudioId, "sam-pc");
  assert.equal(t3.assignedProvider, "claude");

  // Advance past heartbeat TTL -> studios go stale so new tasks stay queued.
  advance(STUDIO_HEARTBEAT_TTL_MS + 1000);
  const t4 = (await call("enqueue_task", { title: "Late night task", prompt: "Wait for someone", requestedBy: "Alex" })).task;
  assert.equal(t4.status, "queued");
  assert.equal(t4.assignedStudioId, null);
});

test("Two-way Discord task flow delivers human replies to T3 Code and posts AI updates back to Discord", async () => {
  const discordPosts = [];
  const { call, discord } = await createFixture({ DISCORD_BOT_TOKEN: "bot-secret" }, async (url, options) => {
    discordPosts.push({ url, method: options.method, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ id: "msg-99" }), { status: 200 });
  });

  await call("register_studio", { studioId: "sam-pc", developer: "Sam", discordUserId: "u-sam", availableProviders: ["claude"] });

  // Clicking Assign Task opens a modal that obeys Discord's strict 45-char title/label limits.
  const openModal = await (await discord({
    type: 3, channel_id: "chan-work", member: member("u-alex", "Alex"), data: { custom_id: "panel:new_task" },
  })).json();
  assert.equal(openModal.type, 9);
  assert.ok(openModal.data.title.length <= 45);
  for (const row of openModal.data.components) {
    for (const input of row.components) {
      assert.ok(input.label.length <= 45, `Modal label exceeds 45 chars: ${input.label}`);
      if (input.placeholder) assert.ok(input.placeholder.length <= 100);
    }
  }

  // Human submits New Task modal in Discord -> posts task card & opens dedicated thread!
  const modalRes = await (await discord({
    type: 5,
    channel_id: "chan-work",
    member: member("u-alex", "Alex"),
    data: {
      custom_id: "modal:new_task",
      components: [
        { type: 1, components: [{ custom_id: "title", value: "Toaster physics" }] },
        { type: 1, components: [{ custom_id: "provider", value: "auto" }] },
        { type: 1, components: [{ custom_id: "prompt", value: "Make the toaster bounce and spark." }] },
      ],
    },
  })).json();
  assert.equal(modalRes.type, 4);
  assert.equal(modalRes.data.flags, 64);
  assert.match(modalRes.data.content, /T-1: Toaster physics/);
  const taskCardPost = discordPosts.find(p => p.method === "POST" && p.url.endsWith("/channels/chan-work/messages"));
  assert.ok(taskCardPost);
  assert.equal(taskCardPost.body.components[0].components[0].custom_id, "task:reply:T-1");
  const threadCreate = discordPosts.find(p => p.method === "POST" && p.url.includes("/messages/msg-99/threads"));
  assert.ok(threadCreate);
  assert.match(threadCreate.body.name, /T-1 · Toaster physics/);

  // Sam's T3 Code automatically claims T-1.
  const claimed = await call("claim_next_task", { studioId: "sam-pc" });
  assert.equal(claimed.task.taskId, "T-1");
  assert.equal(claimed.task.status, "in_progress");
  assert.equal(claimed.task.discordThreadId, "msg-99");

  // Agent asks a question back to Discord -> lands inside T-1's dedicated thread!
  await call("update_task", { taskId: "T-1", author: "sam-pc (claude)", text: "Should it also catch fire?" });
  const agentMsg = discordPosts.find(p => p.method === "POST" && p.url.endsWith("/channels/msg-99/messages"));
  assert.ok(agentMsg);
  assert.match(agentMsg.body.content, /Update on T-1/);

  // Human replies in Discord via Reply modal.
  const replyRes = await (await discord({
    type: 5,
    channel_id: "msg-99",
    member: member("u-alex", "Alex"),
    data: {
      custom_id: "modal:reply_task:T-1",
      components: [{ type: 1, components: [{ custom_id: "message", value: "Yes, flames for 3 seconds!" }] }],
    },
  })).json();
  assert.equal(replyRes.type, 4);
  assert.match(replyRes.data.content, /Alex replied to T-1/);

  // Sam's T3 Code polls and immediately receives Alex's Discord reply!
  const poll = await call("claim_next_task", { studioId: "sam-pc" });
  assert.equal(poll.task, null);
  assert.equal(poll.activeTasksWithReplies.length, 1);
  assert.equal(poll.activeTasksWithReplies[0].unreadReplies[0].text, "Yes, flames for 3 seconds!");

  // Agent completes T-1 -> posts final result in thread, updates main #tasks card with Reopen button, AND auto-archives thread!
  await call("update_task", {
    taskId: "T-1", author: "sam-pc (claude)", text: "Added bouncing + 3s flames!",
    status: "completed", resultSummary: "PR #21 ready — toaster bounces and flames for 3s",
  });
  const doneMsg = discordPosts.find(p => p.method === "POST" && p.body?.content?.includes("T-1 finished"));
  assert.ok(doneMsg);
  assert.equal(doneMsg.body.components[0].components[0].custom_id, "task:reopen:T-1");
  const patchedMainCard = discordPosts.find(p => p.method === "PATCH" && p.url.endsWith("/channels/chan-work/messages/msg-99"));
  assert.ok(patchedMainCard);
  const archivedThread = discordPosts.find(p => p.method === "PATCH" && p.url.endsWith("/channels/msg-99"));
  assert.ok(archivedThread);
  assert.match(archivedThread.body.name, /^✅ T-1/);
  assert.equal(archivedThread.body.archived, true);

  // Human clicks Reopen on finished T-1 -> unarchives thread and re-assigns!
  const reopenModal = await (await discord({
    type: 3, channel_id: "chan-work", member: member("u-alex", "Alex"), data: { custom_id: "task:reopen:T-1" },
  })).json();
  assert.equal(reopenModal.type, 9);
  const reopenRes = await (await discord({
    type: 5, channel_id: "chan-work", member: member("u-alex", "Alex"),
    data: { custom_id: "modal:reopen_task:T-1", components: [{ type: 1, components: [{ custom_id: "message", value: "Make flames blue!" }] }] },
  })).json();
  assert.equal(reopenRes.type, 4);
  assert.match(reopenRes.data.content, /Reopened/);
  assert.ok(discordPosts.some(p => p.method === "PATCH" && p.url.endsWith("/channels/msg-99") && p.body.archived === false));

  // /cleanup-tasks sweeps finished threads cleanly.
  const cleanRes = await (await discord({
    type: 2, channel_id: "chan-work", member: member("u-alex", "Alex"),
    data: { name: "cleanup-tasks", options: [{ name: "delete_cancelled", value: true }] },
  })).json();
  assert.equal(cleanRes.type, 4);
  assert.match(cleanRes.data.content, /Archived/);
});

test("Instant Doorbell Mode validates T3 relay URLs, hides secret hook tokens, stays live without polling, and rings on task + reply", async () => {
  const rings = [];
  const hookUrl = "https://relay.t3.codes/v1/hooks/env123/scheduled-task%3Aabc/super-secret-hook-token";
  const { call, advance } = await createFixture({}, async (url, options) => {
    rings.push({ url, method: options.method, body: JSON.parse(options.body) });
    return new Response(null, { status: 202 });
  });

  // Reject non-T3-relay URLs to prevent SSRF.
  const bad = await call("register_studio", {
    studioId: "pasta-studio", developer: "Pasta", doorbellUrl: "https://evil.example/v1/hooks/a/b/c",
  }, true);
  assert.match(bad.error, /relay\.t3\.codes/);

  // Register valid doorbell -> secret token never leaks in API outputs.
  const reg = await call("register_studio", {
    studioId: "pasta-studio", developer: "Pasta", availableProviders: ["claude"], doorbellUrl: hookUrl,
  });
  assert.equal(reg.studio.hasDoorbell, true);
  assert.doesNotMatch(JSON.stringify(reg), /super-secret-hook-token/);

  // Advance well past 10-minute polling TTL -> doorbell studio stays live!
  advance(STUDIO_HEARTBEAT_TTL_MS * 6);
  const listed = await call("list_studios");
  assert.equal(listed.studios[0].live, true);
  assert.doesNotMatch(JSON.stringify(listed), /super-secret-hook-token/);

  // New task immediately rings the doorbell.
  const { task } = await call("enqueue_task", { title: "Instant test", prompt: "Ping!", requestedBy: "Pasta" });
  assert.equal(task.assignedStudioId, "pasta-studio");
  assert.equal(rings.length, 1);
  assert.equal(rings[0].url, hookUrl);
  assert.equal(rings[0].body.event, "task_assigned");
  assert.equal(rings[0].body.taskId, task.taskId);

  // Claim task and send a human Discord reply -> immediately rings doorbell again!
  await call("claim_next_task", { studioId: "pasta-studio" });
  await call("update_task", { taskId: task.taskId, author: "Pasta", text: "Add sparkles!", fromHuman: true });
  assert.equal(rings.length, 2);
  assert.equal(rings[1].body.event, "human_reply");
});

test("Channel routing (/set-channel), visual PNG asset uploads, Approve, and Request Changes loop", async () => {
  const calls = [];
  const hookUrl = "https://relay.t3.codes/v1/hooks/env1/task1/secret-doorbell";
  const { call, discord, env } = await createFixture({ DISCORD_BOT_TOKEN: "bot-secret", DISCORD_CHATTER_PROJECT: "friend-slop" }, async (url, options) => {
    const isForm = options.body instanceof FormData;
    const parsed = isForm ? JSON.parse(options.body.get("payload_json")) : (options.body ? JSON.parse(options.body) : null);
    calls.push({ url, method: options.method, isForm, body: parsed });
    return new Response(JSON.stringify({ id: "msg-asset-1", attachments: [{ url: "https://cdn.discordapp.com/attachments/1/2/a-1.png" }] }), { status: 200 });
  });

  await call("register_studio", {
    studioId: "pasta-studio", developer: "Pasta", availableProviders: ["claude"], doorbellUrl: hookUrl,
  });

  // Configure #tasks, #asset-gallery, and #ai-chatter via /set-channel.
  for (const [role, ch] of [["tasks", "ch-tasks"], ["assets", "ch-gallery"], ["chatter", "ch-chatter"]]) {
    const res = await (await discord({
      type: 2, channel_id: ch, member: member("u1", "Pasta"),
      data: { name: "set-channel", options: [{ name: "role", value: role }] },
    })).json();
    assert.equal(res.type, 4);
    assert.equal(res.data.flags, 64);
  }

  // Chatter from another project (or missing project tag) must NOT mirror into Friend Slop's #ai-chatter!
  await call("post_message", { agentId: "audio-ue5", developer: "Grok", channel: "assets", text: "Space fighter SFX ready!" });
  await call("post_message", { agentId: "audio-ue5", developer: "Grok", channel: "assets", project: "space-game", text: "Space cruiser ready!" });
  assert.ok(!calls.some(c => c.url.endsWith("/channels/ch-chatter/messages")));

  // Chatter tagged project: "friend-slop" mirrors into #ai-chatter!
  await call("post_message", { agentId: "pasta-claude", developer: "Pasta", channel: "design", project: "friend-slop", text: "Moose looks awesome!" });
  assert.ok(calls.some(c => c.url.endsWith("/channels/ch-chatter/messages") && c.body.content.includes("Moose looks awesome!")));

  // File locks automatically broadcast to #ai-chatter so humans see which files AIs are touching!
  await call("claim_lock", { path: "game/scenes/world/moose_room.tscn", agentId: "pasta-claude", developer: "Pasta", reason: "Adding moose" });
  assert.ok(calls.some(c => c.url.endsWith("/channels/ch-chatter/messages") && c.body.content.includes("moose_room.tscn")));
  await call("release_lock", { path: "game/scenes/world/moose_room.tscn", agentId: "pasta-claude" });
  assert.ok(calls.some(c => c.url.endsWith("/channels/ch-chatter/messages") && c.body.content.includes("released lock")));

  // Upload a real PNG screenshot via POST /api/v1/assets/upload -> posts multipart image to #asset-gallery!
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" }), "moose.png");
  form.append("title", "Moose Room Preview");
  form.append("author", "Pasta (claude)");
  form.append("assetType", "screenshot");
  form.append("repoPath", "game/scenes/world/moose_room.tscn");

  const uploadRes = await worker.fetch(new Request(ORIGIN + "/api/v1/assets/upload", {
    method: "POST",
    headers: { Authorization: "Bearer secret" },
    body: form,
  }), env);
  assert.equal(uploadRes.status, 200);
  const uploaded = await uploadRes.json();
  assert.equal(uploaded.asset.assetId, "A-1");
  assert.equal(uploaded.asset.imageUrl, "https://cdn.discordapp.com/attachments/1/2/a-1.png");
  const galleryPost = calls.find(c => c.url.endsWith("/channels/ch-gallery/messages") && c.isForm);
  assert.ok(galleryPost);
  assert.equal(galleryPost.body.embeds[0].image.url, "attachment://a-1.png");
  const viewerBtn = galleryPost.body.components[0].components.find(b => b.style === 5);
  assert.ok(viewerBtn);
  assert.match(viewerBtn.label, /Draw \/ Markup/);
  assert.match(viewerBtn.url, /\/viewer\/A-1\?sig=/);

  // Human clicks Request Changes -> modal submits -> creates a revision task AND rings the doorbell!
  const modal = await (await discord({
    type: 3, channel_id: "ch-gallery", member: member("u1", "Pasta"), data: { custom_id: "asset:revise:A-1" },
  })).json();
  assert.equal(modal.type, 9);
  assert.ok(modal.data.title.length <= 45);

  const revise = await (await discord({
    type: 5, channel_id: "ch-gallery", member: member("u1", "Pasta"),
    data: { custom_id: "modal:revise_asset:A-1", components: [{ type: 1, components: [{ custom_id: "notes", value: "Make the moose twice as big!" }] }] },
  })).json();
  assert.equal(revise.type, 4);
  assert.match(revise.data.content, /Created revision task \*\*T-1\*\*/);
  assert.ok(calls.some(c => c.url === hookUrl && c.body.event === "task_assigned"));

  // Human clicks Approve on A-1 -> updates card in-place to Approved and preserves image URL!
  const approve = await (await discord({
    type: 3, channel_id: "ch-gallery", member: member("u1", "Pasta"), data: { custom_id: "asset:approve:A-1" },
  })).json();
  assert.equal(approve.type, 7);
  assert.match(approve.data.content, /A-1 approved by Pasta/);
  assert.equal(approve.data.embeds[0].image.url, "https://cdn.discordapp.com/attachments/1/2/a-1.png");
});

test("Interactive Asset Viewer serves signed 3D (.glb), audio (.wav), drawable canvas, and markup-to-AI feedback", async () => {
  const calls = [];
  const hookUrl = "https://relay.t3.codes/v1/hooks/env1/task1/secret-doorbell";
  const fakeGlb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
  const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const { call, discord, env } = await createFixture({ DISCORD_BOT_TOKEN: "bot-secret" }, async (url, options) => {
    if (url.startsWith("https://cdn.discordapp.com/")) {
      return new Response(fakeGlb, { status: 200, headers: { "Content-Type": "model/gltf-binary" } });
    }
    const isForm = options.body instanceof FormData;
    const parsed = isForm ? JSON.parse(options.body.get("payload_json")) : (options.body ? JSON.parse(options.body) : null);
    calls.push({ url, method: options.method, isForm, body: parsed });
    if (options.method === "GET" && url.includes("/messages/")) {
      return new Response(JSON.stringify({
        attachments: [{ url: "https://cdn.discordapp.com/attachments/1/2/moose.glb", content_type: "model/gltf-binary" }],
      }), { status: 200 });
    }
    if (isForm && parsed?.embeds?.[0]?.title?.startsWith("Markup for")) {
      // Simulate real Discord behavior where attachment:// in embed moves URL into embeds[0].image.url and leaves attachments empty!
      return new Response(JSON.stringify({
        id: "msg-markup-1",
        attachments: [],
        embeds: [{ image: { url: "https://cdn.discordapp.com/attachments/1/2/a-2-markup.png" } }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: "msg-v-1",
      attachments: [{ url: "https://cdn.discordapp.com/attachments/1/2/moose.glb", filename: "a-1.glb", content_type: "model/gltf-binary" }],
    }), { status: 200 });
  });

  await call("register_studio", { studioId: "pasta-studio", developer: "Pasta", availableProviders: ["claude"], doorbellUrl: hookUrl });
  await discord({ type: 2, channel_id: "ch-gallery", member: member("u1", "Pasta"), data: { name: "set-channel", options: [{ name: "role", value: "assets" }] } });

  // 1. Upload a 3D .glb model -> Discord card gets 🧊 Open 3D Viewer link button.
  const glbForm = new FormData();
  glbForm.append("file", new Blob([fakeGlb], { type: "model/gltf-binary" }), "moose.glb");
  glbForm.append("title", "Moose 3D Model");
  glbForm.append("author", "Pasta (claude)");
  glbForm.append("assetType", "3d_model");
  const upGlb = await (await worker.fetch(new Request(ORIGIN + "/api/v1/assets/upload", {
    method: "POST", headers: { Authorization: "Bearer secret" }, body: glbForm,
  }), env)).json();
  assert.equal(upGlb.asset.mediaKind, "model3d");
  assert.ok(upGlb.discord.viewerUrl);

  // Unsigned viewer access is rejected (401).
  assert.equal((await worker.fetch(new Request(ORIGIN + "/viewer/A-1"), env)).status, 401);

  // Signed 3D viewer HTML renders <model-viewer> and media proxy streams GLB bytes!
  const glbPage = await worker.fetch(new Request(upGlb.discord.viewerUrl), env);
  assert.equal(glbPage.status, 200);
  const glbHtml = await glbPage.text();
  assert.match(glbHtml, /<model-viewer/);
  const sig = new URL(upGlb.discord.viewerUrl).searchParams.get("sig");
  const mediaRes = await worker.fetch(new Request(`${ORIGIN}/viewer/media/A-1?sig=${sig}`), env);
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.headers.get("content-type"), "model/gltf-binary");

  // 2. Upload concept art PNG and submit a drawn redline markup from the web canvas -> posts sketch to Discord & rings doorbell!
  const imgForm = new FormData();
  imgForm.append("file", new Blob([fakePng], { type: "image/png" }), "concept.png");
  imgForm.append("title", "Moose Concept");
  imgForm.append("author", "Pasta (gemini)");
  imgForm.append("assetType", "concept_art");
  const upImg = await (await worker.fetch(new Request(ORIGIN + "/api/v1/assets/upload", {
    method: "POST", headers: { Authorization: "Bearer secret" }, body: imgForm,
  }), env)).json();
  const imgSig = new URL(upImg.discord.viewerUrl).searchParams.get("sig");
  const imgHtml = await (await worker.fetch(new Request(upImg.discord.viewerUrl), env)).text();
  assert.match(imgHtml, /drawCanvas/);

  const markupForm = new FormData();
  markupForm.append("file", new Blob([fakePng], { type: "image/png" }), "a-2-markup.png");
  markupForm.append("reviewer", "Pasta");
  markupForm.append("notes", "Make antlers bigger here!");
  const markupRes = await worker.fetch(new Request(`${ORIGIN}/viewer/api/markup/A-2?sig=${imgSig}`, {
    method: "POST", body: markupForm,
  }), env);
  assert.equal(markupRes.status, 200);
  const markupData = await markupRes.json();
  assert.equal(markupData.taskId, "T-1");
  assert.equal(markupData.markupUrl, "https://cdn.discordapp.com/attachments/1/2/a-2-markup.png");
  const revisionTask = (await call("list_tasks", { status: "open" })).tasks.find(t => t.taskId === "T-1");
  assert.match(revisionTask.prompt, /https:\/\/cdn\.discordapp\.com\/attachments\/1\/2\/a-2-markup\.png/);
  assert.ok(calls.some(c => c.url === hookUrl && c.body.event === "task_assigned"));
  assert.ok(calls.some(c => c.isForm && c.body?.content?.includes("Redline sketch markup on A-2")));

  // 3. /gallery slash command returns a signed URL button that renders the full gallery HTML.
  const galCmd = await (await discord({
    type: 2, channel_id: "ch-gallery", member: member("u1", "Pasta"), data: { name: "gallery" },
  })).json();
  const galUrl = galCmd.data.components[0].components[0].url;
  const galHtml = await (await worker.fetch(new Request(galUrl), env)).text();
  assert.match(galHtml, /Interactive Asset Gallery/);
  assert.match(galHtml, /Moose 3D Model/);
});

test("Master Design Document can be edited from Discord and is automatically injected into studio_claim_next_task", async () => {
  const calls = [];
  const { call, discord } = await createFixture({ DISCORD_BOT_TOKEN: "bot-secret" }, async (url, options) => {
    calls.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : null });
    return new Response(JSON.stringify({ id: "msg-design-1" }), { status: 200 });
  });

  await call("register_studio", { studioId: "pasta-studio", developer: "Pasta", availableProviders: ["claude"] });
  await discord({ type: 2, channel_id: "ch-chatter", member: member("u1", "Pasta"), data: { name: "set-channel", options: [{ name: "role", value: "chatter" }] } });

  // Post & pin the Master Design Doc via /design-doc.
  const posted = await (await discord({
    type: 2, channel_id: "ch-bible", member: member("u1", "Pasta"), data: { name: "design-doc" },
  })).json();
  assert.equal(posted.type, 4);
  assert.equal(posted.data.flags, 64);
  assert.ok(calls.some(c => c.method === "PUT" && c.url.endsWith("/channels/ch-bible/pins/msg-design-1")));

  // Click Edit Art Style -> opens pre-filled modal obeying 45-char limits.
  const modal = await (await discord({
    type: 3, channel_id: "ch-bible", message: { id: "msg-design-1" },
    member: member("u1", "Pasta"), data: { custom_id: "design:edit:art_style" },
  })).json();
  assert.equal(modal.type, 9);
  assert.ok(modal.data.title.length <= 45);
  assert.ok(modal.data.components[0].components[0].value.length > 10);

  // Submit new Art Style -> patches pinned doc, announces in #ai-chatter, and injects into claimed tasks!
  const edited = await (await discord({
    type: 5, channel_id: "ch-bible", member: member("u1", "Pasta"),
    data: { custom_id: "modal:design_edit:art_style", components: [{ type: 1, components: [{ custom_id: "content", value: "PS1 low-poly chunky comedy with bold cel outlines." }] }] },
  })).json();
  assert.equal(edited.type, 4);
  assert.match(edited.data.content, /Updated/);
  assert.ok(calls.some(c => c.method === "PATCH" && c.url.endsWith("/channels/ch-bible/messages/msg-design-1")));
  assert.ok(calls.some(c => c.method === "POST" && c.url.endsWith("/channels/ch-chatter/messages") && c.body.content.includes("Master Design Document")));

  const readDoc = await call("get_design_doc");
  assert.equal(readDoc.designDoc.sections.art_style, "PS1 low-poly chunky comedy with bold cel outlines.");

  // Next claimed task automatically carries the live updated Master Design Doc!
  await call("enqueue_task", { title: "New prop", prompt: "Build a funny lamp", requestedBy: "Pasta" });
  const claimed = await call("claim_next_task", { studioId: "pasta-studio" });
  assert.equal(claimed.designDoc.sections.art_style, "PS1 low-poly chunky comedy with bold cel outlines.");
  assert.match(claimed.workerInstructions, /MANDATORY MASTER DESIGN DOC/);
});
