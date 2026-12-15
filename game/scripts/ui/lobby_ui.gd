extends CanvasLayer

## Lobby controls, arena lifecycle, and player spawning.

const ARENA_SCENE: PackedScene = preload("res://scenes/world/test_arena.tscn")
const PLAYER_SCENE: PackedScene = preload("res://scenes/player/player.tscn")
const DEDICATED_SUMMARY_RETURN_SEC: float = 3.0

@onready var _world: Node3D = $"../World" as Node3D

var _panel: PanelContainer
var _name_edit: LineEdit
var _address_edit: LineEdit
var _host_button: Button
var _join_button: Button
var _ready_button: Button
var _start_button: Button
var _leave_button: Button
var _status_label: Label
var _peer_list: ItemList
var _score_label: Label
var _hint_label: Label
var _arena: Node3D
var _summary_token: int = 0


func _ready() -> void:
	_build_ui()
	NetworkManager.peer_roster_changed.connect(_refresh_peers)
	NetworkManager.connection_status_changed.connect(_on_status)
	GameState.phase_changed.connect(_on_phase_changed)
	GameState.score_changed.connect(_on_score_changed)
	multiplayer.peer_connected.connect(_on_peer_connected)
	multiplayer.peer_disconnected.connect(_on_peer_disconnected)
	if NetworkManager.dedicated_server:
		_ensure_arena()
	_refresh_peers()
	_on_phase_changed(int(GameState.phase))
	_on_score_changed(GameState.current_score, GameState.quota_target)


func _build_ui() -> void:
	var root := Control.new()
	root.name = "Root"
	root.mouse_filter = Control.MOUSE_FILTER_IGNORE
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	add_child(root)

	_score_label = Label.new()
	_score_label.name = "ScoreLabel"
	_score_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_score_label.set_anchors_preset(Control.PRESET_CENTER_TOP)
	_score_label.offset_left = -220.0
	_score_label.offset_top = 16.0
	_score_label.offset_right = 220.0
	_score_label.offset_bottom = 48.0
	_score_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	root.add_child(_score_label)

	_hint_label = Label.new()
	_hint_label.name = "HintLabel"
	_hint_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hint_label.set_anchors_preset(Control.PRESET_CENTER_TOP)
	_hint_label.offset_left = -320.0
	_hint_label.offset_top = 48.0
	_hint_label.offset_right = 320.0
	_hint_label.offset_bottom = 76.0
	_hint_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_hint_label.text = "WASD move, Shift sprint, Space jump, E grab/drop, Mouse/F throw, V talk"
	root.add_child(_hint_label)

	_panel = PanelContainer.new()
	_panel.name = "Panel"
	_panel.set_anchors_preset(Control.PRESET_CENTER)
	_panel.offset_left = -220.0
	_panel.offset_top = -250.0
	_panel.offset_right = 220.0
	_panel.offset_bottom = 270.0
	root.add_child(_panel)

	var margin := MarginContainer.new()
	margin.add_theme_constant_override("margin_left", 16)
	margin.add_theme_constant_override("margin_top", 16)
	margin.add_theme_constant_override("margin_right", 16)
	margin.add_theme_constant_override("margin_bottom", 16)
	_panel.add_child(margin)

	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 8)
	margin.add_child(box)

	var title := Label.new()
	title.text = "Friend Slop"
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	box.add_child(title)

	var subtitle := Label.new()
	subtitle.text = "Host a lobby, grab scrap, hit the green pad."
	subtitle.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	subtitle.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	box.add_child(subtitle)

	_name_edit = LineEdit.new()
	_name_edit.name = "NameEdit"
	_name_edit.placeholder_text = "Player name"
	_name_edit.text = "Friend"
	box.add_child(_name_edit)

	_address_edit = LineEdit.new()
	_address_edit.name = "AddressEdit"
	_address_edit.placeholder_text = "127.0.0.1:7777"
	_address_edit.text = "127.0.0.1:7777"
	box.add_child(_address_edit)

	_host_button = Button.new()
	_host_button.text = "Host"
	_host_button.pressed.connect(_on_host_pressed)
	box.add_child(_host_button)

	_join_button = Button.new()
	_join_button.text = "Join"
	_join_button.pressed.connect(_on_join_pressed)
	box.add_child(_join_button)

	_ready_button = Button.new()
	_ready_button.text = "Ready"
	_ready_button.pressed.connect(_on_ready_pressed)
	box.add_child(_ready_button)

	_start_button = Button.new()
	_start_button.text = "Start Run"
	_start_button.pressed.connect(_on_start_pressed)
	box.add_child(_start_button)

	_leave_button = Button.new()
	_leave_button.text = "Leave"
	_leave_button.pressed.connect(_on_leave_pressed)
	box.add_child(_leave_button)

	_status_label = Label.new()
	_status_label.name = "StatusLabel"
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_status_label.custom_minimum_size = Vector2(0, 48)
	box.add_child(_status_label)

	var peers_label := Label.new()
	peers_label.text = "Peers"
	box.add_child(peers_label)

	_peer_list = ItemList.new()
	_peer_list.name = "PeerList"
	_peer_list.custom_minimum_size = Vector2(0, 120)
	box.add_child(_peer_list)


