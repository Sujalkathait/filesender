"""
HTTP Polling WebRTC Signaling Service backed by SQLite.
Enables Direct P2P WebRTC handshakes on serverless runtimes (e.g., Vercel) where
stateful WebSocket connections are unavailable.
"""

from datetime import datetime, timezone
import json
import re
import secrets
import time

from api.config import ALLOWED_EXPIRY_SECONDS
from api.database import DatabaseManager
from api.errors import ApiError

_ROOM_ID_RE = re.compile(r"^[0-9a-fA-F]{8,32}$")
_ALLOWED_EXPIRY_SET = frozenset(ALLOWED_EXPIRY_SECONDS)
_ALLOWED_SDP_TYPES = frozenset({"offer", "answer", "pranswer", "rollback"})
_TOMBSTONE_TTL_SECONDS = 900.0
_IN_TRANSFER_GRACE_SECONDS = 300.0
_ALLOWED_META_KEYS = frozenset({
    "fileName", "fileSize", "bundleSize", "fileCount", "mimeType", "transferId",
    "expiresAt", "ttlSeconds", "serverNow", "remainingSeconds", "burnOnRead",
    "iv", "salt", "wrappedKey", "wrapIV",
    "isBundle", "chunkSize", "totalChunks", "originalName", "originalSize",
})
_ALLOWED_EVENTS = frozenset({
    "webrtc_offer",
    "webrtc_answer",
    "ice_candidate",
    "transfer_meta",
    "transfer_started",
    "transfer_completed",
    "request_ice_restart",
    "request_resume",
    "transfer_status",
    "leave_room",
})


def _fmt_iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _valid_room(room: str) -> str:
    val = str(room or "").strip()[:128]
    if not val or not _ROOM_ID_RE.match(val):
        return ""
    return val.lower()


def _parse_ttl(raw_ttl) -> int | None:
    if raw_ttl is None or raw_ttl == "":
        return None
    try:
        val = int(raw_ttl)
    except (TypeError, ValueError):
        return None
    return val if val in _ALLOWED_EXPIRY_SET else None


def _sanitize_meta(raw_meta: dict) -> dict:
    clean = {
        k: (v[:256] if isinstance(v, str) else v)
        for k, v in raw_meta.items()
        if k in _ALLOWED_META_KEYS and (isinstance(v, (str, int, float, bool)) or v is None)
    }
    return clean


