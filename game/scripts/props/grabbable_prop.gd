class_name GrabbableProp
extends RigidBody3D

## Server-authoritative physics prop that players grab, carry via velocity steering, and throw.

signal grabbed(holder_peer_id: int)
signal released(throw_impulse: Vector3)

const BONK_SPEED: float = 2.5
const MAX_BONK_IMPULSE: float = 14.0
const MAX_THROW_IMPULSE: float = 60.0
const MAX_GRAB_RANGE: float = 4.0
const CARRY_GAIN: float = 14.0
const CARRY_FORCE: float = 140.0
const MAX_CARRY_SPEED: float = 12.0
const TETHER_LENGTH: float = 3.5
const EXCEPTION_CLEAR_DELAY: float = 0.25

@export var prop_name: String = "Scrap Crate"
@export var scrap_value: int = 25
@export var weight_kg: float = 6.0
@export var crate_color: Color = Color(0.7, 0.46, 0.24, 1.0)

var holder_peer_id: int = 0
var ownership_epoch: int = 0
var collected: bool = false

var _spawn_transform: Transform3D = Transform3D.IDENTITY
var _default_gravity_scale: float = 1.0
var _prev_linear_velocity: Vector3 = Vector3.ZERO
var _net_tick: int = 0
var _sent_sleep_snapshot: bool = false
var _last_snapshot_tick: int = -1
var _has_remote_target: bool = false
var _remote_target_pos: Vector3 = Vector3.ZERO
var _remote_target_rot: Vector3 = Vector3.ZERO
var _holder_body: Node3D = null


func _ready() -> void:
	add_to_group("grabbable")
	_spawn_transform = global_transform
	_default_gravity_scale = gravity_scale
	mass = maxf(weight_kg, 0.1)
	collision_layer = 4
	collision_mask = 7
	max_contacts_reported = 6
	contact_monitor = true
	body_entered.connect(_on_body_entered)
	_apply_color()
	if _is_remote_client():
		freeze_mode = RigidBody3D.FREEZE_MODE_KINEMATIC
		freeze = true


func grab(next_holder_peer_id: int) -> void:
	if next_holder_peer_id <= 0:
		return
	if holder_peer_id != 0 and holder_peer_id != next_holder_peer_id:
		return
	if _is_remote_client():
		rpc_request_grab.rpc_id(1, next_holder_peer_id)
		return
	if _is_online_server():
		ownership_epoch += 1
		rpc_confirm_grab.rpc(next_holder_peer_id, ownership_epoch)
		return
	ownership_epoch += 1
	_apply_grab(next_holder_peer_id, ownership_epoch)


func release(throw_impulse: Vector3) -> void:
	var clamped: Vector3 = _sanitize_impulse(throw_impulse)
	if _is_remote_client():
		rpc_request_release.rpc_id(1, clamped)
		return
	if _is_online_server():
		ownership_epoch += 1
		rpc_confirm_release.rpc(clamped, ownership_epoch)
		return
	ownership_epoch += 1
	_apply_release(clamped, ownership_epoch)


func reset_for_run() -> void:
	if _is_remote_client():
		return
	if holder_peer_id != 0:
		release(Vector3.ZERO)
	collected = false
	_sent_sleep_snapshot = false
	_prev_linear_velocity = Vector3.ZERO
	if _is_online_server():
		ownership_epoch += 1
		rpc_reset_prop.rpc(_spawn_transform.origin, _spawn_transform.basis.get_euler(), ownership_epoch)
	else:
		_apply_reset(_spawn_transform.origin, _spawn_transform.basis.get_euler(), ownership_epoch)


func _physics_process(delta: float) -> void:
	if _is_remote_client():
		if not freeze:
			freeze_mode = RigidBody3D.FREEZE_MODE_KINEMATIC
			freeze = true
		if _has_remote_target:
			var blend: float = clampf(delta * 18.0, 0.0, 1.0)
			global_position = global_position.lerp(_remote_target_pos, blend)
			var target_basis := Basis.from_euler(_remote_target_rot)
			global_basis = global_basis.slerp(target_basis, blend)
		return

	if holder_peer_id != 0:
		_steer_toward_holder(delta)

	_prev_linear_velocity = linear_velocity

	if not _is_online_server():
		return
	if sleeping and holder_peer_id == 0:
		if not _sent_sleep_snapshot:
			_net_tick += 1
			_sent_sleep_snapshot = true
			rpc_sync_sleep.rpc(_net_tick, global_position, global_rotation)
		return
	_sent_sleep_snapshot = false
	_net_tick += 1
	if _net_tick % 3 != 0:
		return
	rpc_sync_body.rpc(_net_tick, global_position, global_rotation)


