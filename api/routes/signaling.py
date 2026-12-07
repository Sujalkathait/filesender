"""
FileNexa WebRTC Signaling Handlers (Flask-SocketIO)
Handles authenticated room membership, room TTL expiration, rate-limited joining,
and validated WebRTC offer/answer/ICE candidate relay.
"""

from datetime import datetime, timezone
import re
import threading
import time
from flask import request
from flask_socketio import SocketIO, join_room, leave_room, close_room, emit
from api.config import (
    ALLOWED_EXPIRY_SECONDS,
    DEFAULT_P2P_ROOM_TTL_SECONDS,
    MAX_P2P_ROOM_TTL_SECONDS,
    MAX_SYSTEM_USERS,
    TRUST_PROXY,
)
from api.rate_limit import RateLimiter

_rooms_lock = threading.Lock()
_rooms_cond = threading.Condition(_rooms_lock)
_closing_rooms: set[str] = set()
active_rooms = {}
_burned_rooms: dict[str, float] = {}
_expired_rooms: dict[str, float] = {}
_TOMBSTONE_TTL_SECONDS = 900.0  # 15 minutes
_IN_TRANSFER_GRACE_SECONDS = 300.0  # Allow active stream up to 5 min to complete burn-on-read
_join_limiter = RateLimiter()
_ROOM_ID_RE = re.compile(r"^[0-9a-fA-F]{8,32}$")
_MAX_ROOM_MEMBERS = 2
_ALLOWED_EXPIRY_SET = frozenset(ALLOWED_EXPIRY_SECONDS)
_ALLOWED_SDP_TYPES = frozenset({"offer", "answer", "pranswer", "rollback"})
_ALLOWED_META_KEYS = frozenset({
    "fileName", "fileSize", "bundleSize", "fileCount", "mimeType", "transferId",
    "expiresAt", "ttlSeconds", "serverNow", "remainingSeconds", "burnOnRead",
    "iv", "salt", "wrappedKey", "wrapIV",
    "isBundle", "chunkSize", "totalChunks", "originalName", "originalSize",
})


def _valid_room(room) -> str:
    room = str(room or "").strip()[:128]
    if not room or not _ROOM_ID_RE.match(room):
        return ""
    return room.lower()


def _client_ip() -> str:
    if TRUST_PROXY:
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _parse_ttl_seconds(raw_ttl) -> int | None:
    if raw_ttl is None or raw_ttl == "":
        return None
    try:
        val = int(raw_ttl)
    except (TypeError, ValueError):
        return None
    if val not in _ALLOWED_EXPIRY_SET:
        return None
    return val


def _prune_tombstones_locked(now: float):
    for store in (_burned_rooms, _expired_rooms):
        stale = [k for k, ts in store.items() if (now - ts) > _TOMBSTONE_TTL_SECONDS]
        for k in stale:
            del store[k]


def _prune_expired_rooms_locked(now: float) -> list[str]:
    _prune_tombstones_locked(now)
    expired = [
        room_id
        for room_id, room_data in active_rooms.items()
        if room_data.get("expires_at") is not None
        and (
            (not room_data.get("in_transfer") and now >= room_data["expires_at"])
            or (room_data.get("in_transfer") and now >= room_data["expires_at"] + _IN_TRANSFER_GRACE_SECONDS)
        )
    ]
    for room_id in expired:
        del active_rooms[room_id]
        _expired_rooms[room_id] = now
        _closing_rooms.add(room_id)
    return expired


def get_room_status(room_id: str) -> dict:
    """Return current signaling room state without throwing 404."""
    room = _valid_room(room_id)
    now = time.time()
    now_iso = _format_expires_iso(now)
    if not room:
        return {
            "room": "",
            "active": False,
            "expired": False,
            "burned": False,
            "peer_count": 0,
            "ttl_seconds": 0,
            "expires_at": None,
            "server_now": now_iso,
            "remaining_seconds": None,
        }

    with _rooms_lock:
        _prune_expired_rooms_locked(now)
        room_data = active_rooms.get(room)
        if room_data:
            exp_ts = room_data.get("expires_at")
            rem = max(0.0, exp_ts - now) if exp_ts is not None else None
            return {
                "room": room,
                "active": True,
                "expired": False,
                "burned": False,
                "peer_count": len(room_data.get("members", [])),
                "ttl_seconds": room_data.get("ttl_seconds", 0),
                "expires_at": _format_expires_iso(exp_ts),
                "server_now": now_iso,
                "remaining_seconds": rem,
            }
        is_burned = room in _burned_rooms
        is_expired = room in _expired_rooms

    return {
        "room": room,
        "active": False,
        "expired": is_expired,
        "burned": is_burned,
        "peer_count": 0,
        "ttl_seconds": 0,
        "expires_at": None,
        "server_now": now_iso,
        "remaining_seconds": 0.0 if (is_expired or is_burned) else None,
    }


