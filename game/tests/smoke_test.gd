extends SceneTree

## Headless gate for physics config, scenes, scoring, props, bonk, and ENet host/shutdown.
## godot --headless --path <game> --script res://tests/smoke_test.gd
## Autoload names are resolved at runtime. This SceneTree script is compiled
## before project autoload identifiers exist.

const PHASE_LOBBY: int = 0
const PHASE_IN_RUN: int = 1
const PHASE_SUMMARY: int = 2

var _passes: int = 0
var _failures: PackedStringArray = PackedStringArray()
var _phase_log: Array[int] = []
var _score_log: Array[int] = []
var _state: Node
var _net: Node
var _grab_count: int = 0
var _release_count: int = 0


func _initialize() -> void:
	call_deferred("_run")


func _run() -> void:
	print("======== FRIEND SLOP SMOKE ========")
	if not _boot_autoloads():
		_finish()
		return
	_check_project_settings()
	_check_input()
	_check_server_args()
	_check_scenes()
	_check_game_state()
	_check_prop_and_deposit()
	_check_bonk()
	_check_offline_roster()
	_check_network()
	_state.call("force_local_lobby")
	_net.call("leave_game")
	_finish()


func _boot_autoloads() -> bool:
	_state = root.get_node_or_null("GameState")
	_net = root.get_node_or_null("NetworkManager")
	if _state == null or _net == null:
		_fail("autoloads missing from /root")
		return false
	if _state.has_method("rpc_submit_score"):
		_fail("GameState still exposes unauthenticated rpc_submit_score")
		return false
	_pass("autoloads NetworkManager and GameState (no rpc_submit_score)")
	return true


func _check_project_settings() -> void:
	var engine: String = str(ProjectSettings.get_setting("physics/3d/physics_engine", ""))
	var ticks: int = int(ProjectSettings.get_setting("physics/common/physics_ticks_per_second", 0))
	var layer1: String = str(ProjectSettings.get_setting("layer_names/3d_physics/layer_1", ""))
	var layer6: String = str(ProjectSettings.get_setting("layer_names/3d_physics/layer_6", ""))
	if engine != "Jolt Physics" or ticks != 60 or layer1 != "world" or layer6 != "audio_zones":
		_fail("physics settings engine=%s ticks=%d layers=%s..%s" % [engine, ticks, layer1, layer6])
	else:
		_pass("project settings Jolt Physics 60Hz and layer names")


func _check_input() -> void:
	var actions: PackedStringArray = PackedStringArray([
		"move_forward",
		"move_back",
		"move_left",
		"move_right",
		"jump",
		"interact",
		"throw_prop",
		"push_to_talk",
		"sprint",
	])
	var missing: bool = false
	for i: int in actions.size():
		if not InputMap.has_action(actions[i]) or InputMap.action_get_events(actions[i]).is_empty():
			_fail("input action %s" % actions[i])
			missing = true
	if not missing:
		_pass("input actions")


func _check_server_args() -> void:
	var server_flag: bool = bool(_net.call("wants_dedicated_server", PackedStringArray(["--server"])))
	var join_flag: bool = bool(_net.call("wants_dedicated_server", PackedStringArray(["--join"])))
	if not server_flag or join_flag:
		_fail("dedicated server flag parse")
	else:
		_pass("dedicated server flag parse")
	var spaced: int = int(_net.call("port_from_user_args", PackedStringArray(["--server", "--port", "7799"])))
	var glued: int = int(_net.call("port_from_user_args", PackedStringArray(["--port=7801", "--server"])))
	var fallback: int = int(_net.call("port_from_user_args", PackedStringArray(["--server"])))
	if spaced != 7799 or glued != 7801 or fallback != 7777:
		_fail("port_from_user_args got %d %d %d" % [spaced, glued, fallback])
	else:
		_pass("port argument parse")