class HttpSignalingService:
    """Stateless HTTP polling signaling service persisted in SQLite."""

    def __init__(self, db_manager: DatabaseManager):
        self.db = db_manager

    def cleanup_expired(self, conn=None):
        """Expire elapsed rooms, emit room_expired signals, and purge stale tombstones."""
        owns_conn = conn is None
        if owns_conn:
            conn = self.db.get_connection()
        now = time.time()
        try:
            expired_rows = conn.execute(
                """
                SELECT room FROM p2p_rooms
                WHERE burned = 0 AND expired = 0 AND (
                    (in_transfer = 0 AND expires_at <= ?)
                    OR (in_transfer = 1 AND expires_at + ? <= ?)
                )
                """,
                (now, _IN_TRANSFER_GRACE_SECONDS, now),
            ).fetchall()

            for row in expired_rows:
                room_id = row["room"]
                conn.execute("UPDATE p2p_rooms SET expired = 1 WHERE room = ?", (room_id,))
                conn.execute(
                    "INSERT INTO p2p_signals (room, sender_peer, event_name, payload_json, created_at) VALUES (?, 'server', 'room_expired', ?, ?)",
                    (room_id, json.dumps({"room": room_id, "reason": "time_limit_expired"}), now),
                )

            stale_cutoff = now - _TOMBSTONE_TTL_SECONDS
            conn.execute("DELETE FROM p2p_rooms WHERE (burned = 1 OR expired = 1) AND expires_at < ?", (stale_cutoff,))
            conn.execute("DELETE FROM p2p_signals WHERE created_at < ?", (stale_cutoff,))
            if owns_conn:
                conn.commit()
        finally:
            if owns_conn:
                conn.close()

    def get_room_status(self, room_id: str) -> dict | None:
        room = _valid_room(room_id)
        now = time.time()
        if not room:
            return None
        conn = self.db.get_connection()
        try:
            self.cleanup_expired(conn)
            conn.commit()
            row = conn.execute("SELECT * FROM p2p_rooms WHERE room = ?", (room,)).fetchone()
            if not row:
                return None
            is_burned = bool(row["burned"])
            is_expired = bool(row["expired"])
            peer_count = (1 if row["sender_peer_id"] else 0) + (1 if row["receiver_peer_id"] else 0)
            exp_ts = float(row["expires_at"])
            rem = 0.0 if (is_burned or is_expired) else max(0.0, exp_ts - now)
            return {
                "room": room,
                "active": not is_burned and not is_expired and bool(row["sender_peer_id"]),
                "expired": is_expired,
                "burned": is_burned,
                "peer_count": peer_count if not (is_burned or is_expired) else 0,
                "ttl_seconds": int(row["ttl_seconds"] or 0),
                "expires_at": _fmt_iso(exp_ts) if not (is_burned or is_expired) else None,
                "server_now": _fmt_iso(now),
                "remaining_seconds": rem,
            }
        finally:
            conn.close()

    def join_room(self, room_id: str, role: str, ttl_seconds=None, peer_id: str | None = None) -> dict:
        room = _valid_room(room_id)
        role = role if role in ("sender", "receiver") else "receiver"
        if not room:
            raise ApiError("Invalid P2P room ID format.", 400)

        now = time.time()
        conn = self.db.get_connection()
        try:
            self.cleanup_expired(conn)
            row = conn.execute("SELECT * FROM p2p_rooms WHERE room = ?", (room,)).fetchone()

            if role == "sender":
                ttl = _parse_ttl(ttl_seconds)
                if ttl is None:
                    raise ApiError(
                        "Expiry countdown is required. Choose 15s, 30s, 45s, 54s, 1 min, 2 min, or 3 min.",
                        400,
                    )
                assigned_peer = peer_id or f"s_{secrets.token_hex(8)}"
                if not row or row["burned"] or row["expired"]:
                    exp_ts = now + ttl
                    conn.execute("DELETE FROM p2p_signals WHERE room = ?", (room,))
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO p2p_rooms
                        (room, sender_peer_id, receiver_peer_id, meta_json, ttl_seconds, expires_at, created_at, in_transfer, burned, expired)
                        VALUES (?, ?, NULL, NULL, ?, ?, ?, 0, 0, 0)
                        """,
                        (room, assigned_peer, ttl, exp_ts, now),
                    )
                else:
                    assigned_peer = row["sender_peer_id"] or assigned_peer
                    exp_ts = float(row["expires_at"])
                    ttl = int(row["ttl_seconds"])
                    conn.execute(
                        "UPDATE p2p_rooms SET sender_peer_id = ? WHERE room = ?",
                        (assigned_peer, room),
                    )

                row = conn.execute("SELECT * FROM p2p_rooms WHERE room = ?", (room,)).fetchone()
            else:
                if not row:
                    raise ApiError("Direct P2P sender room is offline or not created on this node.", 404)
                if row["burned"]:
                    raise ApiError("This file was protected with Burn After Read and has self-destructed.", 410)
                if row["expired"]:
                    raise ApiError("This transfer link time limit has expired.", 410)

                assigned_peer = peer_id or f"r_{secrets.token_hex(8)}"
                if row["receiver_peer_id"] and row["receiver_peer_id"] != assigned_peer:
                    # Allow seamless reconnect replacement when no verified burn happened
                    pass
                conn.execute(
                    "UPDATE p2p_rooms SET receiver_peer_id = ? WHERE room = ?",
                    (assigned_peer, room),
                )
                row = conn.execute("SELECT * FROM p2p_rooms WHERE room = ?", (room,)).fetchone()

            peer_count = (1 if row["sender_peer_id"] else 0) + (1 if row["receiver_peer_id"] else 0)
            exp_ts = float(row["expires_at"])
            ttl = int(row["ttl_seconds"])
            meta = json.loads(row["meta_json"]) if row["meta_json"] else None
            now_iso = _fmt_iso(now)
            expires_iso = _fmt_iso(exp_ts)
            rem_secs = max(0.0, exp_ts - now)

            if role == "receiver" and peer_count >= 2:
                joined_payload = {
                    "room": room,
                    "role": "receiver",
                    "peer_count": peer_count,
                    "ttl_seconds": ttl,
                    "expires_at": expires_iso,
                    "server_now": now_iso,
                    "remaining_seconds": rem_secs,
                }
                conn.execute(
                    "INSERT INTO p2p_signals (room, sender_peer, event_name, payload_json, created_at) VALUES (?, ?, 'room_joined', ?, ?)",
                    (room, assigned_peer, json.dumps(joined_payload), now),
                )

            last_seq_row = conn.execute(
                "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM p2p_signals WHERE room = ?",
                (room,),
            ).fetchone()
            last_seq = int(last_seq_row["max_seq"] or 0)
            conn.commit()

            return {
                "room": room,
                "role": role,
                "peer_id": assigned_peer,
                "peer_count": peer_count,
                "meta": meta,
                "ttl_seconds": ttl,
                "expires_at": expires_iso,
                "server_now": now_iso,
                "remaining_seconds": rem_secs,
                "last_seq": last_seq,
            }
        finally:
            conn.close()

    def post_signal(self, room_id: str, peer_id: str, event_name: str, data: dict | None = None) -> dict:
        room = _valid_room(room_id)
        if not room or not peer_id or event_name not in _ALLOWED_EVENTS:
            raise ApiError("Invalid P2P signal payload.", 400)
        data = data if isinstance(data, dict) else {}

        now = time.time()
        conn = self.db.get_connection()
        try:
            self.cleanup_expired(conn)
            row = conn.execute("SELECT * FROM p2p_rooms WHERE room = ?", (room,)).fetchone()
            if event_name == "leave_room" and (not row or row["burned"] or row["expired"]):
                conn.commit()
                return {"ok": True}
            if not row:
                raise ApiError("P2P room not found.", 404)
            if row["burned"]:
                raise ApiError("Transfer already burned.", 410)
            if row["expired"]:
                raise ApiError("Transfer expired.", 410)
            if peer_id not in (row["sender_peer_id"], row["receiver_peer_id"]):
                raise ApiError("Unauthorized P2P room peer.", 403)

            payload = None
            if event_name in ("webrtc_offer", "webrtc_answer"):
                key = "offer" if event_name == "webrtc_offer" else "answer"
                sdp_obj = data.get(key)
                if not isinstance(sdp_obj, dict) or not isinstance(sdp_obj.get("sdp"), str) or sdp_obj.get("type") not in _ALLOWED_SDP_TYPES:
                    raise ApiError(f"Invalid {key} payload.", 400)
                payload = {key: {"type": sdp_obj["type"], "sdp": sdp_obj["sdp"]}}
            elif event_name == "ice_candidate":
                cand = data.get("candidate")
                if not isinstance(cand, dict) or not isinstance(cand.get("candidate"), str):
                    raise ApiError("Invalid ICE candidate.", 400)
                payload = {
                    "candidate": {
                        "candidate": cand["candidate"][:2048],
                        "sdpMid": cand.get("sdpMid") if isinstance(cand.get("sdpMid"), str) else None,
                        "sdpMLineIndex": cand.get("sdpMLineIndex") if isinstance(cand.get("sdpMLineIndex"), int) else None,
                    }
                }
            elif event_name == "transfer_meta":
                raw_meta = data.get("meta")
                if not isinstance(raw_meta, dict):
                    raise ApiError("Invalid transfer metadata.", 400)
                clean_meta = _sanitize_meta(raw_meta)
                if not clean_meta:
                    raise ApiError("Empty transfer metadata.", 400)
                exp_ts = float(row["expires_at"])
                clean_meta["serverNow"] = _fmt_iso(now)
                clean_meta["expiresAt"] = _fmt_iso(exp_ts)
                clean_meta["remainingSeconds"] = max(0.0, exp_ts - now)
                clean_meta["ttlSeconds"] = int(row["ttl_seconds"])
                conn.execute("UPDATE p2p_rooms SET meta_json = ? WHERE room = ?", (json.dumps(clean_meta), room))
                payload = {
                    "meta": clean_meta,
                    "expires_at": clean_meta["expiresAt"],
                    "server_now": clean_meta["serverNow"],
                    "remaining_seconds": clean_meta["remainingSeconds"],
                }
            elif event_name == "transfer_started":
                conn.execute("UPDATE p2p_rooms SET in_transfer = 1 WHERE room = ?", (room,))
                conn.commit()
                return {"ok": True}
            elif event_name == "transfer_completed":
                conn.execute("UPDATE p2p_rooms SET burned = 1, in_transfer = 0 WHERE room = ?", (room,))
                payload = {"room": room, "reason": "burn_after_read"}
                conn.execute(
                    "INSERT INTO p2p_signals (room, sender_peer, event_name, payload_json, created_at) VALUES (?, 'server', 'transfer_burned', ?, ?)",
                    (room, json.dumps(payload), now),
                )
                conn.commit()
                return {"ok": True, "burned": True}
            elif event_name == "leave_room":
                if peer_id == row["sender_peer_id"]:
                    conn.execute("DELETE FROM p2p_rooms WHERE room = ?", (room,))
                    conn.execute("DELETE FROM p2p_signals WHERE room = ?", (room,))
                else:
                    conn.execute("UPDATE p2p_rooms SET receiver_peer_id = NULL WHERE room = ?", (room,))
                    conn.execute(
                        "INSERT INTO p2p_signals (room, sender_peer, event_name, payload_json, created_at) VALUES (?, ?, 'peer_disconnected', ?, ?)",
                        (room, peer_id, json.dumps({"peer_id": peer_id}), now),
                    )
                conn.commit()
                return {"ok": True}
            else:
                payload = data

            conn.execute(
                "INSERT INTO p2p_signals (room, sender_peer, event_name, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
                (room, peer_id, event_name, json.dumps(payload), now),
            )
            conn.commit()
            return {"ok": True}
        finally:
            conn.close()

    def poll_signals(self, room_id: str, peer_id: str, after_seq: int = 0) -> dict:
        room = _valid_room(room_id)
        if not room or not peer_id:
            raise ApiError("Invalid P2P poll parameters.", 400)
        now = time.time()
        conn = self.db.get_connection()
        try:
            self.cleanup_expired(conn)
            conn.commit()
            row = conn.execute("SELECT * FROM p2p_rooms WHERE room = ?", (room,)).fetchone()
            if not row:
                return {
                    "room": room,
                    "active": False,
                    "expired": False,
                    "burned": False,
                    "events": [],
                    "last_seq": after_seq,
                    "server_now": _fmt_iso(now),
                    "expires_at": None,
                    "remaining_seconds": None,
                }

            sig_rows = conn.execute(
                "SELECT seq, event_name, payload_json FROM p2p_signals WHERE room = ? AND seq > ? AND sender_peer != ? ORDER BY seq ASC LIMIT 100",
                (room, int(after_seq), peer_id),
            ).fetchall()
            events = []
            max_seq = int(after_seq)
            for s in sig_rows:
                max_seq = max(max_seq, int(s["seq"]))
                events.append({
                    "seq": int(s["seq"]),
                    "event": s["event_name"],
                    "data": json.loads(s["payload_json"]),
                })

            exp_ts = float(row["expires_at"])
            is_burned = bool(row["burned"])
            is_expired = bool(row["expired"])
            peer_count = (1 if row["sender_peer_id"] else 0) + (1 if row["receiver_peer_id"] else 0)
            return {
                "room": room,
                "active": not is_burned and not is_expired,
                "expired": is_expired,
                "burned": is_burned,
                "peer_count": peer_count,
                "events": events,
                "last_seq": max_seq,
                "expires_at": _fmt_iso(exp_ts) if not (is_burned or is_expired) else None,
                "server_now": _fmt_iso(now),
                "remaining_seconds": 0.0 if (is_burned or is_expired) else max(0.0, exp_ts - now),
            }
        finally:
            conn.close()
