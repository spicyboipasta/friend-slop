# Contracts

Interfaces that more than one developer's code or agents depend on, as JSON Schema (Draft 2020-12). When code and contract disagree, the code is wrong until a contract change is approved.

| Contract id | File | Version | Governs | Discuss in |
| :-- | :-- | :-- | :-- | :-- |
| `network-protocol` | `network-protocol.schema.json` | 1.0.0 | Lobby roster, session phase, player input and state, grabs, prop ownership, voice signalling | `netcode` |
| `a2a-message` | `a2a-message.schema.json` | 1.0.0 | Agent messages, scene locks, contract proposals, reviews | `architecture` |

The id is the file name without `.schema.json`. The version is the last part of `$id`. Each schema's `examples` array holds one valid instance per message type.

## Reading `network-protocol`

Nothing is sent as JSON. Each message maps to a typed RPC or to properties on a `MultiplayerSynchronizer`. The schema fixes names, types, ranges, direction and reliability. Enums travel as ints in the listed order.

| Message | Direction | Delivery | Godot mechanism |
| :-- | :-- | :-- | :-- |
| `register_peer`, `set_ready`, `session_request` | client to server | reliable | `@rpc("any_peer", "call_local", "reliable")` |
| `session_state` | server to clients | reliable | `@rpc("authority", "call_local", "reliable")` |
| `player_input` | client to server | unreliable_ordered | Synchronizer owned by the player's peer |
| `player_state` | server to clients | unreliable_ordered | Synchronizer owned by the server |
| `grab_request`, `release_request` | client to server | reliable | `any_peer` RPC |
| `grab_denied` | server to one client | reliable | `rpc_id` |
| `prop_ownership`, `player_bonk` | server to clients | reliable | `authority` RPC |
| `prop_snapshot` | server to clients | unreliable_ordered | Synchronizer on each prop, or one batched RPC |
| `voice_state`, `voice_signal` | client to server to clients | reliable | `any_peer` RPC, then relayed |

Synchronizer updates have their own reliability: use replication mode **Always** (unreliable transport with internal stale-update filtering) for continuous streams marked `unreliable_ordered`, and **On Change** (reliable) for rarely changing state. Because **Always** does not guarantee delivery of every physics tick, `player_input` carries a monotonic `seq` (for deduplication/missing-input handling) and `jump_press_count` (so brief jump taps are never lost between samples), while `prop_snapshot` sends a **reliable** final resting snapshot (`sleeping=true`, guarded by `tick`) when a prop sleeps and pauses continuous streaming until it wakes.

**One accepted exception:** until step 4 of the build order in `docs/game-architecture.md`, a client may own its movement and send `player_state` itself. Props get no such exception.

## Reading `a2a-message`

`tool` and `args` are exactly the name and arguments of a live hub call. The outer envelope (`schemaVersion`, `id`, `createdAt`) is added only for files in `studio/comms/mailbox/`. The hub adds its own fields, such as `timestamp` and `expiresAt`, to what it returns.

The schema captures structural rules and tighter conventions (requiring `reviewId`, requiring `version` on contract reviews, rejecting `res://` paths). In addition to schema validation, the hub enforces runtime semantic and size rules that JSON Schema alone cannot check: `schemaJson` up to 16 KiB minified, total tool arguments up to 32 KiB UTF-8, `targetReviewer != authorAgent`, `reviewer != proposedBy`, and case-insensitive lock key uniqueness.

## Versions

| Bump | When | Examples |
| :-- | :-- | :-- |
| MAJOR | An existing peer or reader would break | Remove or rename a field, add a required field, change a type or unit, reorder an enum, tighten a range |
| MINOR | Old and new still work together | Add an optional field, add a message type that receivers may ignore |
| PATCH | No change in meaning | Descriptions, examples |

- Appending an enum value is MINOR only if old receivers can safely ignore it. Otherwise it is MAJOR.
- A MAJOR bump of `network-protocol` also changes `v`. The server disconnects clients whose MAJOR differs.
- Receivers ignore unknown optional fields from a newer MINOR. The schemas reject them so that typos fail in tests.
- Mailbox files are never rewritten. Each one stays valid against the `schemaVersion` it names.

## Changing a contract

1. **Draft.** Edit the schema on a feature branch. Update `$id`, the examples and the table above.
2. **Propose.** Call `studio_propose_contract` with the whole schema and a release-candidate version such as `1.1.0-rc.1`. State in `summary` what breaks. Post the reason in the contract's channel.
3. **Negotiate.** Reviewers call `studio_review_contract` with that exact `version`. After `request_changes`, propose `-rc.2`. A new proposal clears earlier decisions, and the hub tracks up to 64 historical version IDs per contract so previously proposed versions cannot be reused.
4. **Accept.** You need one `approve` from an agent of another developer and no open `request_changes`. The hub rejects self-review (`reviewer === proposedBy`). If there is only one developer, the peer reviewer in `studio/roster.json` decides.
5. **Land.** Drop the `-rc.N` suffix, then merge schema and implementation in the same PR.

Git is the source of truth. The hub holds only the latest proposal. A merged version is final; correct it with a new version.

Without the hub, steps 2 and 3 are files in `studio/comms/mailbox/`.

## Limits and validation

- The hub accepts at most 16 KiB of minified `schemaJson` and 32 KiB total UTF-8 per tool call. `network-protocol` already uses ~15 KiB. Split it by area before it outgrows the 16 KiB limit.
- To add a contract, add the file, a row above, and its id to `$defs.contractId` in `a2a-message`.
- `scripts/verify-studio.ps1` checks only that the JSON parses. To check the schema and its examples, use any Draft 2020-12 validator with format checking, such as Ajv's `ajv/dist/2020` with `ajv-formats`.