func _on_host_pressed() -> void:
	var endpoint: Dictionary[String, Variant] = _endpoint()
	if int(endpoint["port"]) <= 0:
		_set_status("Enter a port between 1 and 65535.")
		return
	_remember_name()
	var err: Error = NetworkManager.host_game(int(endpoint["port"]), NetworkManager.DEFAULT_MAX_PLAYERS)
	if err != OK:
		_set_status("Host failed: %s" % error_string(err))
		return
	_ensure_arena()
	NetworkManager.register_local_player(_name_text())
	_spawn_player(multiplayer.get_unique_id())
	_set_status("Hosting on port %d." % int(endpoint["port"]))


func _on_join_pressed() -> void:
	var endpoint: Dictionary[String, Variant] = _endpoint()
	if int(endpoint["port"]) <= 0:
		_set_status("Enter an address like 127.0.0.1:7777.")
		return
	_remember_name()
	var err: Error = NetworkManager.join_game(String(endpoint["host"]), int(endpoint["port"]))
	if err != OK:
		_set_status("Join failed: %s" % error_string(err))
		return
	_ensure_arena()
	_set_status("Connecting to %s:%d." % [String(endpoint["host"]), int(endpoint["port"])])


func _on_ready_pressed() -> void:
	_remember_name()
	if NetworkManager.status == "offline":
		NetworkManager.register_local_player(_name_text())
	NetworkManager.set_local_ready(true)
	_set_status("Marked ready.")
	_maybe_start_dedicated()


func _on_start_pressed() -> void:
	if GameState.phase == GameState.Phase.SUMMARY:
		if NetworkManager.status == "connected":
			_set_status("Waiting for the host to return to the lobby.")
			return
		GameState.return_to_lobby()
		return
	if NetworkManager.status == "connected":
		NetworkManager.set_local_ready(true)
		_set_status("Ready. Waiting for the host to start the run.")
		return
	if NetworkManager.status == "offline":
		_ensure_arena()
		NetworkManager.register_local_player(_name_text())
		_spawn_player(1)
	elif NetworkManager.status != "hosting":
		_set_status("Host or join a game before starting.")
		return
	else:
		NetworkManager.set_local_ready(true)
	GameState.start_run()
	if GameState.phase != GameState.Phase.IN_RUN:
		_set_status("The run did not start.")


func _on_leave_pressed() -> void:
	if NetworkManager.status == "hosting" and GameState.phase != GameState.Phase.LOBBY:
		GameState.return_to_lobby()
	NetworkManager.leave_game()
	_clear_arena()
	_set_status("Left the session.")


func _on_peer_connected(id: int) -> void:
	if multiplayer.is_server():
		_spawn_player(id)


func _on_peer_disconnected(id: int) -> void:
	if multiplayer.is_server():
		_release_props_held_by(id)
		_despawn_player(id)


func _on_status(next: String) -> void:
	_render_status()
	if next == "offline" or next == "error":
		_clear_arena()
		if next == "offline":
			GameState.force_local_lobby()


