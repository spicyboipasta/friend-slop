class_name PlayerController
extends CharacterBody3D

## Local-authority first-person body with grab, throw, and bonk (starter phase before server-authoritative movement).

const MOVE_SPEED: float = 5.0
const SPRINT_SPEED: float = 8.5
const STUMBLE_SPEED: float = 1.8
const JUMP_VELOCITY: float = 4.8
const MOUSE_SENS: float = 0.0025
const STUMBLE_SEC: float = 0.45
const BONK_IMMUNITY_SEC: float = 0.5
const MAX_BONK_IMPULSE: float = 14.0
const THROW_IMPULSE: float = 48.0
const TALK_COLOR := Color(0.45, 1.0, 0.55, 1.0)
const IDLE_COLOR := Color(0.9, 0.92, 0.95, 1.0)

@onready var camera: Camera3D = $Camera3D as Camera3D
@onready var ray: RayCast3D = $Camera3D/RayCast3D as RayCast3D
@onready var hold_point: Marker3D = $Camera3D/HoldPoint as Marker3D
@onready var nametag: Label3D = $NameTag as Label3D

var display_name: String = "Player"
var held_prop: GrabbableProp = null
var stumble_time: float = 0.0

var _gravity: float = 9.8
var _bonk_immunity_time: float = 0.0
var _suppress_throw_click: bool = false


func _enter_tree() -> void:
	add_to_group("players")
	var peer_id: int = str(name).to_int()
	if peer_id > 0:
		set_multiplayer_authority(peer_id)


func _ready() -> void:
	_gravity = float(ProjectSettings.get_setting("physics/3d/default_gravity", 9.8))
	collision_layer = 2
	collision_mask = 7
	ray.add_exception(self)
	ray.collision_mask = 5
	nametag.text = display_name
	camera.current = is_multiplayer_authority()
	GameState.phase_changed.connect(_on_phase_changed)
	call_deferred("_bind_existing_props")
	_on_phase_changed(int(GameState.phase))


func set_display_name(value: String) -> void:
	display_name = value if not value.is_empty() else "Player"
	if is_node_ready() and nametag != null:
		nametag.text = display_name


func apply_bonk(impulse: Vector3) -> void:
	if not impulse.is_finite() or impulse.length_squared() < 0.0001:
		return
	var clamped: Vector3 = impulse
	if clamped.length() > MAX_BONK_IMPULSE:
		clamped = clamped.normalized() * MAX_BONK_IMPULSE
	if _is_online() and not is_multiplayer_authority():
		if not multiplayer.is_server():
			return
		rpc_apply_bonk.rpc_id(get_multiplayer_authority(), clamped)
		return
	_apply_bonk_local(clamped)


func _unhandled_input(event: InputEvent) -> void:
	if not is_multiplayer_authority() or not _controls_enabled():
		return
	if event.is_action_pressed("ui_cancel"):
		Input.mouse_mode = Input.MOUSE_MODE_VISIBLE
		return
	if event is InputEventMouseButton:
		var click := event as InputEventMouseButton
		if click.pressed and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED and _mouse_allowed():
			Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
			_suppress_throw_click = true
		return
	if event is InputEventMouseMotion and Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
		var motion := event as InputEventMouseMotion
		rotate_y(-motion.relative.x * MOUSE_SENS)
		camera.rotation.x = clampf(
			camera.rotation.x - motion.relative.y * MOUSE_SENS,
			deg_to_rad(-80.0),
			deg_to_rad(80.0)
		)


func _physics_process(delta: float) -> void:
	if not is_multiplayer_authority():
		return

	if _bonk_immunity_time > 0.0:
		_bonk_immunity_time = maxf(_bonk_immunity_time - delta, 0.0)

	if not is_on_floor():
		velocity.y -= _gravity * delta

	var talking: bool = false
	if _controls_enabled():
		if Input.is_action_just_pressed("jump") and is_on_floor() and stumble_time <= 0.0:
			velocity.y = JUMP_VELOCITY
		var input_dir: Vector2 = Input.get_vector("move_left", "move_right", "move_forward", "move_back")
		var direction: Vector3 = global_transform.basis * Vector3(input_dir.x, 0.0, input_dir.y)
		if direction.length_squared() > 0.0001:
			direction = direction.normalized()
		var speed: float = MOVE_SPEED
		if stumble_time > 0.0:
			speed = STUMBLE_SPEED
			stumble_time = maxf(stumble_time - delta, 0.0)
			if stumble_time <= 0.0:
				_bonk_immunity_time = BONK_IMMUNITY_SEC
		elif Input.is_action_pressed("sprint"):
			speed = SPRINT_SPEED
		if direction == Vector3.ZERO:
			velocity.x = move_toward(velocity.x, 0.0, MOVE_SPEED)
			velocity.z = move_toward(velocity.z, 0.0, MOVE_SPEED)
		else:
			velocity.x = direction.x * speed
			velocity.z = direction.z * speed
		if Input.is_action_just_pressed("interact"):
			_interact()
		if Input.is_action_just_pressed("throw_prop"):
			if _suppress_throw_click:
				_suppress_throw_click = false
			else:
				_throw()
		talking = Input.is_action_pressed("push_to_talk")
		nametag.modulate = TALK_COLOR if talking else IDLE_COLOR
	else:
		_suppress_throw_click = false
		velocity.x = move_toward(velocity.x, 0.0, MOVE_SPEED)
		velocity.z = move_toward(velocity.z, 0.0, MOVE_SPEED)

	move_and_slide()
	if _is_online():
		_send_pose(talking)


