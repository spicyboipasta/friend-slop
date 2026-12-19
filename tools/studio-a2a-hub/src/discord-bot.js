import { buildViewerUrl, inferMediaKind } from "./asset-viewer.js";
import { DESIGN_SECTIONS, KNOWN_PROVIDERS, summarizeStudio } from "./hub-core.js";

const DISCORD_API = "https://discord.com/api/v10";
const EPHEMERAL_FLAG = 64;
const PROVIDER_LABELS = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  grok: "Grok",
};
const ASSET_TYPE_LABELS = {
  "3d_model": "🧊 3D Model",
  concept_art: "🎨 Concept Art",
  texture: "🖼️ Texture",
  screenshot: "📸 Screenshot",
  ui: "🖥️ UI",
  audio: "🔊 Audio",
};

function labelProvider(name) {
  return PROVIDER_LABELS[name] ?? (name.charAt(0).toUpperCase() + name.slice(1));
}

function labelAssetType(type) {
  return ASSET_TYPE_LABELS[type] ?? type;
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function verifyDiscordSignature(request, rawBody, publicKeyHex) {
  const signatureHex = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  const keyBytes = hexToBytes(publicKeyHex);
  const sigBytes = hexToBytes(signatureHex);
  if (!timestamp || !keyBytes || !sigBytes || keyBytes.length !== 32 || sigBytes.length !== 64) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify("Ed25519", key, sigBytes, message);
  } catch {
    return false;
  }
}

export function hasDevRole(interaction, env) {
  const configured = String(env.DISCORD_DEV_ROLE_ID ?? "")
    .split(",")
    .map(id => id.trim())
    .filter(Boolean);
  if (configured.length === 0) return { allowed: false, reason: "DISCORD_DEV_ROLE_ID is not configured on the hub yet." };
  const roles = interaction.member?.roles;
  if (!Array.isArray(roles)) {
    return { allowed: false, reason: "Run this inside your Discord server (not DMs) with the Dev role." };
  }
  const ok = configured.some(roleId => roles.includes(roleId));
  return ok
    ? { allowed: true }
    : { allowed: false, reason: "You need the **Dev** role in this Discord server to trigger work or change studio controls." };
}

function actorFromInteraction(interaction) {
  const user = interaction.member?.user ?? interaction.user ?? {};
  const discordUserId = String(user.id ?? "");
  const displayName = String(
    interaction.member?.nick
    ?? user.global_name
    ?? user.username
    ?? (discordUserId ? "user-" + discordUserId : "unknown"),
  ).trim();
  const slug = displayName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || ("user-" + discordUserId);
  return { discordUserId, displayName, defaultStudioId: slug + "-studio" };
}

function truncate(text, max) {
  const clean = String(text ?? "").trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + "…";
}

function formatStudioLine(studio) {
  const badge = studio.live
    ? (studio.hasDoorbell ? "🟢 Live ⚡" : "🟢 Live")
    : (studio.connected ? "🟡 Connected (waiting for T3 Code)" : "⚫ Disconnected");
  const providerList = Object.entries(studio.providers ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, on]) => `${on ? "✅" : "⛔"} ${labelProvider(name)}`)
    .join(" · ");
  const activeCount = studio.activeTaskIds?.length ?? 0;
  const activity = activeCount > 0 ? studio.status : (studio.connected ? "Idle — ready" : "Offline");
  return `${badge} **${studio.developer}** (\`${studio.studioId}\`) · ${studio.completedCount ?? 0} done · *${truncate(activity, 70)}*\n↳ ${providerList || "No providers"}`;
}

function formatTaskLine(task) {
  const icon = { queued: "⏳", assigned: "📬", in_progress: "⚙️", completed: "✅", failed: "❌", cancelled: "🛑" }[task.status] ?? "•";
  const target = task.assignedStudioId
    ? `→ **${task.assignedStudioId}** (${labelProvider(task.assignedProvider ?? "auto")})`
    : `(waiting for ${task.requestedProvider === "auto" ? "any live studio" : labelProvider(task.requestedProvider)})`;
  const threadRef = task.discordThreadId ? ` · <#${task.discordThreadId}>` : "";
  return `${icon} **${task.taskId}** ${target} — ${truncate(task.title, 65)} *(by ${task.requestedBy})*${threadRef}`;
}

export function renderPanelPayload(snapshot) {
  const liveCount = snapshot.studios.filter(s => s.live).length;
  const providerSummary = Object.entries(snapshot.availableProviders ?? {})
    .map(([name, count]) => `${count > 0 ? "✅" : "⛔"} **${labelProvider(name)}** (${count})`)
    .join("  ·  ");

  const nextLine = snapshot.nextUpStudioId
    ? `**Next fair-turn studio:** \`${snapshot.nextUpStudioId}\` (via **${labelProvider(snapshot.nextUpProvider)}**)`
    : "**Next fair-turn studio:** *None online yet — connect a T3 Code studio or click Connect below*";

  const ch = snapshot.channels ?? {};
  const channelBits = [
    ch.tasks ? `Tasks → <#${ch.tasks}>` : null,
    ch.assets ? `Gallery → <#${ch.assets}>` : null,
    ch.chatter ? `Chatter → <#${ch.chatter}>` : null,
  ].filter(Boolean);
  const channelLine = channelBits.length > 0 ? `\n**Studio Channels:** ${channelBits.join(" · ")}` : "";

  const studiosValue = snapshot.studios.length > 0
    ? truncate(snapshot.studios.map(formatStudioLine).join("\n\n"), 1020)
    : "*No studios registered yet. Start T3 Code or click **Connect / Disconnect** below to join.*";

  const tasksValue = snapshot.openTasks.length > 0
    ? truncate(snapshot.openTasks.slice(0, 6).map(formatTaskLine).join("\n"), 1020)
    : "*No open tasks right now. Click **Assign Task** or type `/task` to give the studio work.*";

  const fields = [
    { name: `Connected Studios (${liveCount} live / ${snapshot.studios.length} total)`, value: studiosValue },
    { name: `Open Tasks (${snapshot.openTasks.length})`, value: tasksValue },
  ];

  const recentAssets = snapshot.recentAssets ?? [];
  if (recentAssets.length > 0) {
    const assetLines = recentAssets.slice(0, 4).map(a => {
      const icon = { pending: "👀", approved: "✅", changes_requested: "✏️" }[a.status] ?? "•";
      return `${icon} **${a.assetId}** ${labelAssetType(a.assetType)} — ${truncate(a.title, 60)}`;
    }).join("\n");
    fields.push({ name: `Recent Assets (${recentAssets.length})`, value: truncate(assetLines, 1020) });
  }

  const providerButtons = KNOWN_PROVIDERS.map(name => ({
    type: 2,
    style: (snapshot.availableProviders?.[name] ?? 0) > 0 ? 1 : 2,
    label: `Toggle ${labelProvider(name)}`,
    custom_id: `panel:toggle_provider:${name}`,
  }));

  return {
    content: "",
    allowed_mentions: { parse: [] },
    embeds: [{
      title: "🎮 Friend Slop — Live AI Studio Control Panel",
      color: liveCount > 0 ? 0x22c55e : 0x64748b,
      description: `**Available Providers (Live Now):**\n${providerSummary}\n\n${nextLine}${channelLine}`,
      fields,
      footer: { text: "Dev role required to trigger work or toggle controls · Use /set-channel to route Tasks, Gallery & Chatter" },
      timestamp: new Date().toISOString(),
    }],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Connect / Disconnect", custom_id: "panel:toggle_connect" },
          { type: 2, style: 1, label: "Assign Task", custom_id: "panel:new_task" },
          { type: 2, style: 2, label: "My Studio", custom_id: "panel:my_status" },
          { type: 2, style: 2, label: "How to Connect", custom_id: "panel:connect_help" },
          { type: 2, style: 2, label: "Refresh", custom_id: "panel:refresh" },
        ],
      },
      {
        type: 1,
        components: providerButtons,
      },
    ],
  };
}

