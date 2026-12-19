extends SceneTree
## Captures a PNG screenshot of any Godot 4.7 scene for the Discord Asset Gallery.
## Usage (non-headless so the GPU renders pixels):
##   godot --path game --script res://tools/capture_preview.gd -- --scene res://scenes/world/test_arena.tscn --out preview.png

var _out_path: String = "preview.png"
var _scene_path: String = "res://scenes/world/test_arena.tscn"
var _frames_left: int = 4


func _initialize() -> void:
	_parse_args()
	var packed: Resource = ResourceLoader.load(_scene_path)
	if packed == null or not (packed is PackedScene):
		push_error("Failed to load PackedScene: " + _scene_path)
		quit(1)
		return

	var instance: Node = (packed as PackedScene).instantiate()
	root.add_child(instance)
	_ensure_preview_camera(instance)


func _process(_delta: float) -> bool:
	_frames_left -= 1
	if _frames_left > 0:
		return false

	var image: Image = root.get_texture().get_image()
	if image == null or image.is_empty():
		push_error("Captured empty image (make sure Godot is not launched with --headless).")
		quit(2)
		return true

	var err: Error = image.save_png(_out_path)
	if err != OK:
		push_error("Failed saving PNG to %s (error %d)" % [_out_path, err])
		quit(3)
		return true

	print("PREVIEW_SAVED=" + _out_path)
	quit(0)
	return true


func _parse_args() -> void:
	var user_args: PackedStringArray = OS.get_cmdline_user_args()
	var i: int = 0
	while i < user_args.size():
		var arg: String = user_args[i]
		if arg == "--scene" and i + 1 < user_args.size():
			_scene_path = user_args[i + 1]
			i += 2
		elif arg == "--out" and i + 1 < user_args.size():
			_out_path = user_args[i + 1]
			i += 2
		else:
			i += 1


func _ensure_preview_camera(scene_root: Node) -> void:
	if _has_camera3d(scene_root):
		return
	var cam := Camera3D.new()
	cam.name = "PreviewCamera"
	cam.position = Vector3(8.0, 6.0, 8.0)
	cam.current = true
	scene_root.add_child(cam)
	cam.look_at(Vector3(0.0, 1.0, 0.0), Vector3.UP)


func _has_camera3d(node: Node) -> bool:
	if node is Camera3D:
		(node as Camera3D).current = true
		return true
	for child: Node in node.get_children():
		if _has_camera3d(child):
			return true
	return false
