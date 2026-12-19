import { KNOWN_PROVIDERS, summarizeStudio } from "./hub-core.js";

const DISCORD_API = "https://discord.com/api/v10";
const EPHEMERAL_FLAG = 64;
const PROVIDER_LABELS = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  grok: "Grok",
};

function labelProvider(name) {
  return PROVIDER_LABELS[name] ?? (name.charAt(0).toUpperCase() + name.slice(1));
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
  return `${icon} **${task.taskId}** ${target} — ${truncate(task.title, 70)} *(by ${task.requestedBy})*`;
}

export function renderPanelPayload(snapshot) {
  const liveCount = snapshot.studios.filter(s => s.live).length;
  const providerSummary = Object.entries(snapshot.availableProviders ?? {})
    .map(([name, count]) => `${count > 0 ? "✅" : "⛔"} **${labelProvider(name)}** (${count})`)
    .join("  ·  ");

  const nextLine = snapshot.nextUpStudioId
    ? `**Next fair-turn studio:** \`${snapshot.nextUpStudioId}\` (via **${labelProvider(snapshot.nextUpProvider)}**)`
    : "**Next fair-turn studio:** *None online yet — connect a T3 Code studio or click Connect below*";

  const studiosValue = snapshot.studios.length > 0
    ? truncate(snapshot.studios.map(formatStudioLine).join("\n\n"), 1020)
    : "*No studios registered yet. Start T3 Code or click **Connect / Disconnect** below to join.*";

  const tasksValue = snapshot.openTasks.length > 0
    ? truncate(snapshot.openTasks.slice(0, 6).map(formatTaskLine).join("\n"), 1020)
    : "*No open tasks right now. Click **Assign Task** or type `/task` to give the studio work.*";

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
      description: `**Available Providers (Live Now):**\n${providerSummary}\n\n${nextLine}`,
      fields: [
        { name: `Connected Studios (${liveCount} live / ${snapshot.studios.length} total)`, value: studiosValue },
        { name: `Open Tasks (${snapshot.openTasks.length})`, value: tasksValue },
      ],
      footer: { text: "Dev role required to trigger work or toggle controls · Provider buttons toggle your own studio" },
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
  const badge = studio.live ? "🟢 Live" : (studio.connected ? "🟡 Connected (start T3 Code to receive jobs)" : "⚫ Disconnected");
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
    components: open ? [{
      type: 1,
      components: [
        { type: 2, style: 1, label: `Reply to ${task.taskId}`, custom_id: `task:reply:${task.taskId}` },
        { type: 2, style: 4, label: "Cancel Task", custom_id: `task:cancel:${task.taskId}` },
      ],
    }] : [],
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
              + `> Create a webhook scheduled task (\`type: "webhook"\`) that calls \`studio_claim_next_task\` for \`${myStudio}\` (developer \`${myName}\`), works on assigned Discord tasks with the chosen provider, and replies via \`studio_update_task\`; then register its \`webhookUrl\` as \`doorbellUrl\` in \`studio_register_studio\`.\n`
              + "You'll turn **🟢 Live ⚡** on the panel—zero spam when idle, instant wakeup on tasks! Click **Connect / Disconnect** anytime to pause.",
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
  if (typeof token !== "string" || !token.trim()) return { ok: false, skipped: true };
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
    return { ok: response.ok, status: response.status };
  } catch (err) {
    console.error("discord_bot_api_failed", err?.name ?? "Error");
    return { ok: false, status: 0 };
  }
}

export async function refreshPinnedPanel(hub, env, send) {
  const snapshot = await hub.getSnapshot();
  if (!snapshot.panel?.channelId || !snapshot.panel?.messageId) return { ok: false, skipped: true };
  const payload = renderPanelPayload(snapshot);
  return discordRest(env, send, "PATCH", `/channels/${snapshot.panel.channelId}/messages/${snapshot.panel.messageId}`, payload);
}