export function renderPersonalControlsPayload(studio, note = "") {
  const badge = studio.live
    ? (studio.hasDoorbell ? "🟢 Live ⚡ (Instant Doorbell)" : "🟢 Live")
    : (studio.connected ? "🟡 Connected (start T3 Code to receive jobs)" : "⚫ Disconnected");
  const lines = [
    note ? `${note}\n` : "",
    `**Your Studio:** \`${studio.studioId}\` (${studio.developer})`,
    `**Status:** ${badge}`,
    `**Fairness Counter:** ${studio.completedCount ?? 0} completed job(s)`,
    "",
    "Click any button below to toggle your connection or providers (only affects your studio):",
  ].filter(Boolean).join("\n");

  const providerButtons = Object.entries(studio.providers ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 5)
    .map(([name, on]) => ({
      type: 2,
      style: on ? 3 : 4,
      label: `${on ? "ON" : "OFF"}: ${labelProvider(name)}`,
      custom_id: `my:toggle_provider:${name}`,
    }));

  return {
    flags: EPHEMERAL_FLAG,
    content: lines,
    allowed_mentions: { parse: [] },
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: studio.connected ? 4 : 3,
            label: studio.connected ? "Disconnect My Studio" : "Connect My Studio",
            custom_id: "my:toggle_connect",
          },
        ],
      },
      ...(providerButtons.length > 0 ? [{ type: 1, components: providerButtons }] : []),
    ],
  };
}

export function renderTaskCardPayload(task, heading = null) {
  const statusIcon = { queued: "⏳ Queued", assigned: "📬 Assigned", in_progress: "⚙️ Working", completed: "✅ Completed", failed: "❌ Failed", cancelled: "🛑 Cancelled" }[task.status] ?? task.status;
  const color = { queued: 0xf59e0b, assigned: 0x3b82f6, in_progress: 0x3b82f6, completed: 0x22c55e, failed: 0xef4444, cancelled: 0x64748b }[task.status] ?? 0x3b82f6;
  const latestUpdate = task.updates?.at(-1);
  const fields = [
    { name: "Status", value: statusIcon, inline: true },
    {
      name: "Assigned Studio",
      value: task.assignedStudioId
        ? `\`${task.assignedStudioId}\` (${labelProvider(task.assignedProvider ?? "auto")})`
        : `Waiting (${task.requestedProvider === "auto" ? "any live studio" : labelProvider(task.requestedProvider)})`,
      inline: true,
    },
    { name: "Requested By", value: task.requestedBy, inline: true },
  ];
  if (task.resultSummary) {
    fields.push({ name: "Result", value: truncate(task.resultSummary, 1000) });
  } else if (latestUpdate) {
    fields.push({ name: `Latest Update (${latestUpdate.author})`, value: truncate(latestUpdate.text, 1000) });
  }
  const open = !["completed", "failed", "cancelled"].includes(task.status);
  const components = open
    ? [{
      type: 1,
      components: [
        { type: 2, style: 1, label: `Reply to ${task.taskId}`, custom_id: `task:reply:${task.taskId}` },
        { type: 2, style: 4, label: "Cancel Task", custom_id: `task:cancel:${task.taskId}` },
      ],
    }]
    : (task.status === "cancelled"
      ? []
      : [{
        type: 1,
        components: [
          { type: 2, style: 2, label: `🔄 Reopen ${task.taskId}`, custom_id: `task:reopen:${task.taskId}` },
        ],
      }]);
  return {
    content: heading ?? "",
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `${task.taskId}: ${truncate(task.title, 180)}`,
      description: truncate(task.prompt, 1500),
      color,
      fields,
      timestamp: task.updatedAt,
    }],
    components,
  };
}

export function renderAssetCardPayload(asset, { attachmentFilename = null, heading = null, viewerUrl = null } = {}) {
  const statusMap = {
    pending: { label: "👀 Needs Review", color: 0xf59e0b },
    approved: { label: `✅ Approved${asset.reviewedBy ? ` by ${asset.reviewedBy}` : ""}`, color: 0x22c55e },
    changes_requested: { label: `✏️ Changes Requested${asset.reviewedBy ? ` by ${asset.reviewedBy}` : ""}`, color: 0xef4444 },
  };
  const info = statusMap[asset.status] ?? statusMap.pending;
  const kind = asset.mediaKind ?? inferMediaKind(asset.contentType, asset.assetType);
  const fields = [
    { name: "Status", value: info.label, inline: true },
    { name: "Type", value: labelAssetType(asset.assetType), inline: true },
    { name: "Created By", value: asset.author, inline: true },
  ];
  if (asset.repoPath) fields.push({ name: "Game File", value: `\`${asset.repoPath}\``, inline: true });
  if (asset.taskId) fields.push({ name: "Task", value: `**${asset.taskId}**`, inline: true });
  if (asset.reviewNotes) fields.push({ name: "Feedback", value: truncate(asset.reviewNotes, 1000) });

  const embed = {
    title: `${asset.assetId}: ${truncate(asset.title, 180)}`,
    description: asset.description ? truncate(asset.description, 1500) : undefined,
    color: info.color,
    fields,
    timestamp: asset.updatedAt,
  };
  if (attachmentFilename) {
    embed.image = { url: "attachment://" + attachmentFilename };
  } else if (asset.previewImageUrl) {
    embed.image = { url: asset.previewImageUrl };
  } else if (asset.imageUrl && kind === "image") {
    embed.image = { url: asset.imageUrl };
  }

  const buttons = [];
  if (asset.status !== "approved") {
    buttons.push({ type: 2, style: 3, label: "👍 Approve", custom_id: `asset:approve:${asset.assetId}` });
  }
  buttons.push({ type: 2, style: 1, label: "✏️ Request Changes", custom_id: `asset:revise:${asset.assetId}` });
  if (viewerUrl) {
    const viewLabel = kind === "model3d"
      ? "🧊 Open 3D Viewer"
      : (kind === "audio" ? "🔊 Audio Studio" : "🎨 Draw / Markup");
    buttons.push({ type: 2, style: 5, label: viewLabel, url: viewerUrl });
  }

  return {
    content: heading ?? "",
    allowed_mentions: { parse: [] },
    embeds: [embed],
    components: [{ type: 1, components: buttons }],
  };
}

