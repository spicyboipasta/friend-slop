extends Node

## ENet session, peer roster, and dedicated-server launch.

signal peer_roster_changed
signal connection_status_changed(status: String)

const DEFAULT_PORT: int = 7777
const DEFAULT_MAX_PLAYERS: int = 8
const MAX_NAME_LENGTH: int = 24

var peers: Dictionary[int, Dictionary] = {}
var status: String = "offline"
var dedicated_server: bool = false
var local_player_name: String = "Player"
var bound_port: int = 0

var _closing: bool = false


func _ready() -> void:
	multiplayer.peer_connected.connect(_on_peer_connected)
	multiplayer.peer_disconnected.connect(_on_peer_disconnected)
	multiplayer.connected_to_server.connect(_on_connected_to_server)
	multiplayer.connection_failed.connect(_on_connection_failed)
	multiplayer.server_disconnected.connect(_on_server_disconnected)
	_launch_dedicated_server_from_args()


func wants_dedicated_server(args: PackedStringArray) -> bool:
	return args.has("--server")


func port_from_user_args(args: PackedStringArray, fallback: int = DEFAULT_PORT) -> int:
	var port: int = fallback
	for i: int in args.size():
		var arg: String = str(args[i])
		if arg == "--port" and i + 1 < args.size() and str(args[i + 1]).is_valid_int():
			port = int(args[i + 1])
		elif arg.begins_with("--port="):
			var value: String = arg.trim_prefix("--port=")
			if value.is_valid_int():
				port = int(value)
	return port


func host_game(port: int, max_players: int) -> Error:
	if port < 0 or port > 65535:
		_set_status("error")
		return ERR_INVALID_PARAMETER
	_shutdown_peer()
	peers.clear()
	peer_roster_changed.emit()
	var peer := ENetMultiplayerPeer.new()
	var clients: int = clampi(max_players, 1, 64)
	var err: Error = peer.create_server(port, clients)
	if err != OK:
		_set_status("error")
		return err
	peer.refuse_new_connections = (GameState.phase != GameState.Phase.LOBBY)
	multiplayer.multiplayer_peer = peer
	bound_port = port
	_set_status("hosting")
	return OK


func join_game(address: String, port: int) -> Error:
	var host: String = address.strip_edges()
	if host.is_empty():
		host = "127.0.0.1"
	if port <= 0 or port > 65535:
		_set_status("error")
		return ERR_INVALID_PARAMETER
	_shutdown_peer()
	peers.clear()
	peer_roster_changed.emit()
	var peer := ENetMultiplayerPeer.new()
	var err: Error = peer.create_client(host, port)
	if err != OK:
		_set_status("error")
		return err
	multiplayer.multiplayer_peer = peer
	bound_port = port
	_set_status("connecting")
	return OK


func leave_game() -> void:
	_shutdown_peer()
	peers.clear()
	bound_port = 0
	peer_roster_changed.emit()
	_set_status("offline")


func is_online() -> bool:
	return _is_online()


func register_local_player(player_name: String) -> void:
	var clean: String = _clean_name(player_name, 1)
	local_player_name = clean
	if not _is_online():
		peers[1] = {"name": clean, "ready": false}
		peer_roster_changed.emit()
		return
	if status == "hosting":
		rpc_register_player(clean)
	elif status == "connected":
		rpc_register_player.rpc_id(1, clean)


func set_local_ready(is_ready: bool) -> void:
	if GameState.phase != GameState.Phase.LOBBY:
		return
	if not _is_online():
		if peers.has(1):
			var info: Dictionary = peers[1]
			info["ready"] = is_ready
			peers[1] = info
			peer_roster_changed.emit()
		return
	if status == "hosting":
		rpc_set_ready(is_ready)
	elif status == "connected":
		rpc_set_ready.rpc_id(1, is_ready)


func reset_all_ready() -> void:
	if _is_online() and not multiplayer.is_server():
		return
	var changed: bool = false
	for peer_id: int in peers:
		var info: Dictionary = peers[peer_id]
		if bool(info.get("ready", false)):
			info["ready"] = false
			peers[peer_id] = info
			changed = true
	if changed:
		_publish_roster()


func _launch_dedicated_server_from_args() -> void:
	var args: PackedStringArray = OS.get_cmdline_user_args()
	if not wants_dedicated_server(args):
		return
	dedicated_server = true
	var port: int = port_from_user_args(args, DEFAULT_PORT)
	var err: Error = host_game(port, DEFAULT_MAX_PLAYERS)
	if err != OK:
		push_error("Dedicated server failed to bind port %d (%s)." % [port, error_string(err)])


