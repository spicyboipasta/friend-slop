# Game architecture

The blueprint for `game/`, Godot 4.7.2. It describes the target. Where the starter project is simpler, close the gap in the [build order](#9-build-order) below. Message shapes live in `studio/contracts/network-protocol.schema.json` and are not repeated here.

## 1. Decisions

| Question | Decision | Why |
| :-- | :-- | :-- |
| Who is right? | The server, for everything shared | Props touch several players at once. Two authorities on one physics pile never agree |
| Topology | Listen server by default, dedicated with the same code | Friends can host for free; a dedicated build only skips the local player |
| Transport | ENet behind `MultiplayerPeer` | Built in. Can be swapped for Steam or WebRTC without touching gameplay |
| Physics | Jolt, 60 Hz, simulated on the server only | More stable stacks. Clients display results |
| Player count | 4 intended, 8 maximum | The contract caps the roster at 8 |
| Joining mid-run | Not in v1. Set `refuse_new_connections` outside `LOBBY` | Removes a whole class of late-sync bugs |
| Cheating | Validate requests, no more | It is a game for friends. Validation is there to stop desyncs |
| Voice | Opus frames relayed through the ENet server first, WebRTC later | See [section 6](#6-proximity-voice) |

**Set the physics engine explicitly.** `project.godot` needs `physics/3d/physics_engine="Jolt Physics"`. The editor writes this for new projects, but if the line is missing the value is `DEFAULT`, which is GodotPhysics3D in 4.7.2.

**Use 4.7.2 or a later 4.7 patch.** It [fixes peers that stop replicating](https://godotengine.org/article/maintenance-release-godot-4-7-2/) after deleting a node spawned by `MultiplayerSpawner`.

**Playing over the internet.** ENet does no NAT traversal. For playtests, the host forwards the UDP port or everyone joins a VPN such as Tailscale. For release, plan on a Steam relay peer.

## 2. Network model

```
Listen server                      Dedicated server
peer 1 = server + player           peer 1 = server, no player
godot --path game                  godot --headless --path game -- --server
```

Write `if multiplayer.is_server():` for rules, never "if I am the host player". Peer 1 may have no player node.

### Authority

| Thing | Node authority | Others |
| :-- | :-- | :-- |
| `GameState`: phase, quota, score | Server | Receive `session_state` |
| Player body and `StateSync` | Server | Owner predicts, others interpolate |
| `InputSync`, a child of the player | Owning peer | Server consumes it |
| Props | Server, always | Interpolate |
| Particles, camera shake, cosmetic ragdoll | Local | Not replicated |

Rules:

- Set `SceneMultiplayer.server_relay = false` before connecting. Client packets then reach only the server. Clients also stop getting `peer_connected` for each other, so the lobby must use the roster in `session_state`.
- Leave `allow_object_decoding` off.
- `set_multiplayer_authority()` is recursive by default. On the player, call it on `InputSync` only, on every peer, before the node enters the tree. Do this in `MultiplayerSpawner.spawn_function`.
- Synchronizers cannot replicate `Object` or `Resource` values. Send an id and look the resource up locally.
- `session_state` always carries the full state. Receivers can apply it twice without harm.

### Session

`LOBBY -> IN_RUN -> SUMMARY -> LOBBY`. Only `GameState` on the server changes phase. An aborted run still passes through `SUMMARY`, so cleanup has one path.

A `LevelSpawner` (`MultiplayerSpawner`) in `main.tscn` spawns the level. The level contains its own spawners for players and props. Spawn messages are reliable and ordered, so clients always have the level before its contents. Leaving `IN_RUN` frees the level and everything in it.

### Rates

| Stream | Rate | Notes |
| :-- | :-- | :-- |
| Physics | 60 Hz | |
| `player_input` | 60 Hz | Tiny; unreliable `Always` with monotonic `seq` + `jump_press_count` so short jump taps are not lost between samples |
| `player_state`, `prop_snapshot` | 20 Hz | `replication_interval = 0.05`, mode Always (awake props only; final `sleeping=true` snapshot sent reliably with `tick` guard) |
| Remote interpolation delay | 100 ms | Two snapshots |

Estimate for props: about 70 bytes each, 20 awake, 20 Hz gives roughly 220 kbit/s per client, or 1.6 Mbit/s of host upload with 7 clients. Because Godot's `Always` mode keeps streaming unchanged properties unless disabled, disable per-prop synchronizer visibility (`public_visibility = false`, or exclude sleeping props from the batched RPC) when a body enters sleep, deliver one **reliable** final resting snapshot (`sleeping = true`, guarded by `tick` so stale unreliable packets cannot overwrite it), and re-enable streaming on wake. Start with one synchronizer per prop; move to a single batched RPC when profiling shows a need, likely near 100 awake props.

### Movement

1. The owner applies its own input at once and stores it by `seq`.
2. The server simulates that input and returns `player_state` with `last_input_seq`.
3. The owner discards older inputs. If the error is above 5 cm, it resets to the server state and replays the rest.
4. Corrections blend the camera over about 100 ms. Errors above 2 m snap.
5. While `STUNNED`, the owner stops predicting and follows the server.

Keep movement in one function, `simulate(input, delta)`, with no reads of `Input` inside. Prediction and the server both call it.

## 3. Scenes that do not conflict

A `.tscn` merges badly, so the goal is that two people rarely need the same one.

```
game/
  scenes/main.tscn              composition only: UI root, LevelSpawner
  scenes/player/player.tscn     prefab
  scenes/props/*.tscn           one prefab per prop
  scenes/world/<level>.tscn     composition only: instances of the parts below
  scenes/world/<level>/         geometry.tscn, lighting.tscn, props.tscn, audio_zones.tscn
  scenes/ui/*.tscn              one per screen
  scripts/                      mirrors scenes/
  data/**/*.tres                tuning and definitions
  assets/                       imported art and audio
```

- **Composition scenes are thin.** They hold instances and transforms. If a composition scene gains a mesh, shape or sub-resource, move that into a prefab.
- **Split a level by discipline** as soon as a second person works on it. The level designer, lighter and sound designer then hold different locks.
- **A prefab root owns its script** and exposes typed `@export` values and signals. Parents never reach inside. Avoid "Editable Children".
- **Share numbers through `.tres`**, such as `PropData`, `PlayerTuning` and `LevelData`. Balancing then never touches a scene.
- **Save large sub-resources as files**: materials, environments, meshes, bus layout. Inline copies cause most of the noise in diffs.
- **Use groups and signals**, not cross-scene node paths.
- **Build repetitive content in code.** A spawner that reads a `.tres` list has no scene to conflict.
- `project.godot` is everyone's file. Batch input actions, layers and autoloads into small, quickly merged PRs.

```gdscript
class_name PropData
extends Resource

@export var id: StringName
@export var display_name: String = ""
@export_range(0, 1000) var scrap_value: int = 10
@export_range(0.1, 200.0) var mass_kg: float = 5.0
@export var stealable: bool = false
@export var break_speed: float = 0.0  ## Impact speed in m/s that breaks it. 0 means never.
```

### Collision layers

Name these in `project.godot` and use no others without agreement in `architecture`.

| Layer | Name | Collides with |
| :-- | :-- | :-- |
| 1 | `world` | Static; scans nothing |
| 2 | `players` | 1, 2, 3 |
| 3 | `props` | 1, 2, 3 |
| 4 | `ragdoll` | 1 |
| 5 | `triggers` | Scans 2 and 3: quota zone, hazards |
| 6 | `audio_zones` | Read only by `AudioStreamPlayer3D.area_mask` |

## 4. Grab, carry, throw

**Holding changes who steers a prop, not who simulates it.** Physics authority stays on the server. `prop_ownership` hands over the logical holder, and `ownership_epoch` orders those handovers.

```
FREE --grab accepted--> HELD --drop, throw, tether broken, stun, holder left--> FREE
                        HELD --steal accepted--> HELD (new holder)
```

1. **Request.** The client raycasts, sends `grab_request` with `run_id` and `expected_ownership_epoch` (the epoch it currently observes on that prop), and starts the reach animation. The prop does not move yet.
2. **Decide.** On the server, atomically validate `run_id == current_run_id`, phase, stun, empty hands, `expected_ownership_epoch == prop.ownership_epoch`, distance from *its own* player position (allow 0.5 m extra for latency), and that the prop is free or `stealable`. Requiring `expected_ownership_epoch` guarantees that two simultaneous grabs of a free stealable prop never turn the second request into an unintended steal: the first request increments the epoch and the second fails with `STALE_EPOCH`.
3. **Announce.** Atomically reassign the holder, increment `ownership_epoch`, and send `prop_ownership` to everyone, or `grab_denied` to the requester.
4. **Carry.** The server drives the body toward the hold point every physics tick.
5. **Release.** `release_request` carries `run_id`, `ownership_epoch`, aim, and charge. The server ignores it unless `run_id`, sender, and epoch all match, then computes the impulse.

On the server:

```gdscript
func _physics_process(delta: float) -> void:
	if not multiplayer.is_server() or holder == null:
		return
	var offset: Vector3 = holder.hold_point.global_position - global_position
	if offset.length() > TETHER_LENGTH:
		release(&"TETHER_BROKEN")
		return
	var wanted: Vector3 = (offset * CARRY_GAIN).limit_length(MAX_CARRY_SPEED)
	linear_velocity = linear_velocity.move_toward(wanted, CARRY_FORCE / mass * delta)
```

- **Do not freeze or reparent a held prop.** It should swing, snag on doors and hit people. That is the game.
- Set `gravity_scale = 0` while held and restore it on release. Because `CARRY_FORCE` is divided by mass, heavy props lag behind by themselves.
- Add a collision exception between holder and prop on every peer. Track pending exception removals per `(holder_peer_id, prop_id)` keyed by the release `ownership_epoch`: if the same player re-grabs the prop within 0.25 s, cancel the pending removal; when the 0.25 s timer fires, verify `is_instance_valid(holder)` and that the prop's `ownership_epoch` still matches the release epoch (and is not currently held by that player) before calling `remove_collision_exception_with(holder)`.
- Throw with `apply_central_impulse(direction * charge * max_throw_impulse)`. Mass does the balancing.
- On clients, props are frozen with `FREEZE_MODE_KINEMATIC` and follow snapshots. The holder's client draws its held prop's *mesh* at its local hold point to hide latency.
- `CharacterBody3D` does not push rigid bodies. After `move_and_slide()`, the server applies a capped impulse to props in the slide collisions.
- Turn on `continuous_cd` for small thrown props only.
- When a peer disconnects, release its prop with `HOLDER_LEFT` before freeing the player.

Two-person carry changes `holder_peer_id` into a list. That is a MAJOR contract change, so decide before content depends on single holders.

## 5. Bonk and ragdoll

Every knockback goes through one server function: `apply_bonk(impulse: Vector3, source: BonkSource, instigator_peer_id: int)`. Props, players, traps and explosions all call it.

- **Detect** on the prop with `contact_monitor = true`, `max_contacts_reported = 4` and `body_entered`. When the signal arrives, the velocity has already changed, so use the one saved on the previous tick.
- **Scale** with `impulse = relative_velocity * prop.mass * factor`, capped. Below the threshold nothing happens. Stun grows with impulse, up to 2 s.
- **Protect** with 0.5 s of immunity after standing up. Otherwise a pile of crates locks a player down.
- **Effects:** the server sets `STUNNED`, drops the held prop, applies the velocity and sends `player_bonk`.

**The ragdoll is cosmetic.** The server keeps moving the player's capsule. Each client starts `PhysicalBoneSimulator3D` on its own copy, seeds the bones with the impulse, and pulls the hips toward the replicated capsule. Poses differ between screens and nobody notices. Never replicate bones. Use 10 to 12 physical bones on layer 4, colliding only with `world`.

Hooks for audio, particles and the blame list on the summary screen listen to the signal `bonked(impulse, source, instigator_peer_id)`.

## 6. Proximity voice

Godot has microphone input and positional playback, but no Opus encoder for live audio. Its WebRTC classes carry data channels only, with no audio tracks. Either transport therefore needs a GDExtension for Opus, plus our own jitter buffer. WebRTC gives no free voice chat.

```
mic -> resample 48 kHz -> Opus, 20 ms frames -> VoiceTransport -> jitter buffer 60 ms -> decode
    -> AudioStreamPlayer3D on the speaker's head (bus Voice)
    -> AudioStreamPlayer, if on the same radio channel (bus Radio)
```

| | Phase 1: `ENET_RELAY` | Phase 2: `WEBRTC_MESH` |
| :-- | :-- | :-- |
| Path | Client to server to nearby clients | Client to client |
| Setup | None; uses the game connection | `webrtc-native` extension, STUN and usually TURN, `voice_signal` |
| Cost | Host upload: about 0.6 Mbit/s for 4 players all talking in range, 2.7 for 8 | Each client uploads once per listener |
| Choose when | Now | Host upload is a measured problem |

Upload figures assume 32 kbit/s Opus plus about 16 kbit/s of packet headers.

- **Put the codec behind an interface**: `VoiceCodec` (`encode`, `decode`) and `VoiceTransport` (`send_frame`, signal `frame_received`). A plugin that breaks on an engine update is then one file to replace.
- **First candidate:** [two-voip](https://github.com/goatchurchprime/two-voip-godot-4). It targets Godot 4.6, so test it on 4.7.2 on every platform before adopting it.
- **Capture** with `AudioServer.set_input_device_active(true)` and `AudioServer.get_input_frames()`. Both are marked experimental. They need `audio/driver/enable_input=true`. This avoids a microphone bus, and with it the classic bug of hearing yourself.
- **Send** with `SceneMultiplayer.send_bytes()`, unreliable, on its own channel. Frame: speaker peer id (u32, written by the server), sequence (u16), Opus data. Receive through `peer_packet`.
- **The server culls.** It forwards a frame only to peers within hearing distance plus 10 %, or on the same radio channel.
- **Echo:** Godot has no echo cancellation. Default to push-to-talk and recommend headphones for open mic.
- **Privacy:** never record or store voice. Show a mic indicator whenever audio is being sent.

### Buses

Keep them in `res://default_bus_layout.tres`. It is a `.tres`, so lock it.

| Bus | Sends to | Effects |
| :-- | :-- | :-- |
| `Voice` | Master | Compressor, hard limiter |
| `Radio` | Master | High-pass 300 Hz, low-pass 3.4 kHz, light distortion, compressor |
| `CaveReverb` | Master | Reverb, fully wet |
| `SFX`, `Music` | Master | |

- **Cave reverb:** put an `Area3D` on layer 6 around the cave with `reverb_bus_enabled = true` and `reverb_bus_name = &"CaveReverb"`. Set `area_mask` to layer 6 on each voice player; it defaults to 0, which ignores all areas. Use the reverb send, not `audio_bus_override`, so the dry voice stays audible.
- **Walkie-talkie:** decode once and feed both players. Someone nearby with a radio is heard twice, slightly offset. Keep it, it is funny.
- **Walls:** raycast from listener to speaker at 5 Hz. When blocked, lower `attenuation_filter_cutoff_hz` and `volume_db`.
- **Range:** `unit_size` about 4, `max_distance` about 25 m. The server's cull uses the same resource.

## 7. Meshy assets

```
game/assets/models/props/toilet/toilet.glb      raw export, never edited
game/assets/models/props/toilet/toilet.glb.import
game/scenes/props/toilet.tscn                   prefab: the only thing levels use
game/data/props/toilet.tres                     PropData
```

**Never place a `.glb` in a level.** Wrap it in a prefab. Regenerating the model then replaces one file, and gameplay keeps its collision and data.

| Check | Rule |
| :-- | :-- |
| Scale | 1 unit is 1 m. Generated sizes are arbitrary; fix them in Meshy or with the import root scale, never by scaling a physics body |
| Origin | Props: centre of volume. Characters and furniture: floor centre |
| Facing | glTF models face +Z, gameplay faces -Z. Rotate the `Visual` node by 180 degrees, not the root |
| Triangles | Small prop 1 to 3 k, hero prop 8 k, character 10 to 15 k |
| Textures | 1024 px, one material per prop, 2048 px for characters |
| Files | Commit `.glb`, `.import` and extracted textures together |
| Names | `snake_case`, the same stem for model, prefab and data |

### Collision

Build collision by hand in the prefab, from primitives. Do not depend on name suffixes for Meshy models, because you do not control their mesh names.

| Object | Shape |
| :-- | :-- |
| Moving prop | 1 to 4 box, capsule, sphere or cylinder shapes. A convex hull if those do not fit |
| Player | Capsule |
| Static scenery | Primitives, or a trimesh for irregular terrain |

Never use a trimesh (`ConcavePolygonShape3D`) on a moving `RigidBody3D`. For our own Blender kits, Godot's suffixes are fine: `-col` (trimesh), `-convcol` (convex), `-colonly` and `-convcolonly` (the same, with the visual removed).

```
Toilet (RigidBody3D, layer 3, GrabbableProp, data = toilet.tres)
  Visual (toilet.glb instance)
  CollisionShape3D ...
  StateSync (MultiplayerSynchronizer)
```

Characters: generate in a T-pose, rig in Meshy, and retarget to `SkeletonProfileHumanoid` on import so that animations are shared.

## 8. Testing

- **Headless smoke test** on every PR: scenes load, phases change legally, grab and release work.
- **Local multiplayer:** run two or more instances from the editor (Debug > Customize Run Instances).
- **Bad network:** test at 100 ms latency, 20 ms jitter and 2 % loss with a tool such as `clumsy` or `tc netem`. Grabbing must still feel fair.
- **Cases that break physics netcode:** two players grab on the same tick; the holder disconnects; the holder is stunned in mid-throw; a prop is pressed into a corner; the phase changes while props are held; a dedicated server has no local player.

## 9. Build order

1. Host, join, roster, ready and phases through `session_state`, with version check.
2. Server-authoritative props: request, epoch, carry, throw. This is the core of the game, so tune it before adding content.
3. Bonk, stun and cosmetic ragdoll.
4. Server-authoritative movement with prediction. Until then, owner-authoritative movement is an accepted shortcut for playtests. Props are server-side from the start.
5. Voice phase 1, after a one-day plugin test on 4.7.2.
6. Level split, Meshy props, quota tuning.
7. Steam transport. WebRTC voice only if measurements call for it.

## 10. Open decisions

For the producer, in order of urgency:

1. Two-person carry: yes or no? It changes the contract.
2. Reconnecting after a crash mid-run: v1 says no.
3. Can friends steal held props by default? Currently set per prop and off.