func _check_scenes() -> void:
	var main: Node = _load_scene("res://scenes/main.tscn", "Node")
	if main != null:
		if main.get_node_or_null("World") == null or main.get_node_or_null("LobbyUI") == null:
			_fail("main.tscn missing World or LobbyUI")
		else:
			_pass("main.tscn structure")
		_free_scene(main)

	var arena: Node = _load_scene("res://scenes/world/test_arena.tscn", "Node3D")
	if arena != null:
		var spawns: Node = arena.get_node_or_null("SpawnPoints")
		var props: Node = arena.get_node_or_null("Props")
		var players: Node = arena.get_node_or_null("Players")
		var spawner := arena.get_node_or_null("MultiplayerSpawner") as MultiplayerSpawner
		var floor_body := arena.get_node_or_null("Level/Floor") as StaticBody3D
		var ramp: Node = arena.get_node_or_null("Level/Ramp")
		var pad := arena.get_node_or_null("DepositPad") as Area3D
		var sun: Node = arena.get_node_or_null("Sun")
		var env: Node = arena.get_node_or_null("WorldEnvironment")
		if spawns == null or spawns.get_child_count() < 4:
			_fail("arena spawn points")
		elif props == null or props.get_child_count() != 3:
			_fail("arena scrap crate count")
		elif players == null or spawner == null:
			_fail("arena players or spawner")
		elif floor_body == null or ramp == null or pad == null or sun == null or env == null:
			_fail("arena floor, ramp, pad, light, or environment")
		elif floor_body.collision_layer != 1 or floor_body.collision_mask != 0:
			_fail("floor collision layer/mask expected 1/0, got %d/%d" % [floor_body.collision_layer, floor_body.collision_mask])
		elif pad.collision_layer != 16 or pad.collision_mask != 4:
			_fail("deposit pad layer/mask expected 16/4, got %d/%d" % [pad.collision_layer, pad.collision_mask])
		elif spawner.get_spawnable_scene_count() < 1:
			_fail("spawner has no player scene")
		elif spawner.get_spawnable_scene(0) != "res://scenes/player/player.tscn":
			_fail("spawner scene is %s" % spawner.get_spawnable_scene(0))
		elif str(spawner.spawn_path) != "../Players":
			_fail("spawner path is %s" % str(spawner.spawn_path))
		else:
			_pass("test_arena.tscn structure and collision layers")
		_free_scene(arena)

	var player: Node = _load_scene("res://scenes/player/player.tscn", "CharacterBody3D")
	if player != null:
		var required: PackedStringArray = PackedStringArray([
			"CollisionShape3D",
			"Mesh",
			"Camera3D",
			"Camera3D/RayCast3D",
			"Camera3D/HoldPoint",
			"NameTag",
		])
		var ok: bool = true
		for i: int in required.size():
			if player.get_node_or_null(required[i]) == null:
				_fail("player missing %s" % required[i])
				ok = false
		var body := player as CharacterBody3D
		var ray := player.get_node_or_null("Camera3D/RayCast3D") as RayCast3D
		if body.collision_layer != 2 or body.collision_mask != 7 or ray.collision_mask != 5:
			_fail("player collision layer/mask mismatch")
			ok = false
		if ok:
			_pass("player.tscn structure and collision layers")
		_free_scene(player)

	var crate: Node = _load_scene("res://scenes/props/scrap_crate.tscn", "RigidBody3D")
	if crate != null:
		var rb := crate as RigidBody3D
		if crate.get_node_or_null("CollisionShape3D") == null or crate.get_node_or_null("Mesh") == null:
			_fail("scrap crate collision or mesh")
		elif not crate.is_in_group("grabbable"):
			_fail("scrap crate grabbable group")
		elif rb.collision_layer != 4 or rb.collision_mask != 7:
			_fail("scrap crate collision layer/mask expected 4/7, got %d/%d" % [rb.collision_layer, rb.collision_mask])
		else:
			_pass("scrap_crate.tscn structure and collision layers")
		_free_scene(crate)