@rpc("any_peer", "call_local", "reliable")
func rpc_register_player(player_name: String) -> void:
	if not multiplayer.is_server():
		return
	var sender: int = _sender_id()
	var clean: String = _clean_name(player_name, sender)
	var was_ready: bool = false
	if peers.has(sender):
		was_ready = bool(peers[sender].get("ready", false))
	peers[sender] = {"name": clean, "ready": was_ready}
	_publish_roster()


@rpc("any_peer", "call_local", "reliable")
func rpc_set_ready(is_ready: bool) -> void:
	if not multiplayer.is_server():
		return
	if GameState.phase != GameState.Phase.LOBBY:
		return
	var sender: int = _sender_id()
	var info: Dictionary = {}
	if peers.has(sender):
		info = peers[sender]
	else:
		info = {"name": _clean_name("", sender), "ready": false}
	info["ready"] = is_ready
	peers[sender] = info
	_publish_roster()


@rpc("authority", "call_local", "reliable")
func rpc_sync_roster(entries: Array) -> void:
	_apply_roster(entries)


func _publish_roster() -> void:
	peer_roster_changed.emit()
	if _is_online() and multiplayer.is_server():
		rpc_sync_roster.rpc(_roster_payload())


func _apply_roster(entries: Array) -> void:
	var next: Dictionary[int, Dictionary] = {}
	for i: int in entries.size():
		var entry: Variant = entries[i]
		if typeof(entry) != TYPE_ARRAY:
			continue
		var row: Array = entry as Array
		if row.size() < 3:
			continue
		next[int(row[0])] = {"name": String(row[1]), "ready": bool(row[2])}
	if _roster_equal(peers, next):
		return
	peers = next
	peer_roster_changed.emit()


func _roster_payload() -> Array:
	var entries: Array = []
	for peer_id: int in peers:
		var info: Dictionary = peers[peer_id]
		entries.append([peer_id, String(info.get("name", "")), bool(info.get("ready", false))])
	return entries


func _roster_equal(current: Dictionary[int, Dictionary], incoming: Dictionary[int, Dictionary]) -> bool:
	if current.size() != incoming.size():
		return false
	for peer_id: int in current:
		if not incoming.has(peer_id):
			return false
		var left: Dictionary = current[peer_id]
		var right: Dictionary = incoming[peer_id]
		if String(left.get("name", "")) != String(right.get("name", "")):
			return false
		if bool(left.get("ready", false)) != bool(right.get("ready", false)):
			return false
	return true


func _clean_name(player_name: String, peer_id: int) -> String:
	var sanitized: String = ""
	for i: int in player_name.length():
		var code: int = player_name.unicode_at(i)
		if code >= 32 and code != 127:
			sanitized += player_name.substr(i, 1)
	var clean: String = sanitized.strip_edges()
	if clean.is_empty():
		clean = "Player %d" % peer_id
	if clean.length() > MAX_NAME_LENGTH:
		clean = clean.substr(0, MAX_NAME_LENGTH)
	return clean


func _sender_id() -> int:
	var sender: int = multiplayer.get_remote_sender_id()
	if sender == 0:
		return multiplayer.get_unique_id()
	return sender


func _is_online() -> bool:
	var peer: MultiplayerPeer = multiplayer.multiplayer_peer
	return peer != null and not (peer is OfflineMultiplayerPeer)


func _shutdown_peer() -> void:
	if _closing:
		return
	_closing = true
	var peer: MultiplayerPeer = multiplayer.multiplayer_peer
	if peer != null and not (peer is OfflineMultiplayerPeer):
		peer.close()
	multiplayer.multiplayer_peer = OfflineMultiplayerPeer.new()
	_closing = false


func _set_status(next: String) -> void:
	status = next
	connection_status_changed.emit(status)


func _on_peer_connected(id: int) -> void:
	if status == "hosting":
		GameState.sync_to_peer(id)
		rpc_sync_roster.rpc_id(id, _roster_payload())
		connection_status_changed.emit(status)


func _on_peer_disconnected(id: int) -> void:
	if _closing or status != "hosting":
		return
	if peers.has(id):
		peers.erase(id)
		_publish_roster()
	if dedicated_server and peers.is_empty() and GameState.phase != GameState.Phase.LOBBY:
		GameState.return_to_lobby()


func _on_connected_to_server() -> void:
	_set_status("connected")
	if not local_player_name.is_empty():
		rpc_register_player.rpc_id(1, local_player_name)


func _on_connection_failed() -> void:
	_shutdown_peer()
	peers.clear()
	bound_port = 0
	peer_roster_changed.emit()
	_set_status("error")


func _on_server_disconnected() -> void:
	if _closing:
		return
	_shutdown_peer()
	peers.clear()
	bound_port = 0
	peer_roster_changed.emit()
	_set_status("offline")