export function renderDesignDocPayload(designDoc) {
  const fields = DESIGN_SECTIONS.map(sec => ({
    name: sec.title,
    value: truncate(designDoc.sections?.[sec.key] ?? "*Not set yet*", 1000),
  }));
  const editButtons = DESIGN_SECTIONS.map(sec => ({
    type: 2,
    style: 2,
    label: sec.title.replace(/^[^\s]+\s+/, "Edit ").slice(0, 26),
    custom_id: `design:edit:${sec.key}`,
  }));
  return {
    content: "",
    allowed_mentions: { parse: [] },
    embeds: [{
      title: "📘 Friend Slop — Master Game Design Document",
      color: 0x6366f1,
      description: "**Source of truth for every connected AI studio.** All AI agents automatically receive and abide by these rules on every task. Devs can click any button below to update a section live!",
      fields,
      footer: { text: `Last updated by ${designDoc.updatedBy ?? "Studio Default"} · Dev role required to edit` },
      timestamp: designDoc.updatedAt ?? new Date().toISOString(),
    }],
    components: [{ type: 1, components: editButtons }],
  };
}

function editDesignSectionModal(sectionKey, currentValue) {
  const sec = DESIGN_SECTIONS.find(s => s.key === sectionKey) ?? { key: sectionKey, title: sectionKey };
  return {
    type: 9,
    data: {
      custom_id: `modal:design_edit:${sec.key}`,
      title: truncate(`Edit ${sec.title.replace(/^[^\s]+\s+/, "")}`, 45),
      components: [{
        type: 1,
        components: [{
          type: 4,
          custom_id: "content",
          label: "Rules & direction AIs must follow",
          style: 2,
          min_length: 2,
          max_length: 1000,
          required: true,
          value: String(currentValue ?? "").slice(0, 1000),
        }],
      }],
    },
  };
}

function ephemeral(content) {
  return { type: 4, data: { flags: EPHEMERAL_FLAG, content, allowed_mentions: { parse: [] } } };
}

export function renderConnectHelpPayload(origin, actor) {
  const mcpUrl = origin + "/mcp";
  const myStudio = actor?.defaultStudioId ?? "yourname-studio";
  const myName = actor?.displayName ?? "YourName";
  return {
    type: 4,
    data: {
      flags: EPHEMERAL_FLAG,
      allowed_mentions: { parse: [] },
      embeds: [{
        title: "📖 How to Connect Your T3 Code Studio",
        color: 0x3b82f6,
        description: "Follow these 4 quick steps so your computer can join the live AI studio and share work fairly with the team.",
        fields: [
          {
            name: "1️⃣ Get the Dev Role & Studio Password",
            value: "Ask the server host in a **private DM** for the **Dev** role and the shared **Studio Password** (`STUDIO_API_TOKEN`). *(Never paste passwords in public Discord channels!)*",
          },
          {
            name: "2️⃣ Claim Your Studio in Discord",
            value: `Click **Connect / Disconnect** on the Control Panel. Discord automatically creates your studio as \`${myStudio}\` using your Discord name. Use the **Toggle** buttons anytime to pick which AI models you want to share.`,
          },
          {
            name: "3️⃣ Clone Repo & Connect T3 Code",
            value:
              "Clone **https://github.com/spicyboipasta/friend-slop**, save the Studio Password in PowerShell, and **restart T3 Code**:\n"
              + "```powershell\n"
              + '$t = Read-Host "Studio Password" -MaskInput\n'
              + '[Environment]::SetEnvironmentVariable("STUDIO_API_TOKEN", $t, "User")\n'
              + "```\n"
              + "Open `friend-slop` in T3 Code and paste:\n"
              + `> Connect me to the \`studio\` MCP server at \`${mcpUrl}\` with header \`Authorization: Bearer \${STUDIO_API_TOKEN}\` (keep \`\${STUDIO_API_TOKEN}\` literal).`,
          },
          {
            name: "4️⃣ Go Live (Instant Doorbell Mode)",
            value:
              "Paste this into T3 Code:\n"
              + `> Create a webhook scheduled task (\`type: "webhook"\`) that calls \`studio_claim_next_task\` for \`${myStudio}\` (developer \`${myName}\`), follows any \`workerInstructions\` returned with the task (including uploading art/3D/audio previews to \`#asset-gallery\` via \`scripts/post-asset-preview.mjs\`), and replies via \`studio_update_task\`; then register its \`webhookUrl\` as \`doorbellUrl\` in \`studio_register_studio\`.\n`
              + "You'll turn **🟢 Live ⚡** on the panel—zero spam when idle, instant wakeup on tasks!",
          },
        ],
        footer: { text: "Your PC stays safe — nobody gets remote control of your computer, only opt-in game tasks." },
      }],
    },
  };
}

function newTaskModal() {
  return {
    type: 9,
    data: {
      custom_id: "modal:new_task",
      title: "Assign Task to Friend Slop Studio",
      components: [
        {
          type: 1,
          components: [{
            type: 4,
            custom_id: "title",
            label: "Short Task Title",
            style: 1,
            min_length: 2,
            max_length: 120,
            required: true,
            placeholder: "e.g., Add toaster explosion sound & physics",
          }],
        },
        {
          type: 1,
          components: [{
            type: 4,
            custom_id: "provider",
            label: "AI Provider (or leave as auto)",
            style: 1,
            max_length: 32,
            required: false,
            value: "auto",
            placeholder: "auto, claude, codex, gemini, or grok",
          }],
        },
        {
          type: 1,
          components: [{
            type: 4,
            custom_id: "prompt",
            label: "What should the AI studio do?",
            style: 2,
            min_length: 2,
            max_length: 2000,
            required: true,
            placeholder: "Describe the feature, bug, question, or review request...",
          }],
        },
      ],
    },
  };
}

function replyTaskModal(taskId) {
  return {
    type: 9,
    data: {
      custom_id: `modal:reply_task:${taskId}`,
      title: `Reply to ${taskId}`,
      components: [{
        type: 1,
        components: [{
          type: 4,
          custom_id: "message",
          label: "Your message to the assigned AI studio",
          style: 2,
          min_length: 1,
          max_length: 2000,
          required: true,
          placeholder: "Give feedback, answer a question, or adjust the task...",
        }],
      }],
    },
  };
}

function reopenTaskModal(taskId) {
  return {
    type: 9,
    data: {
      custom_id: `modal:reopen_task:${taskId}`,
      title: `Reopen ${taskId}`,
      components: [{
        type: 1,
        components: [{
          type: 4,
          custom_id: "message",
          label: "What should the AI change or add?",
          style: 2,
          min_length: 2,
          max_length: 2000,
          required: true,
          placeholder: "Describe the tweak, bug, or follow-up work...",
        }],
      }],
    },
  };
}

function reviseAssetModal(assetId) {
  return {
    type: 9,
    data: {
      custom_id: `modal:revise_asset:${assetId}`,
      title: `Request Changes on ${assetId}`,
      components: [{
        type: 1,
        components: [{
          type: 4,
          custom_id: "notes",
          label: "What should the AI change?",
          style: 2,
          min_length: 2,
          max_length: 1500,
          required: true,
          placeholder: "e.g., Make the moose twice as big and add warm fireplace lighting",
        }],
      }],
    },
  };
}

function modalFields(interaction) {
  const values = {};
  for (const row of interaction.data?.components ?? []) {
    for (const item of row.components ?? []) {
      values[item.custom_id] = item.value ?? "";
    }
  }
  return values;
}

function commandOptions(interaction) {
  const values = {};
  for (const opt of interaction.data?.options ?? []) {
    values[opt.name] = opt.value;
  }
  return values;
}