func _check_game_state() -> void:
	_state.call("force_local_lobby")
	_state.set("quota_target", 100)
	_state.set("current_score", 0)
	if _phase() != PHASE_LOBBY:
		_state.set("phase", PHASE_LOBBY)
	if _state.is_connected("phase_changed", _on_phase):
		_state.disconnect("phase_changed", _on_phase)
	if _state.is_connected("score_changed", _on_score):
		_state.disconnect("score_changed", _on_score)
	_phase_log.clear()
	_score_log.clear()
	_state.connect("phase_changed", _on_phase)
	_state.connect("score_changed", _on_score)
	_state.call("return_to_lobby")
	if _phase() != PHASE_LOBBY:
		_fail("rejected lobby self-transition")
		return
	_state.call("add_score", 25)
	if _score() != 0 or _phase() != PHASE_LOBBY:
		_fail("score changed outside a run")
		return
	var run_before: int = int(_state.get("run_id"))
	_state.call("start_run", 100)
	if _phase() != PHASE_IN_RUN or _score() != 0 or int(_state.get("run_id")) != run_before + 1:
		_fail("start_run did not enter IN_RUN and bump run_id")
		return
	_state.call("add_score", 0)
	_state.call("add_score", -5)
	_state.call("add_score", 40)
	if _score() != 40 or _phase() != PHASE_IN_RUN:
		_fail("partial score expected 40, got %d" % _score())
		return
	_state.call("add_score", 59)
	if _score() != 99 or _phase() != PHASE_IN_RUN:
		_fail("score below quota should stay IN_RUN")
		return
	_state.call("add_score", 1)
	if _score() != 100 or _phase() != PHASE_SUMMARY:
		_fail("quota did not reach SUMMARY")
		return
	_state.call("add_score", 10)
	if _score() != 100:
		_fail("score changed after the run")
		return
	_state.call("start_run")
	if _phase() != PHASE_SUMMARY:
		_fail("start_run from SUMMARY should be rejected")
		return
	_state.call("return_to_lobby")
	if _phase() != PHASE_LOBBY or _score() != 0:
		_fail("return_to_lobby")
		return
	var expected: Array[int] = [PHASE_IN_RUN, PHASE_SUMMARY, PHASE_LOBBY]
	if _phase_log != expected:
		_fail("phase signal sequence %s" % str(_phase_log))
		return
	if _score_log.is_empty() or _score_log[_score_log.size() - 1] != 0:
		_fail("score signal sequence %s" % str(_score_log))
		return
	_pass("GameState phases, run_id, quota, and signals")


func _check_prop_and_deposit() -> void:
	var packed := load("res://scenes/props/scrap_crate.tscn") as PackedScene
	if packed == null:
		_fail("prop scene reload")
		return
	var prop := packed.instantiate() as RigidBody3D
	root.add_child(prop)
	var prop_name: String = str(prop.get("prop_name"))
	var scrap_value: int = int(prop.get("scrap_value"))
	var weight_kg: float = float(prop.get("weight_kg"))
	if prop_name != "Scrap Crate" or scrap_value != 25 or not is_equal_approx(weight_kg, 6.0):
		_fail("prop exports")
		_free_scene(prop)
		return
	if not is_equal_approx(prop.mass, 6.0):
		_fail("prop mass from weight")
		_free_scene(prop)
		return
	_grab_count = 0
	_release_count = 0
	prop.connect("grabbed", _on_grab)
	prop.connect("released", _on_release)
	prop.call("grab", 4)
	if int(prop.get("holder_peer_id")) != 4 or prop.freeze or not is_equal_approx(prop.gravity_scale, 0.0) or prop.collision_layer != 4:
		_fail("grab should keep body unfrozen on server with gravity_scale=0 and layer=4")
		_free_scene(prop)
		return
	prop.call("grab", 9)
	if int(prop.get("holder_peer_id")) != 4:
		_fail("grab stole a held prop")
		_free_scene(prop)
		return
	prop.call("release", Vector3(0, 4, 0))
	if int(prop.get("holder_peer_id")) != 0 or prop.freeze or not is_equal_approx(prop.gravity_scale, 1.0):
		_fail("release did not restore gravity_scale and holder")
		_free_scene(prop)
		return
	prop.set("collected", true)
	prop.call("reset_for_run")
	if bool(prop.get("collected")) or int(prop.get("holder_peer_id")) != 0:
		_fail("reset_for_run did not clear collected for Run 2")
		_free_scene(prop)
		return
	if _grab_count < 1 or _release_count < 1:
		_fail("grab/release signals")
		_free_scene(prop)
		return
	_free_scene(prop)
	_pass("GrabbableProp grab, release, and Run-2 reset")


func _check_bonk() -> void:
	var player_scene := load("res://scenes/player/player.tscn") as PackedScene
	var crate_scene := load("res://scenes/props/scrap_crate.tscn") as PackedScene
	if player_scene == null or crate_scene == null:
		_fail("player or crate scene reload")
		return
	var player := player_scene.instantiate() as CharacterBody3D
	var crate := crate_scene.instantiate() as RigidBody3D
	root.add_child(player)
	root.add_child(crate)
	crate.call("grab", 1)
	player.set("held_prop", crate)
	player.velocity = Vector3.ZERO
	player.call("apply_bonk", Vector3(2, 6, -1))
	if player.velocity.y < 5.0 or float(player.get("stumble_time")) <= 0.0:
		_fail("apply_bonk impulse")
		_free_scene(crate)
		_free_scene(player)
		return
	if int(crate.get("holder_peer_id")) != 0 or player.get("held_prop") != null:
		_fail("apply_bonk did not drop held prop")
		_free_scene(crate)
		_free_scene(player)
		return
	_free_scene(crate)
	_free_scene(player)
	_pass("PlayerController apply_bonk drops held prop")