def sweep_expired_rooms(socketio: SocketIO | None):
    """Background sweep to notify idle rooms when their TTL expires."""
    now = time.time()
    with _rooms_lock:
        expired = _prune_expired_rooms_locked(now)
    if not expired or not socketio:
        with _rooms_cond:
            for room_id in expired:
                _closing_rooms.discard(room_id)
            _rooms_cond.notify_all()
        return
    try:
        for room_id in expired:
            try:
                socketio.emit("room_expired", {"room": room_id, "reason": "time_limit_expired"}, to=room_id)
                socketio.server.close_room(room_id, namespace="/")
            except Exception:
                pass
    finally:
        with _rooms_cond:
            for room_id in expired:
                _closing_rooms.discard(room_id)
            _rooms_cond.notify_all()


def _emit_room_expired(rooms: list[str]):
    if not rooms:
        return
    try:
        for room_id in rooms:
            emit("room_expired", {"room": room_id, "reason": "time_limit_expired"}, to=room_id)
            try:
                close_room(room_id)
            except Exception:
                pass
    finally:
        with _rooms_cond:
            for room_id in rooms:
                _closing_rooms.discard(room_id)
            _rooms_cond.notify_all()


def _check_member_active(room: str, sid: str) -> tuple[bool, list[str]]:
    """Verify SID belongs to an active non-expired room while pruning expired rooms."""
    now = time.time()
    with _rooms_lock:
        expired = _prune_expired_rooms_locked(now)
        room_data = active_rooms.get(room)
        is_member = bool(room_data and sid in room_data.get("members", []))
    return is_member, expired


def _format_expires_iso(expires_at: float | None) -> str | None:
    if expires_at is None:
        return None
    return datetime.fromtimestamp(expires_at, tz=timezone.utc).isoformat()