@rpc("any_peer", "call_local", "reliable")
func rpc_apply_bonk(impulse: Vector3) -> void:
	if not is_multiplayer_authority():
		return
	var sender: int = multiplayer.get_remote_sender_id()
	if _is_online() and sender != 1 and sender != 0:
		return
	if not impulse.is_finite():
		return
	var clamped: Vector3 = impulse
	if clamped.length() > MAX_BONK_IMPULSE:
		clamped = clamped.normalized() * MAX_BONK_IMPULSE
	_apply_bonk_local(clamped)


@rpc("authority", "unreliable_ordered")
func rpc_sync_pose(pos: Vector3, yaw: float, pitch: float, held_path: NodePath, talking: bool) -> void:
	if is_multiplayer_authority():
		return
	if not pos.is_finite() or not is_finite(yaw) or not is_finite(pitch):
		return
	global_position = pos
	rotation.y = yaw
	camera.rotation.x = clampf(pitch, deg_to_rad(-80.0), deg_to_rad(80.0))
	_set_remote_held(held_path)
	nametag.modulate = TALK_COLOR if talking else IDLE_COLOR


func _apply_bonk_local(impulse: Vector3) -> void:
	if _bonk_immunity_time > 0.0:
		return
	velocity += impulse
	stumble_time = STUMBLE_SEC
	if held_prop != null and is_instance_valid(held_prop):
		var prop: GrabbableProp = held_prop
		held_prop = null
		prop.release(Vector3.ZERO)


func _interact() -> void:
	if held_prop != null and is_instance_valid(held_prop):
		var prop: GrabbableProp = held_prop
		held_prop = null
		prop.release(Vector3.ZERO)
		return
	held_prop = null
	if not ray.is_colliding():
		return
	var collider: Object = ray.get_collider()
	if collider is GrabbableProp:
		var prop := collider as GrabbableProp
		_bind_prop(prop)
		prop.grab(_peer_id())


func _throw() -> void:
	if held_prop == null or not is_instance_valid(held_prop):
		held_prop = null
		return
	var aim: Vector3 = (-camera.global_basis.z + Vector3.UP * 0.25).normalized()
	var impulse: Vector3 = aim * THROW_IMPULSE
	var prop: GrabbableProp = held_prop
	held_prop = null
	prop.release(impulse)


func _bind_existing_props() -> void:
	for node: Node in get_tree().get_nodes_in_group("grabbable"):
		if node is GrabbableProp:
			_bind_prop(node as GrabbableProp)


func _bind_prop(prop: GrabbableProp) -> void:
	if not prop.grabbed.is_connected(_on_prop_grabbed):
		prop.grabbed.connect(_on_prop_grabbed.bind(prop))
	if not prop.released.is_connected(_on_prop_released):
		prop.released.connect(_on_prop_released.bind(prop))


func _on_prop_grabbed(holder_peer_id: int, prop: GrabbableProp) -> void:
	if holder_peer_id == _peer_id():
		held_prop = prop


func _on_prop_released(_throw_impulse: Vector3, prop: GrabbableProp) -> void:
	if held_prop == prop:
		held_prop = null


func _set_remote_held(held_path: NodePath) -> void:
	if held_path.is_empty():
		held_prop = null
		return
	var node: Node = get_node_or_null(held_path)
	if node is GrabbableProp:
		var prop := node as GrabbableProp
		if prop.holder_peer_id == get_multiplayer_authority():
			held_prop = prop
			return
	held_prop = null


func _send_pose(talking: bool) -> void:
	var held_path := NodePath("")
	if held_prop != null and is_instance_valid(held_prop):
		held_path = held_prop.get_path()
	rpc_sync_pose.rpc(global_position, rotation.y, camera.rotation.x, held_path, talking)


func _controls_enabled() -> bool:
	return GameState.phase == GameState.Phase.IN_RUN


func _on_phase_changed(next_phase: int) -> void:
	if not is_multiplayer_authority():
		camera.current = false
		return
	camera.current = true
	if next_phase == int(GameState.Phase.IN_RUN) and _mouse_allowed():
		Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
	elif next_phase != int(GameState.Phase.IN_RUN) and _mouse_allowed():
		Input.mouse_mode = Input.MOUSE_MODE_VISIBLE


func _mouse_allowed() -> bool:
	return DisplayServer.get_name() != "headless"


func _peer_id() -> int:
	if _is_online():
		return get_multiplayer_authority()
	var from_name: int = str(name).to_int()
	return from_name if from_name > 0 else 1


func _is_online() -> bool:
	var peer: MultiplayerPeer = multiplayer.multiplayer_peer
	return peer != null and not (peer is OfflineMultiplayerPeer)