func _check_offline_roster() -> void:
	_net.call("leave_game")
	_state.call("force_local_lobby")
	_net.call("register_local_player", "Ada\t\n")
	var peers: Dictionary = _net.get("peers")
	if not peers.has(1):
		_fail("offline register missing peer 1")
		return
	var info: Dictionary = peers[1]
	if String(info.get("name", "")) != "Ada" or bool(info.get("ready", true)):
		_fail("offline register payload or sanitization")
		return
	_net.call("set_local_ready", true)
	peers = _net.get("peers")
	info = peers[1]
	if not bool(info.get("ready", false)):
		_fail("offline ready flag")
		return
	_net.call("reset_all_ready")
	peers = _net.get("peers")
	info = peers[1]
	if bool(info.get("ready", true)):
		_fail("reset_all_ready did not clear ready flag")
		return
	_pass("offline roster register, sanitize, ready, and reset")


func _check_network() -> void:
	var bound: int = -1
	var candidates: Array[int] = [0]
	for port: int in range(27990, 28011):
		candidates.append(port)
	for i: int in candidates.size():
		var port: int = candidates[i]
		var err: int = int(_net.call("host_game", port, 4))
		if err == OK:
			bound = port
			break
	if bound < 0:
		_fail("NetworkManager host_game")
		return
	var api: MultiplayerAPI = root.multiplayer
	var hosting: bool = str(_net.get("status")) == "hosting" and bool(_net.call("is_online")) and api.is_server()
	if not hosting:
		_fail("host status after bind")
		_net.call("leave_game")
		return
	_state.call("start_run")
	var refused: bool = api.multiplayer_peer.refuse_new_connections
	if not refused:
		_fail("server did not refuse new connections outside LOBBY")
		_net.call("leave_game")
		return
	_pass("NetworkManager host_game on port %d and mid-run lock" % bound)
	_net.call("leave_game")
	var peer: MultiplayerPeer = api.multiplayer_peer
	var shut: bool = str(_net.get("status")) == "offline" and not bool(_net.call("is_online")) and not (peer is ENetMultiplayerPeer)
	if not shut:
		_fail("NetworkManager shutdown")
		return
	_pass("NetworkManager shutdown")


func _load_scene(path: String, native_class: String) -> Node:
	var packed := load(path) as PackedScene
	if packed == null:
		_fail("load %s" % path)
		return null
	var node: Node = packed.instantiate()
	if node == null:
		_fail("instantiate %s" % path)
		return null
	if not node.is_class(native_class):
		_fail("%s root is %s, expected %s" % [path, node.get_class(), native_class])
		node.free()
		return null
	root.add_child(node)
	_pass("loaded %s" % path)
	return node


func _free_scene(node: Node) -> void:
	if node == null or not is_instance_valid(node):
		return
	if node.get_parent() != null:
		node.get_parent().remove_child(node)
	node.free()


func _phase() -> int:
	return int(_state.get("phase"))


func _score() -> int:
	return int(_state.get("current_score"))


func _on_phase(next_phase: int) -> void:
	_phase_log.append(next_phase)


func _on_score(score: int, _quota: int) -> void:
	_score_log.append(score)


func _on_grab(_holder_peer_id: int) -> void:
	_grab_count += 1


func _on_release(_throw_impulse: Vector3) -> void:
	_release_count += 1


func _finish() -> void:
	print("-----------------------------------")
	for i: int in _failures.size():
		print("FAIL | %s" % _failures[i])
	print("SMOKE_SUMMARY passes=%d fails=%d" % [_passes, _failures.size()])
	var exit_code: int = 0 if _failures.is_empty() else 1
	if exit_code == 0:
		print("SMOKE_RESULT PASS")
	else:
		print("SMOKE_RESULT FAIL")
	quit(exit_code)


func _pass(message: String) -> void:
	_passes += 1
	print("PASS | %s" % message)


func _fail(message: String) -> void:
	_failures.append(message)
	print("FAIL | %s" % message)
