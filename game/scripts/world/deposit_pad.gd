extends Area3D

## Scores a released scrap prop once while a run is active.


func _ready() -> void:
	monitoring = true
	monitorable = false
	collision_layer = 16
	collision_mask = 4
	body_entered.connect(_on_body_entered)
	GameState.phase_changed.connect(_on_phase_changed)


func _on_body_entered(body: Node3D) -> void:
	if not (body is GrabbableProp):
		return
	var prop := body as GrabbableProp
	if not prop.released.is_connected(_on_prop_released):
		prop.released.connect(_on_prop_released.bind(prop))
	_try_score(prop)


func _on_prop_released(_throw_impulse: Vector3, prop: GrabbableProp) -> void:
	if is_instance_valid(prop) and overlaps_body(prop):
		_try_score(prop)


func _on_phase_changed(next_phase: int) -> void:
	if next_phase != int(GameState.Phase.IN_RUN):
		return
	for body: Node3D in get_overlapping_bodies():
		if body is GrabbableProp:
			_try_score(body as GrabbableProp)


func _try_score(prop: GrabbableProp) -> void:
	if not _simulation_owner():
		return
	if prop.holder_peer_id != 0 or prop.collected:
		return
	if GameState.phase != GameState.Phase.IN_RUN:
		return
	prop.collected = true
	GameState.add_score(prop.scrap_value)


func _simulation_owner() -> bool:
	var peer: MultiplayerPeer = multiplayer.multiplayer_peer
	var online := peer != null and not (peer is OfflineMultiplayerPeer)
	return not online or multiplayer.is_server()