async function discordRest(env, send, method, path, body) {
  const token = env.DISCORD_BOT_TOKEN;
  if (typeof token !== "string" || !token.trim()) return { ok: false, skipped: true, data: null };
  try {
    const response = await send(DISCORD_API + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
      headers: {
        Authorization: `Bot ${token.trim()}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    if (response.ok && response.status !== 204) {
      try { data = await response.json(); } catch {}
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    console.error("discord_bot_api_failed", err?.name ?? "Error");
    return { ok: false, status: 0, data: null };
  }
}

async function discordPostMultipart(env, send, channelId, payload, files) {
  const token = env.DISCORD_BOT_TOKEN;
  if (typeof token !== "string" || !token.trim()) return { ok: false, skipped: true, data: null };
  try {
    const list = Array.isArray(files) ? files : [files];
    const form = new FormData();
    form.append("payload_json", JSON.stringify(payload));
    list.forEach((fileUpload, idx) => {
      form.append(`files[${idx}]`, new Blob([fileUpload.bytes], { type: fileUpload.contentType }), fileUpload.filename);
    });
    const response = await send(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bot ${token.trim()}` },
      body: form,
    });
    let data = null;
    if (response.ok && response.status !== 204) {
      try { data = await response.json(); } catch {}
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    console.error("discord_multipart_failed", err?.name ?? "Error");
    return { ok: false, status: 0, data: null };
  }
}

export async function postTaskWithThread(task, fallbackChannelId, hub, env, send) {
  const channels = await hub.getChannels();
  const targetChannelId = channels.tasks ?? fallbackChannelId;
  if (!env.DISCORD_BOT_TOKEN || !targetChannelId) return { posted: false };

  const posted = await discordRest(
    env,
    send,
    "POST",
    `/channels/${targetChannelId}/messages`,
    renderTaskCardPayload(task, `📥 **New studio task (${task.taskId})**`),
  );
  if (!posted.ok || !posted.data?.id) return { posted: false };

  const messageId = posted.data.id;
  let threadId = null;
  const threadName = truncate(`${task.taskId} · ${task.title}`, 100);
  const threadRes = await discordRest(
    env,
    send,
    "POST",
    `/channels/${targetChannelId}/messages/${messageId}/threads`,
    { name: threadName, auto_archive_duration: 1440 },
  );
  if (threadRes.ok && threadRes.data?.id) {
    threadId = threadRes.data.id;
  }

  await hub.attachTaskDiscordRefs(task.taskId, {
    discordChannelId: targetChannelId,
    discordMessageId: messageId,
    discordThreadId: threadId,
  });
  await refreshPinnedPanel(hub, env, send);
  return { posted: true, channelId: targetChannelId, messageId, threadId };
}

export async function publishAssetPreview(asset, hub, env, send, fileUpload = null, { origin = null, previewUpload = null } = {}) {
  if (!env.DISCORD_BOT_TOKEN) return { ok: false, skipped: true };
  const snapshot = await hub.getSnapshot();
  const channels = snapshot.channels ?? {};
  const linkedTask = asset.taskId ? await hub.getTask(asset.taskId) : null;
  const taskDestination = linkedTask?.discordThreadId ?? linkedTask?.discordChannelId ?? null;
  const galleryChannelId = channels.assets ?? channels.tasks ?? taskDestination ?? snapshot.panel?.channelId ?? null;
  if (!galleryChannelId) return { ok: false, skipped: true };

  const effectiveOrigin = origin ?? env.STUDIO_PUBLIC_ORIGIN ?? (await hub.getPublicOrigin());
  const viewerUrl = buildViewerUrl(effectiveOrigin, env, asset.assetId);
  const kind = fileUpload ? inferMediaKind(fileUpload.contentType, asset.assetType) : (asset.mediaKind ?? "image");
  const embedImageFile = previewUpload ? previewUpload.filename : (fileUpload && kind === "image" ? fileUpload.filename : null);
  const files = [fileUpload, previewUpload].filter(Boolean);

  const payload = renderAssetCardPayload({ ...asset, mediaKind: kind }, {
    attachmentFilename: embedImageFile,
    heading: `🖼️ **New Asset (${asset.assetId})** from **${asset.author}**`,
    viewerUrl,
  });

  const postTo = channelId => (files.length > 0
    ? discordPostMultipart(env, send, channelId, payload, files)
    : discordRest(env, send, "POST", `/channels/${channelId}/messages`, payload));

  const primary = await postTo(galleryChannelId);
  if (primary.ok && primary.data?.id) {
    const attachments = primary.data.attachments ?? [];
    const primaryAttachment = attachments[0] ?? null;
    const previewAttachment = previewUpload ? (attachments[1] ?? null) : null;
    const cdnImage = kind === "image"
      ? (primaryAttachment?.url ?? primary.data.embeds?.[0]?.image?.url ?? null)
      : (previewAttachment?.url ?? null);
    await hub.attachAssetDiscordRefs(asset.assetId, {
      discordChannelId: galleryChannelId,
      discordMessageId: primary.data.id,
      imageUrl: cdnImage,
      fileUrl: primaryAttachment?.url ?? asset.imageUrl ?? null,
      fileName: fileUpload?.filename ?? primaryAttachment?.filename ?? null,
      contentType: fileUpload?.contentType ?? primaryAttachment?.content_type ?? null,
      mediaKind: kind,
      previewImageUrl: previewAttachment?.url ?? null,
    });
  }

  // Also drop a copy inside the linked task's Discord thread if separate from the gallery.
  if (taskDestination && taskDestination !== galleryChannelId) {
    await postTo(taskDestination);
  }
  await refreshPinnedPanel(hub, env, send);
  return { ok: primary.ok, channelId: galleryChannelId, messageId: primary.data?.id ?? null, viewerUrl };
}

export async function applyAssetApproval(assetId, reviewerName, hub, env, send, { origin = null, skipMessagePatch = false } = {}) {
  const asset = await hub.reviewAsset(assetId, { status: "approved", reviewedBy: reviewerName });
  const effectiveOrigin = origin ?? env.STUDIO_PUBLIC_ORIGIN ?? (await hub.getPublicOrigin());
  const viewerUrl = buildViewerUrl(effectiveOrigin, env, asset.assetId);
  const payload = renderAssetCardPayload(asset, {
    heading: `✅ **${asset.assetId} approved by ${reviewerName}**`,
    viewerUrl,
  });
  if (!skipMessagePatch && asset.discordChannelId && asset.discordMessageId) {
    await discordRest(env, send, "PATCH", `/channels/${asset.discordChannelId}/messages/${asset.discordMessageId}`, payload);
  }
  if (asset.taskId) {
    const linked = await hub.getTask(asset.taskId);
    const dest = linked?.discordThreadId ?? linked?.discordChannelId;
    if (dest && dest !== asset.discordChannelId) {
      await discordRest(env, send, "POST", `/channels/${dest}/messages`, {
        content: `👍 **${reviewerName}** approved asset **${asset.assetId}** (${asset.title})!`,
        allowed_mentions: { parse: [] },
      });
    }
  }
  await refreshPinnedPanel(hub, env, send);
  return { asset, payload };
}

