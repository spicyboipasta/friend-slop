extends Node

## Server-authoritative run phase, run_id, and scrap score.

enum Phase { LOBBY, IN_RUN, SUMMARY }

signal phase_changed(new_phase: int)
signal score_changed(current_score: int, quota_target: int)

var phase: Phase = Phase.LOBBY
var run_id: int = 0
var quota_target: int = 100
var current_score: int = 0


func start_run(quota: int = -1) -> void:
	if not _has_authority():
		rpc_request_phase.rpc_id(1, int(Phase.IN_RUN))
		return
	if quota > 0:
		quota_target = quota
	if not _transition_ok(phase, Phase.IN_RUN):
		return
	run_id += 1
	_commit(Phase.IN_RUN, 0)


func return_to_lobby() -> void:
	if not _has_authority():
		rpc_request_phase.rpc_id(1, int(Phase.LOBBY))
		return
	if not _transition_ok(phase, Phase.LOBBY):
		return
	_commit(Phase.LOBBY, 0)


func add_score(amount: int) -> void:
	if not _has_authority():
		return
	if amount <= 0 or phase != Phase.IN_RUN:
		return
	var next_score: int = current_score + amount
	var next_phase: Phase = phase
	if next_score >= quota_target:
		next_phase = Phase.SUMMARY
	_commit(next_phase, next_score)


func sync_to_peer(peer_id: int) -> void:
	if not _is_online() or not multiplayer.is_server():
		return
	if peer_id <= 1:
		return
	rpc_sync_state.rpc_id(peer_id, int(phase), run_id, current_score, quota_target)


func force_local_lobby() -> void:
	_apply_state(Phase.LOBBY, run_id, 0, quota_target)


func phase_name() -> String:
	match phase:
		Phase.LOBBY:
			return "Lobby"
		Phase.IN_RUN:
			return "In Run"
		Phase.SUMMARY:
			return "Summary"
		_:
			return "Unknown"


@rpc("any_peer", "call_local", "reliable")
func rpc_request_phase(next_phase_value: int) -> void:
	if not multiplayer.is_server():
		return
	var sender: int = multiplayer.get_remote_sender_id()
	if sender == 0:
		sender = multiplayer.get_unique_id()
	if _is_online() and sender != multiplayer.get_unique_id():
		return
	var next_phase: Phase = _phase_from_int(next_phase_value)
	if not _transition_ok(phase, next_phase):
		return
	var score: int = current_score
	if next_phase == Phase.LOBBY or next_phase == Phase.IN_RUN:
		score = 0
	if next_phase == Phase.IN_RUN:
		run_id += 1
	_commit(next_phase, score)


@rpc("authority", "call_local", "reliable")
func rpc_sync_state(next_phase_value: int, next_run_id: int, score: int, quota: int) -> void:
	_apply_state(_phase_from_int(next_phase_value), next_run_id, score, quota)


func _commit(next_phase: Phase, score: int) -> void:
	_apply_state(next_phase, run_id, score, quota_target)
	if _is_online() and multiplayer.is_server():
		var peer: MultiplayerPeer = multiplayer.multiplayer_peer
		if peer != null:
			peer.refuse_new_connections = (phase != Phase.LOBBY)
		rpc_sync_state.rpc(int(phase), run_id, current_score, quota_target)


func _apply_state(next_phase: Phase, next_run_id: int, score: int, quota: int) -> void:
	var phase_did_change: bool = phase != next_phase
	var score_did_change: bool = current_score != score or quota_target != quota or run_id != next_run_id
	if not phase_did_change and not score_did_change:
		return
	phase = next_phase
	run_id = next_run_id
	current_score = score
	quota_target = quota
	if phase_did_change:
		phase_changed.emit(int(phase))
	if score_did_change or phase_did_change:
		score_changed.emit(current_score, quota_target)


func _transition_ok(current: Phase, next: Phase) -> bool:
	if current == next:
		return false
	match current:
		Phase.LOBBY:
			return next == Phase.IN_RUN
		Phase.IN_RUN:
			return next == Phase.SUMMARY or next == Phase.LOBBY
		Phase.SUMMARY:
			return next == Phase.LOBBY
		_:
			return false


func _phase_from_int(value: int) -> Phase:
	match value:
		int(Phase.IN_RUN):
			return Phase.IN_RUN
		int(Phase.SUMMARY):
			return Phase.SUMMARY
		_:
			return Phase.LOBBY


func _has_authority() -> bool:
	return not _is_online() or multiplayer.is_server()


func _is_online() -> bool:
	var peer: MultiplayerPeer = multiplayer.multiplayer_peer
	return peer != null and not (peer is OfflineMultiplayerPeer)
