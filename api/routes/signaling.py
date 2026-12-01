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
from flask_socketio import SocketIO, join_room, leave_room, emit
from api.config import (
    DEFAULT_P2P_ROOM_TTL_SECONDS,
    MAX_P2P_ROOM_TTL_SECONDS,
    MAX_SYSTEM_USERS,
    TRUST_PROXY,
)
from api.rate_limit import RateLimiter

_rooms_lock = threading.Lock()
active_rooms = {}
_join_limiter = RateLimiter()
_ROOM_ID_RE = re.compile(r"^[0-9a-fA-F]{8,32}$")
_MAX_ROOM_MEMBERS = 2
_ALLOWED_SDP_TYPES = frozenset({"offer", "answer", "pranswer", "rollback"})
_ALLOWED_META_KEYS = frozenset({"fileName", "fileSize", "fileCount", "mimeType", "transferId", "expiresAt", "ttlSeconds"})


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


def _parse_ttl_seconds(raw_ttl) -> int:
    if raw_ttl is None or raw_ttl == "":
        return max(0, min(DEFAULT_P2P_ROOM_TTL_SECONDS, MAX_P2P_ROOM_TTL_SECONDS))
    try:
        val = int(raw_ttl)
    except (TypeError, ValueError):
        return 0
    if val <= 0:
        return 0
    return max(15, min(val, MAX_P2P_ROOM_TTL_SECONDS))


def _prune_expired_rooms_locked(now: float) -> list[str]:
    expired = [
        room_id
        for room_id, room_data in active_rooms.items()
        if room_data.get("expires_at") is not None and now >= room_data["expires_at"]
    ]
    for room_id in expired:
        del active_rooms[room_id]
    return expired


def _emit_room_expired(rooms: list[str]):
    for room_id in rooms:
        emit("room_expired", {"room": room_id, "reason": "time_limit_expired"}, to=room_id)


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
        requested_ttl = _parse_ttl_seconds(data.get("ttl_seconds") or data.get("ttlSeconds"))

        with _rooms_lock:
            expired = _prune_expired_rooms_locked(now)
            if room in expired:
                # Notify below after releasing lock
                expired_target = room
            else:
                expired_target = None

            # Enforce configured system user capacity across signaling
            total_active_peers = sum(len(r.get("members", [])) for r in active_rooms.values())
            is_existing_member = any(request.sid in r.get("members", []) for r in active_rooms.values())
            if not is_existing_member and total_active_peers >= MAX_SYSTEM_USERS:
                emit("room_full", {"room": room, "reason": "system_capacity_reached", "max_users": MAX_SYSTEM_USERS})
                return

            if room not in active_rooms:
                if expired_target == room and role == "receiver":
                    emit("room_expired", {"room": room, "reason": "time_limit_expired"})
                    return
                expires_at = (now + requested_ttl) if (requested_ttl > 0 and role == "sender") else None
                active_rooms[room] = {
                    "members": [],
                    "creator_sid": request.sid if role == "sender" else None,
                    "meta": None,
                    "created_at": now,
                    "ttl_seconds": requested_ttl if role == "sender" else 0,
                    "expires_at": expires_at,
                }
            elif role == "sender" and active_rooms[room].get("creator_sid") in (None, request.sid) and requested_ttl > 0:
                active_rooms[room]["creator_sid"] = request.sid
                active_rooms[room]["ttl_seconds"] = requested_ttl
                active_rooms[room]["expires_at"] = now + requested_ttl

            room_data = active_rooms[room]
            if request.sid not in room_data["members"]:
                if len(room_data["members"]) >= _MAX_ROOM_MEMBERS:
                    emit("room_full", {"room": room})
                    return
                room_data["members"].append(request.sid)

            member_count = len(room_data["members"])
            meta = room_data["meta"]
            ttl_seconds = room_data.get("ttl_seconds", 0)
            expires_iso = _format_expires_iso(room_data.get("expires_at"))

        _emit_room_expired([r for r in expired if r != room])

        join_room(room)
        emit("room_joined", {
            "room": room,
            "role": role,
            "peer_count": member_count,
            "meta": meta,
            "ttl_seconds": ttl_seconds,
            "expires_at": expires_iso,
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
            else:
                room_data["meta"] = clean_meta
                ok = True
        _emit_room_expired(expired)
        if ok:
            emit("transfer_meta", {"meta": clean_meta}, to=room, include_self=False)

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