export async function applyAssetRevision(assetId, { reviewer, notes, markupUpload = null, fallbackChannelId = null, requestedByDiscordId = null, origin = null }, hub, env, send) {
  const cleanNotes = String(notes ?? "").trim() || "See attached redline sketch markup.";
  const asset = await hub.reviewAsset(assetId, { status: "changes_requested", reviewedBy: reviewer, notes: cleanNotes });
  const effectiveOrigin = origin ?? env.STUDIO_PUBLIC_ORIGIN ?? (await hub.getPublicOrigin());
  const viewerUrl = buildViewerUrl(effectiveOrigin, env, asset.assetId);

  if (asset.discordChannelId && asset.discordMessageId) {
    await discordRest(
      env,
      send,
      "PATCH",
      `/channels/${asset.discordChannelId}/messages/${asset.discordMessageId}`,
      renderAssetCardPayload(asset, {
        heading: `✏️ **Changes requested on ${asset.assetId} by ${reviewer}**`,
        viewerUrl,
      }),
    );
  }

  let markupUrl = null;
  const channels = await hub.getChannels();
  const galleryCh = channels.assets ?? asset.discordChannelId ?? fallbackChannelId;
  if (markupUpload && galleryCh && env.DISCORD_BOT_TOKEN) {
    const postedMarkup = await discordPostMultipart(env, send, galleryCh, {
      content: `🎨 **Redline sketch markup on ${asset.assetId} (${asset.title})** by **${reviewer}**:\n> ${truncate(cleanNotes, 1500)}`,
      allowed_mentions: { parse: [] },
      embeds: [{
        title: `Markup for ${asset.assetId}: ${truncate(asset.title, 150)}`,
        color: 0xef4444,
        image: { url: "attachment://" + markupUpload.filename },
      }],
    }, markupUpload);
    markupUrl = postedMarkup.data?.attachments?.[0]?.url
      ?? postedMarkup.data?.embeds?.[0]?.image?.url
      ?? null;
  }

  const sketchNote = markupUrl ? `\nAnnotated redline sketch image: ${markupUrl}` : "";
  const linkedTask = asset.taskId ? await hub.getTask(asset.taskId) : null;
  if (linkedTask && !["completed", "failed", "cancelled"].includes(linkedTask.status)) {
    await hub.call("studio_update_task", {
      taskId: linkedTask.taskId,
      author: reviewer,
      text: `Asset revision requested on ${asset.assetId} (${asset.title}): ${cleanNotes}${sketchNote}`,
      fromHuman: true,
    });
    return { asset, task: linkedTask, createdTask: false, markupUrl };
  }

  const enqueueArgs = {
    title: truncate(`Revise ${asset.assetId}: ${asset.title}`, 120),
    prompt: `Human (${reviewer}) requested changes on asset ${asset.assetId} (${asset.title})${asset.repoPath ? ` [${asset.repoPath}]` : ""}:\n\n${cleanNotes}${sketchNote}\n\nAfter updating the asset, publish a new preview via scripts/post-asset-preview.mjs or studio_post_asset_preview.`,
    requestedBy: reviewer,
  };
  if (requestedByDiscordId) enqueueArgs.requestedByDiscordId = requestedByDiscordId;
  const targetChannel = channels.tasks ?? fallbackChannelId ?? asset.discordChannelId;
  if (targetChannel) enqueueArgs.discordChannelId = targetChannel;
  const { task } = await hub.call("studio_enqueue_task", enqueueArgs);
  const routed = await postTaskWithThread(task, fallbackChannelId ?? asset.discordChannelId, hub, env, send);
  return { asset, task, routed, createdTask: true, markupUrl };
}

export async function refreshPinnedPanel(hub, env, send) {
  const snapshot = await hub.getSnapshot();
  if (!snapshot.panel?.channelId || !snapshot.panel?.messageId) return { ok: false, skipped: true };
  const payload = renderPanelPayload(snapshot);
  return discordRest(env, send, "PATCH", `/channels/${snapshot.panel.channelId}/messages/${snapshot.panel.messageId}`, payload);
}

export async function syncDiscordAfterCommit({ name, args, result, hub }, env, send) {
  if (!env.DISCORD_BOT_TOKEN) return;

  const postChatter = async text => {
    const channels = await hub.getChannels();
    if (!channels.chatter) return;
    await discordRest(env, send, "POST", `/channels/${channels.chatter}/messages`, {
      content: truncate(text, 2000),
      allowed_mentions: { parse: [] },
    });
  };

  // Mirror public agent-to-agent chatter into configured #ai-chatter channel (filtered by project if configured).
  if (name === "studio_post_message" && result.message && !result.message.toAgentId) {
    const requiredProject = String(env.DISCORD_CHATTER_PROJECT ?? "").trim().toLowerCase();
    const messageProject = String(result.message.project ?? "").trim().toLowerCase();
    if (requiredProject && messageProject !== requiredProject) return;
    const m = result.message;
    const header = `**#${m.channel} · ${m.developer} · ${m.agentId}${m.threadId ? ` · thread ${m.threadId}` : ""}**`;
    await postChatter(`${header}\n${m.text}`);
    return;
  }

  // Auto-broadcast file locks, contracts, and peer reviews into #ai-chatter so humans can watch AIs coordinate live.
  if (name === "studio_claim_lock" && result.lock) {
    await postChatter(`🔒 **${result.lock.developer}** (\`${result.lock.agentId}\`) locked \`${result.lock.path}\` — *${result.lock.reason}*`);
    return;
  }
  if (name === "studio_release_lock" && result.released) {
    await postChatter(`🔓 \`${args.agentId}\` released lock on \`${result.path}\``);
    return;
  }
  if (name === "studio_propose_contract" && result.contract) {
    await postChatter(`📜 \`${result.contract.proposedBy}\` proposed contract **${result.contract.contractId} v${result.contract.version}** — *${result.contract.summary}*`);
    return;
  }
  if (name === "studio_review_contract" && result.contract) {
    await postChatter(`⚖️ \`${args.reviewer}\` voted **${args.decision}** on contract **${result.contract.contractId} v${result.contract.version}**${args.notes ? ` — *${args.notes}*` : ""}`);
    return;
  }
  if (name === "studio_request_review" && result.review) {
    await postChatter(`🔍 \`${result.review.authorAgent}\` requested peer review from \`${result.review.targetReviewer}\` on **${result.review.branchOrRef}** (${result.review.files.length} file(s)) — *${result.review.summary}*`);
    return;
  }
  if (name === "studio_submit_review" && result.review) {
    await postChatter(`✅ \`${result.review.reviewer}\` finished peer review on **${result.review.branchOrRef}**: **${result.review.verdict}**`);
    return;
  }
  if (name === "studio_claim_next_task" && result.task) {
    const dest = result.task.discordThreadId ? ` → <#${result.task.discordThreadId}>` : "";
    await postChatter(`🚀 \`${result.task.assignedStudioId}\` picked up **${result.task.taskId}: ${result.task.title}** using **${labelProvider(result.task.assignedProvider ?? "auto")}**${dest}`);
  }

  // Publish URL-based asset preview via MCP studio_post_asset_preview.
  if (name === "studio_post_asset_preview" && result.asset && !hub._suppressAssetAutoPublish) {
    await publishAssetPreview(result.asset, hub, env, send, null);
    return;
  }

  // Post AI task updates into the task's dedicated thread, update main #tasks card, and auto-archive when finished!
  if (name === "studio_update_task" && result.task && !args.fromHuman) {
    const task = result.task;
    const isTerminal = ["completed", "cancelled", "failed"].includes(task.status);
    const heading = task.status === "completed"
      ? `✅ **${task.taskId} finished** by \`${task.assignedStudioId ?? result.update.author}\``
      : (task.status === "failed"
        ? `❌ **${task.taskId} hit an error**`
        : `💬 **Update on ${task.taskId}** from **${result.update.author}**`);

    const targetChannel = task.discordThreadId ?? task.discordChannelId;
    if (targetChannel) {
      await discordRest(
        env,
        send,
        "POST",
        `/channels/${targetChannel}/messages`,
        renderTaskCardPayload(task, heading),
      );
    }

    // Keep the main task card in #tasks up-to-date too!
    if (task.discordChannelId && task.discordMessageId) {
      await discordRest(
        env,
        send,
        "PATCH",
        `/channels/${task.discordChannelId}/messages/${task.discordMessageId}`,
        renderTaskCardPayload(task, heading),
      );
    }

    // Archive finished/cancelled/failed threads LAST so the final post doesn't re-open them.
    if (task.discordThreadId && isTerminal) {
      const prefix = task.status === "completed" ? "✅" : (task.status === "failed" ? "❌" : "🛑");
      await discordRest(env, send, "PATCH", `/channels/${task.discordThreadId}`, {
        name: truncate(`${prefix} ${task.taskId} · ${task.title}`, 100),
        archived: true,
      });
    }
  }

  if (["studio_register_studio", "studio_set_studio_controls", "studio_remove_studio", "studio_enqueue_task", "studio_claim_next_task", "studio_update_task"].includes(name)) {
    await refreshPinnedPanel(hub, env, send);
  }
}