func _on_phase_changed(next_phase: int) -> void:
	if next_phase == int(GameState.Phase.IN_RUN):
		_panel.visible = false
		if _has_server_authority():
			NetworkManager.reset_all_ready()
			_reset_arena_props()
	else:
		_panel.visible = true
		_release_cursor()
		if _has_server_authority():
			_release_all_held_props()
	if next_phase == int(GameState.Phase.LOBBY) and _has_server_authority():
		_reset_arena_props()
	if next_phase == int(GameState.Phase.SUMMARY):
		_start_button.text = "Return to Lobby"
		_set_status("Run complete. Scrap %d / %d." % [GameState.current_score, GameState.quota_target])
		if NetworkManager.dedicated_server:
			_schedule_dedicated_lobby_return()
	else:
		_summary_token += 1
		_start_button.text = "Start Run"
		_render_status()


func _on_score_changed(score: int, quota: int) -> void:
	_score_label.text = "Scrap %d / %d  ·  %s" % [score, quota, GameState.phase_name()]


func _refresh_peers() -> void:
	_peer_list.clear()
	for peer_id: int in NetworkManager.peers:
		var info: Dictionary = NetworkManager.peers[peer_id]
		var mark: String = "ready" if bool(info.get("ready", false)) else "not ready"
		_peer_list.add_item("%d  %s  —  %s" % [peer_id, String(info.get("name", "Player")), mark])
		_rename_player(peer_id, String(info.get("name", "")))
	_sync_buttons()
	_maybe_start_dedicated()


func _maybe_start_dedicated() -> void:
	if not NetworkManager.dedicated_server:
		return
	if GameState.phase != GameState.Phase.LOBBY:
		return
	if NetworkManager.peers.is_empty():
		return
	for peer_id: int in NetworkManager.peers:
		var info: Dictionary = NetworkManager.peers[peer_id]
		if not bool(info.get("ready", false)):
			return
	GameState.start_run()


func _schedule_dedicated_lobby_return() -> void:
	_summary_token += 1
	var token: int = _summary_token
	var tree: SceneTree = get_tree()
	if tree == null:
		return
	var timer: SceneTreeTimer = tree.create_timer(DEDICATED_SUMMARY_RETURN_SEC)
	timer.timeout.connect(func() -> void:
		if not is_instance_valid(self) or token != _summary_token:
			return
		if NetworkManager.dedicated_server and GameState.phase == GameState.Phase.SUMMARY:
			GameState.return_to_lobby()
	)


func _ensure_arena() -> void:
	if _arena != null and is_instance_valid(_arena):
		return
	_arena = ARENA_SCENE.instantiate() as Node3D
	var spawner := _arena.get_node_or_null("MultiplayerSpawner") as MultiplayerSpawner
	if spawner != null:
		spawner.spawn_function = _instantiate_player_from_data
	_world.add_child(_arena)


func _clear_arena() -> void:
	_release_cursor()
	if _arena != null and is_instance_valid(_arena):
		if _arena.get_parent() != null:
			_arena.get_parent().remove_child(_arena)
		_arena.queue_free()
	_arena = null


func _instantiate_player_from_data(data: Variant) -> Node:
	var payload: Array = data as Array
	var peer_id: int = int(payload[0])
	var spawn_pos: Vector3 = payload[1] as Vector3
	var label: String = String(payload[2])
	var player := PLAYER_SCENE.instantiate() as PlayerController
	player.name = str(peer_id)
	player.position = spawn_pos
	player.set_display_name(label)
	return player


func _spawn_player(peer_id: int) -> void:
	if _arena == null or not is_instance_valid(_arena):
		return
	var players := _arena.get_node("Players") as Node3D
	var node_name: String = str(peer_id)
	if players.has_node(node_name):
		return
	var spawn: Node3D = _spawn_for(peer_id)
	var local_pos: Vector3 = players.to_local(spawn.global_position)
	var label: String = _name_for(peer_id)
	var spawner := _arena.get_node_or_null("MultiplayerSpawner") as MultiplayerSpawner
	if NetworkManager.is_online() and spawner != null and spawner.spawn_function.is_valid():
		spawner.spawn([peer_id, local_pos, label])
		return
	var player: Node = _instantiate_player_from_data([peer_id, local_pos, label])
	players.add_child(player, true)


