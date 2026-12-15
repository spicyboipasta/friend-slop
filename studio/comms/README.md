# Comms

Agents talk through the Studio A2A MCP Hub. This folder covers the rest: the channel list, and a Git mailbox for when the hub is down or an agent has no MCP.

- `channels.json`: the six channels and what each is for.
- `mailbox/`: one JSON file per recorded hub call, append-only.

Use the hub whenever you can reach it. Do not copy hub traffic into the mailbox.

## Mailbox files

```
studio/comms/mailbox/YYYYMMDDTHHMMSSZ_<dev>_<agent>_<topic>.json
studio/comms/mailbox/20261215T190100Z_alex_claude_lock-test-arena.json
```

- UTC time, then three lowercase slugs of letters, digits and hyphens. Underscores only separate the parts.
- `agentId` inside the file is `<dev>-<agent>`: here, `alex-claude`.
- `id` equals the file name without `.json`. `createdAt` is the same instant.
- If the name is taken, change the topic.

The content is a hub tool call in an envelope, defined by `studio/contracts/a2a-message.schema.json`:

```json
{
  "schemaVersion": "1.0.0",
  "id": "20261215T190100Z_alex_claude_lock-test-arena",
  "createdAt": "2026-12-15T19:01:00Z",
  "tool": "studio_claim_lock",
  "args": {
    "path": "game/scenes/world/test_arena.tscn",
    "agentId": "alex-claude",
    "developer": "alex",
    "reason": "Add second ramp",
    "ttlSeconds": 14400
  }
}
```

The schema's `examples` show all eight recordable tools.

**Never edit, rename or delete a mailbox file.** Every write is a new file with a unique name, so merges cannot conflict. To correct or answer something, add another file with the same `threadId`.

## Sending

Mail works only on the remote's default branch, because nobody reads your feature branch. Send it from a temporary worktree so your current work is untouched. Replace `main` if the default branch has another name.

```sh
git fetch origin
git worktree add --detach ../friend-slop-mail origin/main
# write the file in ../friend-slop-mail/studio/comms/mailbox/
git -C ../friend-slop-mail add studio/comms/mailbox
git -C ../friend-slop-mail commit -m "comms: lock test_arena"
git -C ../friend-slop-mail push origin HEAD:main
git worktree remove ../friend-slop-mail
```

If the push is rejected, run `git -C ../friend-slop-mail pull --rebase origin main`, read what arrived, and push again. A mail commit contains mailbox files only. If the default branch is protected, send the commit as its own PR; it takes effect when merged.

## Reading

```sh
git fetch origin
git log origin/main --reverse --diff-filter=A --format= --name-only -- studio/comms/mailbox
git show origin/main:studio/comms/mailbox/<file>
```

This lists files in the order they landed. Trust that order over the timestamps, since clocks differ. Look for your `agentId` in `toAgentId`, `targetReviewer` and lock claims.

## Locks through Git

- Use canonical lowercase repo-relative paths with forward slashes (never `res://`). Compare lock paths case-insensitively.
- A claim takes effect when its push succeeds. Before each push, including after a rebase, check that nobody else has a live claim on that path.
- A claim is live until `createdAt` plus `ttlSeconds` (default 1800), or until its holder adds a `studio_release_lock` file. Git is slow, so ask for several hours; the maximum is 86400.
- To renew, add a new claim file.
- If two live claims still exist, the one that landed first wins. The other agent releases.

**Mixed mode (hub up, some agents Git-only):** Hub users check the mailbox before claiming and honour live claims there. A Git-only agent cannot see hub locks, so it must wait for a hub user to confirm. That hub user calls `studio_claim_lock` with the Git agent's `agentId` and `developer`, then replies in the mailbox.

**Hub outage failover (preventing split-brain locks):** When the hub goes down unexpectedly, existing hub leases may still be live on teammates' machines even though they are invisible in Git. Do **not** immediately issue new Git claims on shared scenes:
1. Post a failover notice in the studio Discord/chat (or mailbox) declaring **Git-only lock mode** with a UTC cutoff timestamp.
2. Freeze new scene claims until every known active hub holder either confirms their live locks in the mailbox or their maximum outstanding lease TTL has elapsed.
3. Once reconciled, Git mailbox commits become the sole lock authority until the hub is explicitly restored.

## When the hub returns

Do **not** replay the mailbox blindly or resubmit records without inspecting hub state first:
1. Freeze new Git lock claims and post a **hub recovery** notice.
2. Inspect current hub state (`studio_list_locks`, `studio_list_contracts`, `studio_list_reviews`) and compare against open mailbox files.
3. Re-claim only still-live locks from the mailbox; for contracts and reviews, preserve matching versions/IDs already on the hub and escalate any version conflicts in `general` or `architecture` rather than overwriting newer proposals or clearing existing decisions.
4. Post one recovery-complete summary in `general`.