def register_signaling_handlers(socketio: SocketIO):
    """Register all SocketIO event handlers for WebRTC signaling."""

    @socketio.on("connect")
    def handle_connect():
        pass

    @socketio.on("join_room")
    def handle_join_room(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        role = str(data.get("role", "peer"))[:32]
        if role not in ("sender", "receiver", "peer"):
            role = "peer"
        if not room:
            return

        if not _join_limiter.is_allowed("signaling_join", _client_ip()):
            emit("room_full", {
                "room": room,
                "reason": "rate_limited",
                "detail": "Too many connection attempts. Please wait a minute and retry."
            })
            return

        now = time.time()
        raw_ttl = data.get("ttl_seconds") if "ttl_seconds" in data else data.get("ttlSeconds")
        requested_ttl = _parse_ttl_seconds(raw_ttl)

        if role == "sender" and requested_ttl is None:
            emit("room_error", {
                "room": room,
                "reason": "invalid_ttl",
                "detail": "Expiry countdown is required. Choose 15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min."
            })
            return

        with _rooms_cond:
            while room in _closing_rooms:
                _rooms_cond.wait(timeout=1.0)
            expired = _prune_expired_rooms_locked(now)
            expired_target = room if room in expired else None
            is_already_burned = room in _burned_rooms and room not in active_rooms
            is_already_expired = room in _expired_rooms and room not in active_rooms

        # Notify and close Socket.IO membership for all expired rooms before admitting new members
        _emit_room_expired(expired)

        if role == "receiver":
            if is_already_burned:
                emit("transfer_burned", {"room": room, "reason": "burn_after_read"})
                return
            if expired_target == room or is_already_expired:
                emit("room_expired", {"room": room, "reason": "time_limit_expired"})
                return

        with _rooms_cond:
            while room in _closing_rooms:
                _rooms_cond.wait(timeout=1.0)

            # Enforce configured system user capacity across signaling
            total_active_peers = sum(len(r.get("members", [])) for r in active_rooms.values())
            is_existing_member = any(request.sid in r.get("members", []) for r in active_rooms.values())
            if not is_existing_member and total_active_peers >= MAX_SYSTEM_USERS:
                emit("room_full", {"room": room, "reason": "system_capacity_reached", "max_users": MAX_SYSTEM_USERS})
                return

            if room not in active_rooms:
                if role == "sender":
                    _burned_rooms.pop(room, None)
                    _expired_rooms.pop(room, None)
                expires_at = (now + requested_ttl) if (requested_ttl and role == "sender") else None
                active_rooms[room] = {
                    "members": [],
                    "creator_sid": request.sid if role == "sender" else None,
                    "meta": None,
                    "created_at": now,
                    "ttl_seconds": requested_ttl if role == "sender" else 0,
                    "expires_at": expires_at,
                    "in_transfer": False,
                }
            elif role == "sender" and requested_ttl:
                # Preserve original expires_at on sender reconnect so countdown stays synchronized
                if active_rooms[room].get("expires_at") is None:
                    active_rooms[room]["creator_sid"] = request.sid
                    active_rooms[room]["ttl_seconds"] = requested_ttl
                    active_rooms[room]["expires_at"] = now + requested_ttl
                elif active_rooms[room].get("creator_sid") in (None, request.sid):
                    active_rooms[room]["creator_sid"] = request.sid

            room_data = active_rooms[room]
            if request.sid not in room_data["members"]:
                if len(room_data["members"]) >= _MAX_ROOM_MEMBERS:
                    emit("room_full", {"room": room})
                    return
                room_data["members"].append(request.sid)

            member_count = len(room_data["members"])
            meta = room_data["meta"]
            ttl_seconds = room_data.get("ttl_seconds", 0)
            exp_ts = room_data.get("expires_at")
            expires_iso = _format_expires_iso(exp_ts)
            remaining_secs = max(0.0, exp_ts - now) if exp_ts is not None else None

        join_room(room)
        emit("room_joined", {
            "room": room,
            "role": role,
            "peer_count": member_count,
            "meta": meta,
            "ttl_seconds": ttl_seconds,
            "expires_at": expires_iso,
            "server_now": _format_expires_iso(now),
            "remaining_seconds": remaining_secs,
        }, to=room)

    @socketio.on("webrtc_offer")
    def handle_offer(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        offer = data.get("offer")
        if not room or not isinstance(offer, dict) or not isinstance(offer.get("sdp"), str):
            return
        if offer.get("type") not in _ALLOWED_SDP_TYPES:
            return
        ok, expired = _check_member_active(room, request.sid)
        _emit_room_expired(expired)
        if not ok:
            return
        emit("webrtc_offer", {
            "offer": {"type": offer["type"], "sdp": offer["sdp"]},
            "sender_sid": request.sid
        }, to=room, include_self=False)

    @socketio.on("webrtc_answer")
    def handle_answer(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        answer = data.get("answer")
        if not room or not isinstance(answer, dict) or not isinstance(answer.get("sdp"), str):
            return
        if answer.get("type") not in _ALLOWED_SDP_TYPES:
            return
        ok, expired = _check_member_active(room, request.sid)
        _emit_room_expired(expired)
        if not ok:
            return
        emit("webrtc_answer", {
            "answer": {"type": answer["type"], "sdp": answer["sdp"]},
            "sender_sid": request.sid
        }, to=room, include_self=False)

    @socketio.on("ice_candidate")
    def handle_ice_candidate(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        candidate = data.get("candidate")
        if not room or not isinstance(candidate, dict) or not isinstance(candidate.get("candidate"), str):
            return
        ok, expired = _check_member_active(room, request.sid)
        _emit_room_expired(expired)
        if not ok:
            return
        sanitized = {
            "candidate": candidate["candidate"][:2048],
            "sdpMid": candidate.get("sdpMid") if isinstance(candidate.get("sdpMid"), str) else None,
            "sdpMLineIndex": candidate.get("sdpMLineIndex") if isinstance(candidate.get("sdpMLineIndex"), int) else None,
        }
        emit("ice_candidate", {
            "candidate": sanitized,
            "sender_sid": request.sid
        }, to=room, include_self=False)

    @socketio.on("transfer_meta")
    def handle_transfer_meta(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        raw_meta = data.get("meta")
        if not room or not isinstance(raw_meta, dict):
            return
        clean_meta = {
            k: (v[:256] if isinstance(v, str) else v)
            for k, v in raw_meta.items()
            if k in _ALLOWED_META_KEYS and isinstance(v, (str, int, float, bool))
        }
        if not clean_meta:
            return
        now = time.time()
        with _rooms_lock:
            expired = _prune_expired_rooms_locked(now)
            room_data = active_rooms.get(room)
            if not room_data or request.sid not in room_data.get("members", []):
                ok = False
                expires_iso = None
                remaining_secs = None
            else:
                exp_ts = room_data.get("expires_at")
                expires_iso = _format_expires_iso(exp_ts)
                remaining_secs = max(0.0, exp_ts - now) if exp_ts is not None else None
                if expires_iso:
                    clean_meta["expiresAt"] = expires_iso
                if room_data.get("ttl_seconds"):
                    clean_meta["ttlSeconds"] = room_data["ttl_seconds"]
                clean_meta["serverNow"] = _format_expires_iso(now)
                if remaining_secs is not None:
                    clean_meta["remainingSeconds"] = remaining_secs
                room_data["meta"] = clean_meta
                ok = True
        _emit_room_expired(expired)
        if ok:
            emit("transfer_meta", {
                "meta": clean_meta,
                "server_now": _format_expires_iso(now),
                "expires_at": expires_iso,
                "remaining_seconds": remaining_secs,
            }, to=room, include_self=False)

    @socketio.on("transfer_started")
    def handle_transfer_started(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        if not room:
            return
        with _rooms_lock:
            room_data = active_rooms.get(room)
            if room_data and request.sid in room_data.get("members", []):
                room_data["in_transfer"] = True

    @socketio.on("transfer_completed")
    def handle_transfer_completed(data):
        """Burn-after-read completion: close P2P room and mark as burned without expiry conflict."""
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        if not room:
            return
        now = time.time()
        with _rooms_lock:
            room_data = active_rooms.get(room)
            if not room_data or request.sid not in room_data.get("members", []):
                return
            del active_rooms[room]
            _burned_rooms[room] = now
        emit("transfer_burned", {"room": room, "reason": "burn_after_read"}, to=room)
        try:
            close_room(room)
        except Exception:
            pass

    @socketio.on("request_ice_restart")
    def handle_request_ice_restart(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        if not room:
            return
        ok, expired = _check_member_active(room, request.sid)
        _emit_room_expired(expired)
        if ok:
            emit("request_ice_restart", {"room": room, "sender_sid": request.sid}, to=room, include_self=False)

    @socketio.on("request_resume")
    def handle_request_resume(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        last_chunk_index = data.get("last_chunk_index", -1)
        if not room or not isinstance(last_chunk_index, int) or last_chunk_index < -1:
            return
        ok, expired = _check_member_active(room, request.sid)
        _emit_room_expired(expired)
        if ok:
            emit("request_resume", {"last_chunk_index": last_chunk_index}, to=room, include_self=False)

    @socketio.on("transfer_status")
    def handle_transfer_status(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        status = data.get("status")
        if not room or not status:
            return
        if isinstance(status, str):
            clean_status = status[:128]
        elif isinstance(status, dict):
            clean_status = {
                k: (v[:128] if isinstance(v, str) else v)
                for k, v in status.items()
                if k in ("stage", "percent", "message") and isinstance(v, (str, int, float))
            }
            if not clean_status:
                return
        else:
            return
        ok, expired = _check_member_active(room, request.sid)
        _emit_room_expired(expired)
        if ok:
            emit("transfer_status", clean_status, to=room, include_self=False)

    @socketio.on("leave_room")
    def handle_leave_room(data):
        if not isinstance(data, dict):
            return
        room = _valid_room(data.get("room"))
        if not room:
            return
        with _rooms_lock:
            room_data = active_rooms.get(room)
            if not room_data or request.sid not in room_data.get("members", []):
                return
            room_data["members"].remove(request.sid)
            emit("peer_disconnected", {"sid": request.sid}, to=room, include_self=False)
            if not room_data["members"]:
                del active_rooms[room]
        leave_room(room)

    @socketio.on("disconnect")
    def handle_disconnect():
        with _rooms_lock:
            expired = _prune_expired_rooms_locked(time.time())
            for room, room_data in list(active_rooms.items()):
                if request.sid in room_data["members"]:
                    room_data["members"].remove(request.sid)
                    emit("peer_disconnected", {"sid": request.sid}, to=room)
                    if not room_data["members"]:
                        del active_rooms[room]
        _emit_room_expired(expired)