func _despawn_player(peer_id: int) -> void:
	if _arena == null or not is_instance_valid(_arena):
		return
	var players: Node = _arena.get_node_or_null("Players")
	if players == null:
		return
	var node: Node = players.get_node_or_null(str(peer_id))
	if node != null:
		players.remove_child(node)
		node.queue_free()


func _release_props_held_by(peer_id: int) -> void:
	var tree: SceneTree = get_tree()
	if tree == null:
		return
	for node: Node in tree.get_nodes_in_group("grabbable"):
		if node is GrabbableProp and (node as GrabbableProp).holder_peer_id == peer_id:
			(node as GrabbableProp).release(Vector3.ZERO)


func _release_all_held_props() -> void:
	var tree: SceneTree = get_tree()
	if tree == null:
		return
	for node: Node in tree.get_nodes_in_group("grabbable"):
		if node is GrabbableProp and (node as GrabbableProp).holder_peer_id != 0:
			(node as GrabbableProp).release(Vector3.ZERO)


func _reset_arena_props() -> void:
	var tree: SceneTree = get_tree()
	if tree == null:
		return
	for node: Node in tree.get_nodes_in_group("grabbable"):
		if node is GrabbableProp:
			(node as GrabbableProp).reset_for_run()


func _rename_player(peer_id: int, value: String) -> void:
	if _arena == null or not is_instance_valid(_arena):
		return
	var node: Node = _arena.get_node_or_null("Players/%d" % peer_id)
	if node is PlayerController:
		(node as PlayerController).set_display_name(value)


func _spawn_for(peer_id: int) -> Node3D:
	var spawns: Node = _arena.get_node("SpawnPoints")
	var count: int = spawns.get_child_count()
	var index: int = 0 if count == 0 else (peer_id - 1) % count
	if count == 0:
		return _arena
	return spawns.get_child(index) as Node3D


func _name_for(peer_id: int) -> String:
	if NetworkManager.peers.has(peer_id):
		return String(NetworkManager.peers[peer_id].get("name", "Player"))
	if peer_id == multiplayer.get_unique_id():
		return _name_text()
	return "Player %d" % peer_id


func _remember_name() -> void:
	NetworkManager.local_player_name = _name_text()


func _name_text() -> String:
	var value: String = _name_edit.text.strip_edges()
	return value if not value.is_empty() else "Player"


func _endpoint() -> Dictionary[String, Variant]:
	var text: String = _address_edit.text.strip_edges()
	if text.is_empty():
		return {"host": "127.0.0.1", "port": NetworkManager.DEFAULT_PORT}
	var split_at: int = text.rfind(":")
	if split_at <= 0:
		return {"host": text, "port": NetworkManager.DEFAULT_PORT}
	var host: String = text.substr(0, split_at)
	var port_text: String = text.substr(split_at + 1)
	if host.is_empty():
		host = "127.0.0.1"
	if not port_text.is_valid_int():
		return {"host": host, "port": -1}
	return {"host": host, "port": int(port_text)}


func _render_status() -> void:
	var net_text: String = "Offline"
	match NetworkManager.status:
		"hosting":
			net_text = "Hosting on port %d" % NetworkManager.bound_port
			if NetworkManager.dedicated_server:
				net_text = "Dedicated server on port %d" % NetworkManager.bound_port
		"connecting":
			net_text = "Connecting"
		"connected":
			net_text = "Connected"
		"error":
			net_text = "Network error"
		_:
			net_text = "Offline"
	_status_label.text = "%s  ·  %s" % [net_text, GameState.phase_name()]
	_sync_buttons()


func _set_status(text: String) -> void:
	_status_label.text = text
	_sync_buttons()


func _sync_buttons() -> void:
	var busy: bool = NetworkManager.status == "hosting" or NetworkManager.status == "connected" or NetworkManager.status == "connecting"
	_host_button.disabled = busy or NetworkManager.dedicated_server
	_join_button.disabled = busy or NetworkManager.dedicated_server
	_leave_button.disabled = NetworkManager.status == "offline" or NetworkManager.status == "error"


func _release_cursor() -> void:
	if DisplayServer.get_name() != "headless":
		Input.mouse_mode = Input.MOUSE_MODE_VISIBLE


func _has_server_authority() -> bool:
	return not NetworkManager.is_online() or multiplayer.is_server()
