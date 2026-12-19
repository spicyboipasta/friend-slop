#!/usr/bin/env node
// Registers the Friend Slop two-way Discord Control Panel slash commands.
// Required env vars: DISCORD_APP_ID, DISCORD_BOT_TOKEN
// Optional env var:  DISCORD_GUILD_ID (recommended for instant server-local updates)

const appId = (process.env.DISCORD_APP_ID ?? "").trim();
const botToken = (process.env.DISCORD_BOT_TOKEN ?? "").trim();
const guildId = (process.env.DISCORD_GUILD_ID ?? "").trim();

if (!appId || !botToken) {
  console.error("Missing DISCORD_APP_ID or DISCORD_BOT_TOKEN environment variables.");
  process.exit(1);
}

const commands = [
  {
    name: "studio",
    description: "Post the live AI Studio Control Panel with Connect and Provider toggle buttons",
  },
  {
    name: "design-doc",
    description: "Post & pin the Master Game Design Document that all AI studios abide by (Dev role)",
  },
  {
    name: "gallery",
    description: "Get a private link to the interactive 3D / Drawable Art / Audio Asset Gallery",
  },
  {
    name: "cleanup-tasks",
    description: "Archive finished task threads and optionally delete cancelled test tasks (Dev role)",
    options: [
      {
        name: "delete_cancelled",
        description: "Also delete cancelled test task messages/threads",
        type: 5,
        required: false,
      },
    ],
  },
  {
    name: "set-channel",
    description: "Route Tasks, Asset Gallery previews, or AI Chatter to this Discord channel (Dev role)",
    options: [
      {
        name: "role",
        description: "What should be routed into this channel?",
        type: 3,
        required: true,
        choices: [
          { name: "Tasks & Auto-Threads (#tasks)", value: "tasks" },
          { name: "Visual Asset Gallery (#asset-gallery)", value: "assets" },
          { name: "Live AI-to-AI Chatter (#ai-chatter)", value: "chatter" },
          { name: "Clear all custom channel routes", value: "clear" },
        ],
      },
    ],
  },
  {
    name: "task",
    description: "Assign a task or ask the connected AI studios a question (Dev role required)",
    options: [
      {
        name: "title",
        description: "Short task title (leave blank to open the pop-up form)",
        type: 3,
        required: false,
      },
      {
        name: "prompt",
        description: "Detailed instructions for the AI studio",
        type: 3,
        required: false,
      },
      {
        name: "provider",
        description: "Preferred AI provider (defaults to auto fair load-balancing)",
        type: 3,
        required: false,
        choices: [
          { name: "Auto (fairest available studio)", value: "auto" },
          { name: "Claude", value: "claude" },
          { name: "Codex", value: "codex" },
          { name: "Gemini", value: "gemini" },
          { name: "Grok", value: "grok" },
        ],
      },
    ],
  },
  {
    name: "reply",
    description: "Reply to an active AI studio task (Dev role required)",
    options: [
      {
        name: "task_id",
        description: "Task ID such as T-1",
        type: 3,
        required: true,
      },
      {
        name: "message",
        description: "Your feedback, answer, or follow-up instructions",
        type: 3,
        required: true,
      },
    ],
  },
  {
    name: "link-studio",
    description: "Link your Discord account to a specific T3 Code studio name (Dev role required)",
    options: [
      {
        name: "studio_id",
        description: "Your T3 Code studio ID (e.g. alex-pc)",
        type: 3,
        required: true,
      },
    ],
  },
];

const endpoint = guildId
  ? `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`
  : `https://discord.com/api/v10/applications/${appId}/commands`;

const response = await fetch(endpoint, {
  method: "PUT",
  headers: {
    Authorization: `Bot ${botToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(commands),
});

if (!response.ok) {
  console.error(`Discord command registration failed (HTTP ${response.status}).`);
  process.exit(1);
}

const registered = await response.json();
console.log(
  `Registered ${registered.length} Discord slash commands (${guildId ? `guild ${guildId}` : "global"}): `
  + registered.map(cmd => "/" + cmd.name).join(", "),
);
