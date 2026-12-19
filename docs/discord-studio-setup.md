# Setting Up the Two-Way Discord Studio Control Panel

This guide walks you through setting up the **live Discord Control Panel** for **Friend Slop** in plain English—no programming required.

Once set up, your Discord server gets an interactive Control Panel where:
- Everyone can see **whose AI studio is live**, **which AI providers are turned on** (Claude, Codex, Gemini, Grok), and **whose turn is next** in the fair load-balancing queue.
- Each teammate with the **Dev** role can click buttons to **Connect / Disconnect** their own studio and **toggle individual providers ON or OFF** at any time.
- Anyone with the **Dev** role can assign work or talk back and forth with the AI studios right inside Discord—and connected T3 Code computers automatically pick up their fair share of work.

---

## Part 1 — Create Your Discord Bot (5 minutes)

1. Go to the **Discord Developer Portal**: <https://discord.com/developers/applications> and sign in.
2. Click **New Application**, name it something like **Friend Slop Studio**, and click **Create**.
3. On the **General Information** page, copy and save these two values somewhere private (like a password manager):
   - **Application ID** (`DISCORD_APP_ID`)
   - **Public Key** (`DISCORD_PUBLIC_KEY`)
4. In the left menu, click **Bot**:
   - Click **Reset Token** (or **View Token**) and save the **Bot Token** (`DISCORD_BOT_TOKEN`). **Never share this token publicly.**
5. In the left menu, click **OAuth2 → URL Generator**:
   - Under **Scopes**, check **`bot`** and **`applications.commands`**.
   - Under **Bot Permissions**, check **`Send Messages`**, **`Embed Links`**, and **`Read Message History`**.
   - Copy the **Generated URL** at the bottom, open it in your browser, and invite the bot to your Discord server.

---

## Part 2 — Get Your Server ID and Dev Role ID (2 minutes)

1. In the Discord app, open **User Settings (gear icon) → Advanced** and turn ON **Developer Mode**.
2. Create a role in your server called **Dev** (if you don't already have one) and give it to everyone who is allowed to trigger AI work or toggle their studio.
3. Open **Server Settings → Roles**, right-click your **Dev** role, and click **Copy Role ID** (`DISCORD_DEV_ROLE_ID`).
4. Right-click your Discord server's icon on the far left and click **Copy Server ID** (`DISCORD_GUILD_ID`).

---

## Part 3 — Deploy the Studio Hub & Connect Discord

Open a terminal inside `tools/studio-a2a-hub` and run these commands (you only need to do this once for the whole team):

```powershell
npm install
npx wrangler login
```

Set your private secrets (each command asks you to paste the value privately):

```powershell
# 1. Shared studio password for your teammates' T3 Code setups
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npx wrangler secret put STUDIO_API_TOKEN

# 2. Discord Bot keys from Part 1 & Part 2
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_DEV_ROLE_ID
```

Now deploy the hub:

```powershell
npx wrangler deploy
```

Wrangler will print your live web address, like:
`https://studio-a2a-hub.YOUR-NAME.workers.dev`

### Finish Connecting Discord to Your Live Hub
1. Go back to the **Discord Developer Portal → Your App → General Information**.
2. Paste this into **Interactions Endpoint URL** and click **Save Changes**:
   ```text
   https://studio-a2a-hub.YOUR-NAME.workers.dev/discord/interactions
   ```
   *(Discord will automatically test the link and show a green success checkmark!)*
3. Register the slash commands (`/studio`, `/task`, `/reply`, `/link-studio`) in your server:
   ```powershell
   $env:DISCORD_APP_ID = Read-Host "Discord Application ID"
   $env:DISCORD_BOT_TOKEN = Read-Host "Discord Bot Token" -MaskInput
   $env:DISCORD_GUILD_ID = Read-Host "Discord Server ID"
   npm run register-discord
   ```

---

## Part 4 — Open the Control Panel in Discord

1. Go to your Discord server (e.g., a `#studio-control` channel) and type:
   ```text
   /studio
   ```
2. Pin that message! Everyone can now see:
   - **Connected Studios** (🟢 Live, 🟡 Connected waiting for T3 Code, ⚫ Disconnected)
   - **Available Providers** across the whole team (Claude, Codex, Gemini, Grok)
   - **Next fair-turn studio** (automatically picks whoever has done the fewest jobs recently)
   - **Clickable buttons**:
     - **Connect / Disconnect** — Turn your own studio ON or OFF
     - **Toggle Claude / Codex / Gemini / Grok** — Turn individual AI providers ON or OFF for your studio
     - **My Studio** — Opens a private view of just *your* toggles (green = ON, red = OFF)
     - **Assign Task** — Opens a pop-up form to send work or ask a question (Dev role required)
     - **Refresh** — Updates the panel on demand (it also auto-updates live!)

---

## Part 5 — Connect Each Friend's T3 Code (Automatic Mode)

1. Each teammate connects their T3 Code to the shared hub using the instructions in [teammate-onboarding.md](teammate-onboarding.md#step-22--client-configuration-quick-reference).
2. In Discord, each teammate links their Discord account to their studio name once:
   ```text
   /link-studio studio_id:alex-pc
   ```
3. In T3 Code (inside the `friend-slop` project), tell your agent to go live and check for Discord jobs automatically using `/schedule`:
   > *"Every 2 minutes, call `studio_claim_next_task` for studio `alex-pc` (developer `alex`, providers `claude`, `codex`, `gemini`, `grok`). If a task or human reply comes back, work on it using the assigned provider, post progress and final results with `studio_update_task`, and stop if my studio is disconnected."*

### How Fairness & Safety Work
- **Fair spreading of usage:** Every new task automatically goes to the **live** studio with the matching provider turned ON that has completed the **fewest** jobs so far. Even within a studio, `"auto"` spreads work across that studio's enabled providers.
- **Instant disconnect:** Clicking **Connect / Disconnect** (or toggling a provider OFF) in Discord takes effect immediately—any unstarted task waiting for your computer automatically re-routes to another live teammate!
- **Dev role protection:** Only members with your Discord **Dev** role can trigger tasks, reply to agents, or flip studio controls.
- **Your PC stays safe:** Nobody ever gets remote control of your computer—your own T3 Code only pulls game tasks from the shared queue while you choose to be online.