@rpc("any_peer", "call_local", "reliable")
func rpc_request_grab(next_holder_peer_id: int) -> void:
	if not multiplayer.is_server():
		return
	if GameState.phase != GameState.Phase.IN_RUN:
		return
	var sender: int = _sender_id()
	if sender != next_holder_peer_id or sender <= 0:
		return
	if holder_peer_id != 0:
		return
	if _peer_already_holds_prop(sender):
		return
	var holder: Node3D = _find_player_by_peer_id(sender)
	if holder == null:
		return
	if holder.global_position.distance_to(global_position) > MAX_GRAB_RANGE:
		return
	ownership_epoch += 1
	rpc_confirm_grab.rpc(next_holder_peer_id, ownership_epoch)


@rpc("authority", "call_local", "reliable")
func rpc_confirm_grab(next_holder_peer_id: int, next_epoch: int) -> void:
	if next_epoch < ownership_epoch:
		return
	_apply_grab(next_holder_peer_id, next_epoch)


@rpc("any_peer", "call_local", "reliable")
func rpc_request_release(throw_impulse: Vector3) -> void:
	if not multiplayer.is_server():
		return
	if holder_peer_id == 0:
		return
	var sender: int = _sender_id()
	if sender != holder_peer_id:
		return
	if not throw_impulse.is_finite():
		return
	var clamped: Vector3 = _sanitize_impulse(throw_impulse)
	ownership_epoch += 1
	rpc_confirm_release.rpc(clamped, ownership_epoch)


@rpc("authority", "call_local", "reliable")
func rpc_confirm_release(throw_impulse: Vector3, next_epoch: int) -> void:
	if next_epoch < ownership_epoch:
		return
	_apply_release(throw_impulse, next_epoch)


@rpc("authority", "call_local", "reliable")
func rpc_reset_prop(pos: Vector3, rot: Vector3, next_epoch: int) -> void:
	_apply_reset(pos, rot, next_epoch)


@rpc("authority", "unreliable_ordered")
func rpc_sync_body(tick: int, pos: Vector3, rot: Vector3) -> void:
	if not _is_remote_client():
		return
	if tick <= _last_snapshot_tick or not pos.is_finite() or not rot.is_finite():
		return
	_last_snapshot_tick = tick
	_remote_target_pos = pos
	_remote_target_rot = rot
	_has_remote_target = true


@rpc("authority", "reliable")
func rpc_sync_sleep(tick: int, pos: Vector3, rot: Vector3) -> void:
	if not _is_remote_client():
		return
	if tick < _last_snapshot_tick or not pos.is_finite() or not rot.is_finite():
		return
	_last_snapshot_tick = tick
	_remote_target_pos = pos
	_remote_target_rot = rot
	_has_remote_target = true


func _apply_grab(next_holder_peer_id: int, next_epoch: int) -> void:
	ownership_epoch = next_epoch
	holder_peer_id = next_holder_peer_id
	_holder_body = _find_player_by_peer_id(next_holder_peer_id)
	if _holder_body != null:
		add_collision_exception_with(_holder_body)
	if not _is_remote_client():
		freeze = false
		gravity_scale = 0.0
		sleeping = false
		_sent_sleep_snapshot = false
	grabbed.emit(holder_peer_id)


func _apply_release(throw_impulse: Vector3, next_epoch: int) -> void:
	var prev_holder: Node3D = _holder_body
	var was_held: bool = holder_peer_id != 0
	ownership_epoch = next_epoch
	holder_peer_id = 0
	_holder_body = null
	if not _is_remote_client():
		freeze = false
		gravity_scale = _default_gravity_scale
		sleeping = false
		_sent_sleep_snapshot = false
		if was_held and throw_impulse != Vector3.ZERO:
			apply_central_impulse(throw_impulse)
	if prev_holder != null:
		_schedule_exception_removal(prev_holder, next_epoch)
	released.emit(throw_impulse)


func _apply_reset(pos: Vector3, rot: Vector3, next_epoch: int) -> void:
	ownership_epoch = next_epoch
	if _holder_body != null and is_instance_valid(_holder_body):
		remove_collision_exception_with(_holder_body)
	holder_peer_id = 0
	_holder_body = null
	collected = false
	_prev_linear_velocity = Vector3.ZERO
	_sent_sleep_snapshot = false
	_last_snapshot_tick = -1
	_remote_target_pos = pos
	_remote_target_rot = rot
	_has_remote_target = _is_remote_client()
	if _is_remote_client():
		freeze_mode = RigidBody3D.FREEZE_MODE_KINEMATIC
		freeze = true
		global_position = pos
		global_rotation = rot
	else:
		freeze = false
		gravity_scale = _default_gravity_scale
		linear_velocity = Vector3.ZERO
		angular_velocity = Vector3.ZERO
		PhysicsServer3D.body_set_state(
			get_rid(),
			PhysicsServer3D.BODY_STATE_TRANSFORM,
			Transform3D(Basis.from_euler(rot), pos)
		)
		global_position = pos
		global_rotation = rot