async function resolveUserStudioId(hub, actor) {
  const existing = await hub.findStudioByDiscordUser(actor.discordUserId, actor.displayName);
  return existing?.studioId ?? actor.defaultStudioId;
}

export async function handleDiscordInteraction(request, hub, env, send) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const rawBody = await request.text();
  if (!await verifyDiscordSignature(request, rawBody, env.DISCORD_PUBLIC_KEY)) {
    return new Response("Invalid signature", { status: 401 });
  }

  let interaction;
  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Discord endpoint verification ping.
  if (interaction.type === 1) {
    return Response.json({ type: 1 });
  }

  const actor = actorFromInteraction(interaction);
  const channelId = interaction.channel_id ?? interaction.channel?.id ?? null;
  const origin = new URL(request.url).origin;

  // Slash commands (type 2).
  if (interaction.type === 2) {
    const command = interaction.data?.name;
    const roleCheck = hasDevRole(interaction, env);
    if (!roleCheck.allowed) return Response.json(ephemeral(`🔒 ${roleCheck.reason}`));
    await hub.setPublicOrigin(origin);

    if (command === "studio") {
      const snapshot = await hub.getSnapshot();
      const payload = renderPanelPayload(snapshot);
      if (env.DISCORD_BOT_TOKEN && channelId) {
        const posted = await discordRest(env, send, "POST", `/channels/${channelId}/messages`, payload);
        if (posted.ok && posted.data?.id) {
          await hub.setPanel(channelId, posted.data.id);
          return Response.json(ephemeral("✅ Live Studio Control Panel posted below! Pin it so your team can always find it."));
        }
      }
      return Response.json({ type: 4, data: payload });
    }

    if (command === "design-doc") {
      const designDoc = await hub.getDesignDoc();
      const payload = renderDesignDocPayload(designDoc);
      if (env.DISCORD_BOT_TOKEN && channelId) {
        const posted = await discordRest(env, send, "POST", `/channels/${channelId}/messages`, payload);
        if (posted.ok && posted.data?.id) {
          await hub.setDesignPanel(channelId, posted.data.id);
          await discordRest(env, send, "PUT", `/channels/${channelId}/pins/${posted.data.id}`).catch(() => {});
          return Response.json(ephemeral("📘 Posted & pinned the live Master Design Document below! Every AI studio automatically follows it."));
        }
      }
      return Response.json({ type: 4, data: payload });
    }

    if (command === "gallery") {
      const galleryUrl = buildViewerUrl(origin, env);
      if (!galleryUrl) return Response.json(ephemeral("Viewer link is unavailable (STUDIO_API_TOKEN not set)."));
      return Response.json({
        type: 4,
        data: {
          flags: EPHEMERAL_FLAG,
          content: "🖼️ Open the interactive **Friend Slop Asset Gallery** to spin 3D `.glb` models, draw redline sketches on art/screenshots, and play audio!",
          allowed_mentions: { parse: [] },
          components: [{
            type: 1,
            components: [{ type: 2, style: 5, label: "🖼️ Open Interactive Asset Gallery", url: galleryUrl }],
          }],
        },
      });
    }

    if (command === "cleanup-tasks") {
      const opts = commandOptions(interaction);
      const deleteCancelled = Boolean(opts.delete_cancelled);
      const all = await hub.listAllTasks();
      let archived = 0;
      let deleted = 0;
      for (const task of all) {
        if (!["completed", "failed", "cancelled"].includes(task.status)) continue;
        if (deleteCancelled && task.status === "cancelled") {
          if (task.discordThreadId) {
            await discordRest(env, send, "DELETE", `/channels/${task.discordThreadId}`);
          }
          if (task.discordChannelId && task.discordMessageId) {
            const del = await discordRest(env, send, "DELETE", `/channels/${task.discordChannelId}/messages/${task.discordMessageId}`);
            if (del.ok) deleted++;
          }
          continue;
        }
        if (task.discordChannelId && task.discordMessageId) {
          const prefix = task.status === "completed" ? "✅" : (task.status === "failed" ? "❌" : "🛑");
          await discordRest(
            env,
            send,
            "PATCH",
            `/channels/${task.discordChannelId}/messages/${task.discordMessageId}`,
            renderTaskCardPayload(task, `${prefix} **${task.taskId} ${task.status}**`),
          );
        }
        if (task.discordThreadId) {
          const prefix = task.status === "completed" ? "✅" : (task.status === "failed" ? "❌" : "🛑");
          const res = await discordRest(env, send, "PATCH", `/channels/${task.discordThreadId}`, {
            name: truncate(`${prefix} ${task.taskId} · ${task.title}`, 100),
            archived: true,
          });
          if (res.ok) archived++;
        }
      }
      await refreshPinnedPanel(hub, env, send);
      const summary = deleteCancelled
        ? `🧹 Archived **${archived}** finished thread(s) and deleted **${deleted}** cancelled test task(s).`
        : `🧹 Archived **${archived}** finished task thread(s) and updated their cards in #tasks!`;
      return Response.json(ephemeral(summary));
    }

    if (command === "set-channel") {
      const opts = commandOptions(interaction);
      const role = String(opts.role ?? "").trim().toLowerCase();
      if (!["tasks", "assets", "chatter", "clear"].includes(role)) {
        return Response.json(ephemeral("Choose role: `tasks`, `assets`, `chatter`, or `clear`."));
      }
      await hub.setChannel(role, channelId);
      await refreshPinnedPanel(hub, env, send);
      if (role === "clear") {
        return Response.json(ephemeral("🧹 Reset studio channel routing back to default."));
      }
      const labels = {
        tasks: "📥 All new **Tasks & Auto-Threads** will now open in this channel!",
        assets: "🖼️ All **Visual Asset Previews** (screenshots, 3D models, art) will now post in this channel!",
        chatter: "💬 All live **AI-to-AI Chatter** will now mirror into this channel!",
      };
      return Response.json(ephemeral(labels[role]));
    }

    if (command === "task") {
      const opts = commandOptions(interaction);
      if (!opts.title && !opts.prompt) return Response.json(newTaskModal());
      const title = String(opts.title ?? opts.prompt).slice(0, 120);
      const prompt = String(opts.prompt ?? opts.title);
      const requestedProvider = String(opts.provider ?? "auto").trim().toLowerCase() || "auto";
      const channels = await hub.getChannels();
      const { task } = await hub.call("studio_enqueue_task", {
        title,
        prompt,
        requestedBy: actor.displayName,
        requestedByDiscordId: actor.discordUserId || undefined,
        requestedProvider,
        discordChannelId: (channels.tasks ?? channelId) || undefined,
      });
      const routed = await postTaskWithThread(task, channelId, hub, env, send);
      if (routed.posted) {
        const dest = routed.threadId ? `<#${routed.threadId}>` : `<#${routed.channelId}>`;
        const who = task.assignedStudioId ? ` → assigned to \`${task.assignedStudioId}\` (${labelProvider(task.assignedProvider)})` : " (queued)";
        return Response.json(ephemeral(`✅ Created **${task.taskId}: ${task.title}**${who}\nOpen thread: ${dest}`));
      }
      return Response.json({ type: 4, data: renderTaskCardPayload(task, `📥 **New studio task created (${task.taskId})**`) });
    }

    if (command === "reply") {
      const opts = commandOptions(interaction);
      const taskId = String(opts.task_id ?? "").trim().toUpperCase();
      const message = String(opts.message ?? "").trim();
      if (!taskId || !message) return Response.json(ephemeral("Provide both `task_id` (like `T-1`) and `message`."));
      try {
        const { task } = await hub.call("studio_update_task", {
          taskId,
          author: actor.displayName,
          text: message,
          fromHuman: true,
        });
        return Response.json({ type: 4, data: renderTaskCardPayload(task, `💬 **${actor.displayName} replied to ${task.taskId}**`) });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ ${err.message}`));
      }
    }

    if (command === "link-studio") {
      const opts = commandOptions(interaction);
      const targetStudioId = String(opts.studio_id ?? actor.defaultStudioId).trim();
      const { studio } = await hub.call("studio_set_studio_controls", {
        studioId: targetStudioId,
        developer: actor.displayName,
        discordUserId: actor.discordUserId || undefined,
        connected: true,
      });
      return Response.json({
        type: 4,
        data: renderPersonalControlsPayload(studio, `🔗 Linked your Discord account to studio \`${studio.studioId}\`.`),
      });
    }

    return Response.json(ephemeral("Unknown command."));
  }

  // Button clicks (type 3).
  if (interaction.type === 3) {
    const customId = String(interaction.data?.custom_id ?? "");

    // Capture the panel messageId automatically whenever someone clicks a button on the panel!
    if (customId.startsWith("panel:") && channelId && interaction.message?.id) {
      await hub.setPanel(channelId, interaction.message.id);
    }

    if (customId === "panel:refresh") {
      const snapshot = await hub.getSnapshot();
      return Response.json({ type: 7, data: renderPanelPayload(snapshot) });
    }

    if (customId === "panel:connect_help") {
      return Response.json(renderConnectHelpPayload(new URL(request.url).origin, actor));
    }

    const roleCheck = hasDevRole(interaction, env);
    if (!roleCheck.allowed) return Response.json(ephemeral(`🔒 ${roleCheck.reason}`));
    await hub.setPublicOrigin(origin);

    if (customId === "panel:new_task") {
      return Response.json(newTaskModal());
    }

    if (customId === "panel:my_status") {
      const studioId = await resolveUserStudioId(hub, actor);
      const existing = await hub.findStudioByDiscordUser(actor.discordUserId, actor.displayName);
      const studio = existing
        ? summarizeStudio(existing, hub.now())
        : (await hub.call("studio_set_studio_controls", {
          studioId,
          developer: actor.displayName,
          discordUserId: actor.discordUserId || undefined,
          connected: false,
        })).studio;
      return Response.json({ type: 4, data: renderPersonalControlsPayload(studio) });
    }

    if (customId === "panel:toggle_connect") {
      const studioId = await resolveUserStudioId(hub, actor);
      await hub.call("studio_set_studio_controls", {
        studioId,
        developer: actor.displayName,
        discordUserId: actor.discordUserId || undefined,
        toggleConnected: true,
      });
      const snapshot = await hub.getSnapshot();
      return Response.json({ type: 7, data: renderPanelPayload(snapshot) });
    }

    if (customId.startsWith("panel:toggle_provider:")) {
      const providerName = customId.slice("panel:toggle_provider:".length);
      const studioId = await resolveUserStudioId(hub, actor);
      try {
        await hub.call("studio_set_studio_controls", {
          studioId,
          developer: actor.displayName,
          discordUserId: actor.discordUserId || undefined,
          toggleProvider: providerName,
        });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ ${err.message}`));
      }
      const snapshot = await hub.getSnapshot();
      return Response.json({ type: 7, data: renderPanelPayload(snapshot) });
    }

    if (customId === "my:toggle_connect") {
      const studioId = await resolveUserStudioId(hub, actor);
      const { studio } = await hub.call("studio_set_studio_controls", {
        studioId,
        developer: actor.displayName,
        discordUserId: actor.discordUserId || undefined,
        toggleConnected: true,
      });
      return Response.json({
        type: 7,
        data: renderPersonalControlsPayload(studio, studio.connected ? "🟢 Connected your studio." : "⚫ Disconnected your studio."),
      });
    }

    if (customId.startsWith("my:toggle_provider:")) {
      const providerName = customId.slice("my:toggle_provider:".length);
      const studioId = await resolveUserStudioId(hub, actor);
      const { studio } = await hub.call("studio_set_studio_controls", {
        studioId,
        developer: actor.displayName,
        discordUserId: actor.discordUserId || undefined,
        toggleProvider: providerName,
      });
      const enabled = Boolean(studio.providers?.[providerName]);
      return Response.json({
        type: 7,
        data: renderPersonalControlsPayload(
          studio,
          `${enabled ? "✅" : "⛔"} **${labelProvider(providerName)}** is now **${enabled ? "ON" : "OFF"}** for your studio.`,
        ),
      });
    }

    if (customId.startsWith("task:reply:")) {
      const taskId = customId.slice("task:reply:".length);
      return Response.json(replyTaskModal(taskId));
    }

    if (customId.startsWith("task:reopen:")) {
      const taskId = customId.slice("task:reopen:".length);
      return Response.json(reopenTaskModal(taskId));
    }

    if (customId.startsWith("task:cancel:")) {
      const taskId = customId.slice("task:cancel:".length);
      try {
        const { task } = await hub.call("studio_update_task", {
          taskId,
          author: actor.displayName,
          text: `Cancelled from Discord by ${actor.displayName}`,
          status: "cancelled",
          fromHuman: true,
        });
        const cancelledPayload = renderTaskCardPayload(task, `🛑 **${task.taskId} cancelled by ${actor.displayName}**`);
        if (task.discordChannelId && task.discordMessageId && interaction.message?.id !== task.discordMessageId) {
          await discordRest(env, send, "PATCH", `/channels/${task.discordChannelId}/messages/${task.discordMessageId}`, cancelledPayload);
        }
        if (task.discordThreadId) {
          await discordRest(env, send, "PATCH", `/channels/${task.discordThreadId}`, {
            name: truncate(`🛑 ${task.taskId} · ${task.title}`, 100),
            archived: true,
          });
        }
        return Response.json({ type: 7, data: cancelledPayload });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ ${err.message}`));
      }
    }

    if (customId.startsWith("design:edit:")) {
      const sectionKey = customId.slice("design:edit:".length);
      if (channelId && interaction.message?.id) {
        await hub.setDesignPanel(channelId, interaction.message.id);
      }
      const designDoc = await hub.getDesignDoc();
      return Response.json(editDesignSectionModal(sectionKey, designDoc.sections?.[sectionKey] ?? ""));
    }

    if (customId.startsWith("asset:approve:")) {
      const assetId = customId.slice("asset:approve:".length);
      try {
        const { payload } = await applyAssetApproval(assetId, actor.displayName, hub, env, send, {
          origin,
          skipMessagePatch: true,
        });
        return Response.json({ type: 7, data: payload });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ ${err.message}`));
      }
    }

    if (customId.startsWith("asset:revise:")) {
      const assetId = customId.slice("asset:revise:".length);
      return Response.json(reviseAssetModal(assetId));
    }

    return Response.json(ephemeral("Unknown button action."));
  }

  // Modal form submissions (type 5).
  if (interaction.type === 5) {
    const roleCheck = hasDevRole(interaction, env);
    if (!roleCheck.allowed) return Response.json(ephemeral(`🔒 ${roleCheck.reason}`));
    await hub.setPublicOrigin(origin);

    const customId = String(interaction.data?.custom_id ?? "");
    const fields = modalFields(interaction);

    if (customId === "modal:new_task") {
      const requestedProvider = (fields.provider ?? "auto").trim().toLowerCase() || "auto";
      try {
        const channels = await hub.getChannels();
        const { task } = await hub.call("studio_enqueue_task", {
          title: fields.title,
          prompt: fields.prompt,
          requestedBy: actor.displayName,
          requestedByDiscordId: actor.discordUserId || undefined,
          requestedProvider,
          discordChannelId: (channels.tasks ?? channelId) || undefined,
        });
        const routed = await postTaskWithThread(task, channelId, hub, env, send);
        if (routed.posted) {
          const dest = routed.threadId ? `<#${routed.threadId}>` : `<#${routed.channelId}>`;
          const who = task.assignedStudioId ? ` → assigned to \`${task.assignedStudioId}\` (${labelProvider(task.assignedProvider)})` : " (queued)";
          return Response.json(ephemeral(`✅ Created **${task.taskId}: ${task.title}**${who}\nOpen thread: ${dest}`));
        }
        return Response.json({ type: 4, data: renderTaskCardPayload(task, `📥 **New studio task created (${task.taskId})**`) });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ Could not create task: ${err.message}`));
      }
    }

    if (customId.startsWith("modal:design_edit:")) {
      const sectionKey = customId.slice("modal:design_edit:".length);
      try {
        const updated = await hub.updateDesignSection(sectionKey, fields.content, actor.displayName);
        const panel = await hub.getDesignPanel();
        if (panel?.channelId && panel?.messageId) {
          await discordRest(env, send, "PATCH", `/channels/${panel.channelId}/messages/${panel.messageId}`, renderDesignDocPayload(updated));
        }
        const channels = await hub.getChannels();
        const sec = DESIGN_SECTIONS.find(s => s.key === sectionKey);
        if (channels.chatter) {
          await discordRest(env, send, "POST", `/channels/${channels.chatter}/messages`, {
            content: `📘 **${actor.displayName}** updated the Master Design Document (**${sec?.title ?? sectionKey}**) — all AI studios will automatically follow this on their next task!`,
            allowed_mentions: { parse: [] },
          });
        }
        return Response.json(ephemeral(`✅ Updated **${sec?.title ?? sectionKey}** in the Master Design Document! All connected AI studios now follow it automatically.`));
      } catch (err) {
        return Response.json(ephemeral(`⚠️ Could not update design doc: ${err.message}`));
      }
    }

    if (customId.startsWith("modal:reopen_task:")) {
      const taskId = customId.slice("modal:reopen_task:".length);
      try {
        const task = await hub.reopenTask(taskId, { author: actor.displayName, text: fields.message });
        const reopenedPayload = renderTaskCardPayload(task, `🔄 **${task.taskId} reopened by ${actor.displayName}**`);
        if (task.discordThreadId) {
          await discordRest(env, send, "PATCH", `/channels/${task.discordThreadId}`, {
            name: truncate(`${task.taskId} · ${task.title}`, 100),
            archived: false,
          });
          await discordRest(env, send, "POST", `/channels/${task.discordThreadId}/messages`, reopenedPayload);
        }
        if (task.discordChannelId && task.discordMessageId) {
          await discordRest(env, send, "PATCH", `/channels/${task.discordChannelId}/messages/${task.discordMessageId}`, reopenedPayload);
        }
        await refreshPinnedPanel(hub, env, send);
        const dest = task.discordThreadId ? `<#${task.discordThreadId}>` : `**${task.taskId}**`;
        return Response.json(ephemeral(`🔄 Reopened ${dest} and rang the studio doorbell!`));
      } catch (err) {
        return Response.json(ephemeral(`⚠️ Could not reopen task: ${err.message}`));
      }
    }

    if (customId.startsWith("modal:reply_task:")) {
      const taskId = customId.slice("modal:reply_task:".length);
      try {
        const { task } = await hub.call("studio_update_task", {
          taskId,
          author: actor.displayName,
          text: fields.message,
          fromHuman: true,
        });
        return Response.json({ type: 4, data: renderTaskCardPayload(task, `💬 **${actor.displayName} replied to ${task.taskId}**`) });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ Could not post reply: ${err.message}`));
      }
    }

    if (customId.startsWith("modal:revise_asset:")) {
      const assetId = customId.slice("modal:revise_asset:".length);
      const notes = String(fields.notes ?? "").trim();
      try {
        const outcome = await applyAssetRevision(assetId, {
          reviewer: actor.displayName,
          notes,
          fallbackChannelId: channelId,
          requestedByDiscordId: actor.discordUserId || undefined,
          origin,
        }, hub, env, send);
        if (!outcome.createdTask) {
          const dest = outcome.task.discordThreadId ? `<#${outcome.task.discordThreadId}>` : `**${outcome.task.taskId}**`;
          return Response.json(ephemeral(`✏️ Sent your revision notes to ${dest} and rang the studio doorbell!`));
        }
        const dest = outcome.routed?.threadId
          ? `<#${outcome.routed.threadId}>`
          : (outcome.routed?.channelId ? `<#${outcome.routed.channelId}>` : `**${outcome.task.taskId}**`);
        return Response.json(ephemeral(`✏️ Created revision task **${outcome.task.taskId}** and rang the studio doorbell! Follow along in ${dest}`));
      } catch (err) {
        return Response.json(ephemeral(`⚠️ Could not request revision: ${err.message}`));
      }
    }
  }

  return Response.json(ephemeral("Unsupported Discord interaction."));
}