export async function syncDiscordAfterCommit({ name, args, result, hub }, env, send) {
  if (!env.DISCORD_BOT_TOKEN) return;
  if (name === "studio_update_task" && result.task?.discordChannelId && !args.fromHuman) {
    const heading = result.task.status === "completed"
      ? `✅ **${result.task.taskId} finished** by \`${result.task.assignedStudioId ?? result.update.author}\``
      : (result.task.status === "failed"
        ? `❌ **${result.task.taskId} hit an error**`
        : `💬 **Update on ${result.task.taskId}** from **${result.update.author}**`);
    await discordRest(
      env,
      send,
      "POST",
      `/channels/${result.task.discordChannelId}/messages`,
      renderTaskCardPayload(result.task, heading),
    );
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

  // Slash commands (type 2).
  if (interaction.type === 2) {
    const command = interaction.data?.name;
    const roleCheck = hasDevRole(interaction, env);
    if (!roleCheck.allowed) return Response.json(ephemeral(`🔒 ${roleCheck.reason}`));

    if (command === "studio") {
      const snapshot = await hub.getSnapshot();
      const payload = renderPanelPayload(snapshot);
      // If bot token is available, post directly via REST so we know the exact messageId for live auto-updates.
      if (env.DISCORD_BOT_TOKEN && channelId) {
        try {
          const res = await send(`${DISCORD_API}/channels/${channelId}/messages`, {
            method: "POST",
            redirect: "manual",
            signal: AbortSignal.timeout(4000),
            headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}`, "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (res.ok) {
            const posted = await res.json();
            if (posted?.id) await hub.setPanel(channelId, posted.id);
            return Response.json(ephemeral("✅ Live Studio Control Panel posted below! Pin it so your team can always find it."));
          }
        } catch (err) {
          console.error("discord_panel_post_failed", err?.name ?? "Error");
        }
      }
      return Response.json({ type: 4, data: payload });
    }

    if (command === "task") {
      const opts = commandOptions(interaction);
      if (!opts.title && !opts.prompt) return Response.json(newTaskModal());
      const title = String(opts.title ?? opts.prompt).slice(0, 120);
      const prompt = String(opts.prompt ?? opts.title);
      const requestedProvider = String(opts.provider ?? "auto").trim().toLowerCase() || "auto";
      const { task } = await hub.call("studio_enqueue_task", {
        title,
        prompt,
        requestedBy: actor.displayName,
        requestedByDiscordId: actor.discordUserId || undefined,
        requestedProvider,
        discordChannelId: channelId || undefined,
      });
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
        return Response.json({ type: 7, data: renderTaskCardPayload(task, `🛑 **${task.taskId} cancelled by ${actor.displayName}**`) });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ ${err.message}`));
      }
    }

    return Response.json(ephemeral("Unknown button action."));
  }

  // Modal form submissions (type 5).
  if (interaction.type === 5) {
    const roleCheck = hasDevRole(interaction, env);
    if (!roleCheck.allowed) return Response.json(ephemeral(`🔒 ${roleCheck.reason}`));

    const customId = String(interaction.data?.custom_id ?? "");
    const fields = modalFields(interaction);

    if (customId === "modal:new_task") {
      const requestedProvider = (fields.provider ?? "auto").trim().toLowerCase() || "auto";
      try {
        const { task } = await hub.call("studio_enqueue_task", {
          title: fields.title,
          prompt: fields.prompt,
          requestedBy: actor.displayName,
          requestedByDiscordId: actor.discordUserId || undefined,
          requestedProvider,
          discordChannelId: channelId || undefined,
        });
        return Response.json({ type: 4, data: renderTaskCardPayload(task, `📥 **New studio task created (${task.taskId})**`) });
      } catch (err) {
        return Response.json(ephemeral(`⚠️ Could not create task: ${err.message}`));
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
  }

  return Response.json(ephemeral("Unsupported Discord interaction."));
}