func _steer_toward_holder(delta: float) -> void:
	if _holder_body == null or not is_instance_valid(_holder_body):
		_holder_body = _find_player_by_peer_id(holder_peer_id)
	if _holder_body == null or not is_instance_valid(_holder_body):
		release(Vector3.ZERO)
		return
	var target_node: Node3D = _holder_body.get_node_or_null("Camera3D/HoldPoint") as Node3D
	var target_pos: Vector3 = target_node.global_position if target_node != null else _holder_body.global_position + Vector3(0.0, 1.2, 0.0)
	var offset: Vector3 = target_pos - global_position
	if offset.length() > TETHER_LENGTH:
		release(Vector3.ZERO)
		return
	var wanted: Vector3 = (offset * CARRY_GAIN).limit_length(MAX_CARRY_SPEED)
	linear_velocity = linear_velocity.move_toward(wanted, (CARRY_FORCE / maxf(mass, 0.1)) * delta)
	angular_velocity = angular_velocity.move_toward(Vector3.ZERO, 6.0 * delta)


func _schedule_exception_removal(prev_holder: Node3D, release_epoch: int) -> void:
	var tree: SceneTree = get_tree()
	if tree == null:
		if is_instance_valid(prev_holder):
			remove_collision_exception_with(prev_holder)
		return
	var timer: SceneTreeTimer = tree.create_timer(EXCEPTION_CLEAR_DELAY)
	timer.timeout.connect(func() -> void:
		if not is_instance_valid(self) or not is_instance_valid(prev_holder):
			return
		# Only clear if this prop has not been re-grabbed by the same player.
		if ownership_epoch == release_epoch or _holder_body != prev_holder:
			remove_collision_exception_with(prev_holder)
	)


func _on_body_entered(body: Node) -> void:
	if holder_peer_id != 0 or body == null:
		return
	if not body.is_in_group("players") or not body.has_method("apply_bonk"):
		return
	if _is_remote_client():
		return
	var body_vel: Vector3 = Vector3.ZERO
	if body is CharacterBody3D:
		body_vel = (body as CharacterBody3D).velocity
	var impact_vel: Vector3 = _prev_linear_velocity - body_vel
	var speed: float = impact_vel.length()
	if speed < BONK_SPEED:
		return
	var impulse: Vector3 = impact_vel * clampf(mass * 0.22, 0.65, 2.5)
	impulse.y = maxf(impulse.y, 2.0)
	if impulse.length() > MAX_BONK_IMPULSE:
		impulse = impulse.normalized() * MAX_BONK_IMPULSE
	body.call("apply_bonk", impulse)


func _peer_already_holds_prop(peer_id: int) -> bool:
	var tree: SceneTree = get_tree()
	if tree == null:
		return false
	for node: Node in tree.get_nodes_in_group("grabbable"):
		if node is GrabbableProp and (node as GrabbableProp).holder_peer_id == peer_id:
			return true
	return false


func _find_player_by_peer_id(peer_id: int) -> Node3D:
	var tree: SceneTree = get_tree()
	if tree == null:
		return null
	for node: Node in tree.get_nodes_in_group("players"):
		if node is Node3D and str(node.name).to_int() == peer_id:
			return node as Node3D
	return null


func _sanitize_impulse(impulse: Vector3) -> Vector3:
	if not impulse.is_finite():
		return Vector3.ZERO
	if impulse.length() > MAX_THROW_IMPULSE:
		return impulse.normalized() * MAX_THROW_IMPULSE
	return impulse


func _apply_color() -> void:
	var mesh_node := get_node_or_null("Mesh") as MeshInstance3D
	if mesh_node == null:
		return
	var material := StandardMaterial3D.new()
	material.albedo_color = crate_color
	material.roughness = 0.82
	mesh_node.material_override = material


func _sender_id() -> int:
	var sender: int = multiplayer.get_remote_sender_id()
	if sender == 0:
		return multiplayer.get_unique_id()
	return sender


func _is_online() -> bool:
	var peer: MultiplayerPeer = multiplayer.multiplayer_peer
	return peer != null and not (peer is OfflineMultiplayerPeer)


func _is_remote_client() -> bool:
	return _is_online() and not multiplayer.is_server()


func _is_online_server() -> bool:
	return _is_online() and multiplayer.is_server()
