#!/usr/bin/env node
// Uploads a local PNG, JPEG, or WebP game asset preview directly to the Discord Asset Gallery.
// Usage:
//   node scripts/post-asset-preview.mjs --file preview.png --title "Moose Room" --author "Pasta (claude)" --type screenshot --task T-2 --repo-path game/scenes/world/moose_room.tscn

import { readFile } from "node:fs/promises";
import { extname, basename } from "node:path";

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else {
      out[key] = "true";
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const token = (process.env.FRIEND_SLOP_STUDIO_TOKEN ?? process.env.STUDIO_API_TOKEN ?? "").trim();
const hubUrl = (args.hub ?? process.env.STUDIO_HUB_URL ?? "https://friend-slop-hub.studio-a2a-hub.workers.dev").replace(/\/+$/, "");

if (!token) {
  console.error("Missing FRIEND_SLOP_STUDIO_TOKEN or STUDIO_API_TOKEN environment variable.");
  process.exit(1);
}
if (!args.file || !args.title || !args.author) {
  console.error("Usage: node scripts/post-asset-preview.mjs --file <path> --title <title> --author <author> [--type screenshot|3d_model|concept_art|texture|ui|audio] [--task T-1] [--repo-path game/...] [--description ...]");
  process.exit(1);
}

const mime = MIME_BY_EXT[extname(args.file).toLowerCase()];
if (!mime) {
  console.error("Unsupported file extension. Use .png, .jpg, .jpeg, or .webp.");
  process.exit(1);
}

const bytes = await readFile(args.file);
const form = new FormData();
form.append("file", new Blob([bytes], { type: mime }), basename(args.file));
form.append("title", args.title);
form.append("author", args.author);
form.append("assetType", args.type ?? "screenshot");
if (args.description) form.append("description", args.description);
if (args["repo-path"]) form.append("repoPath", args["repo-path"]);
if (args.task) form.append("taskId", args.task);

const response = await fetch(`${hubUrl}/api/v1/assets/upload`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
  body: form,
});

const text = await response.text();
if (!response.ok) {
  console.error(`Upload failed (HTTP ${response.status}): ${text}`);
  process.exit(1);
}
console.log(text);
