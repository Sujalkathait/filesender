"""
Tests for hardened signaling (membership verification, room TTL expiry, join rate limiting)
and backend security / SPA routing fixes.
"""

import time
from datetime import timedelta
from api.index import create_app
from api.config import SECRET_KEY
from api.routes import signaling
from api.services.transfer_service import TransferService
from api.database import DatabaseManager
from api.storage import StorageManager
from api.errors import ForbiddenError
from api.utils import get_utc_now


def _clear_signaling_state():
    with signaling._rooms_lock:
        signaling.active_rooms.clear()
    with signaling._join_limiter._lock:
        signaling._join_limiter._hits.clear()


def test_root_serves_spa_when_dist_exists_and_api_returns_json():
    app, _ = create_app()
    client = app.test_client()

    r_root = client.get("/")
    assert r_root.status_code == 200
    assert "text/html" in r_root.content_type

    r_api = client.get("/api")
    assert r_api.status_code == 200
    data = r_api.get_json()
    assert data["service"] == "FileNexa"
    assert "signaling_supported" in data


def test_cleanup_requires_secret_and_rejects_spoofed_vercel_cron_header():
    app, _ = create_app()
    client = app.test_client()

    spoofed = client.post("/api/cleanup", headers={"x-vercel-cron": "1"})
    assert spoofed.status_code == 403

    authorized = client.post(
        "/api/cleanup",
        headers={"Authorization": f"Bearer {SECRET_KEY}"},
    )
    assert authorized.status_code == 200


def test_clear_user_storage_requires_explicit_valid_client_id():
    app, _ = create_app()
    client = app.test_client()

    missing = client.delete("/api/v1/user/storage")
    assert missing.status_code == 403

    short = client.delete("/api/v1/user/storage", headers={"X-Client-ID": "abc"})
    assert short.status_code == 403


def test_complete_chunked_upload_requires_owner_token(tmp_path):
    db = DatabaseManager(str(tmp_path / "t.db"))
    storage = StorageManager(str(tmp_path / "up"))
    svc = TransferService(db, storage)

    init = svc.init_chunked_upload(
        {
            "iv": "aa" * 12,
            "salt": "bb" * 16,
            "original_name": "doc.txt",
            "original_size": 4,
            "compressed": 1,
            "max_downloads": 1,
            "burn_on_read": 0,
            "expiry_hours": 1.0,
            "expiry_seconds": 3600,
            "sharing_mode": "standard",
            "access_hash": "00" * 32,
            "wrapped_key": "11" * 16,
            "wrap_iv": "22" * 12,
            "client_id": "usr_owner_test_1234",
        },
        "doc.txt.encrypted",
        "application/octet-stream",
    )

    try:
        svc.complete_chunked_upload(init["transfer_id"], init["file_id"], 1, owner_token="")
        assert False, "Expected ForbiddenError when owner_token is missing"
    except ForbiddenError:
        pass


def test_signaling_membership_ttl_and_rate_limit():
    _clear_signaling_state()
    app, socketio = create_app()
    assert socketio is not None

    room = "abcdef0123456789"
    sender = socketio.test_client(app)
    receiver = socketio.test_client(app)
    attacker = socketio.test_client(app)

    sender.emit("join_room", {"room": room, "role": "sender", "ttl_seconds": 60})
    s_msgs = sender.get_received()
    joined = [m for m in s_msgs if m["name"] == "room_joined"][-1]["args"][0]
    assert joined["peer_count"] == 1
    assert joined["ttl_seconds"] == 60
    assert joined["expires_at"] is not None

    receiver.emit("join_room", {"room": room, "role": "receiver"})
    r_msgs = receiver.get_received()
    assert [m for m in r_msgs if m["name"] == "room_joined"][-1]["args"][0]["peer_count"] == 2

    # Drain initial join notifications on sender/receiver
    sender.get_received()
    receiver.get_received()

    # Non-member attacker cannot relay offer/answer/meta/status into room
    attacker.emit("webrtc_offer", {"room": room, "offer": {"type": "offer", "sdp": "v=0 evil"}})
    attacker.emit("transfer_meta", {"room": room, "meta": {"fileName": "evil.exe"}})
    attacker.emit("transfer_status", {"room": room, "status": "spoofed"})
    assert sender.get_received() == []
    assert receiver.get_received() == []

    # Room full (3rd peer rejected)
    attacker.emit("join_room", {"room": room, "role": "receiver"})
    a_msgs = attacker.get_received()
    assert any(m["name"] == "room_full" for m in a_msgs)

    # Expire room and verify cleanup on relay
    with signaling._rooms_lock:
        signaling.active_rooms[room]["expires_at"] = time.time() - 5

    sender.emit("transfer_status", {"room": room, "status": "ping"})
    assert room not in signaling.active_rooms

    sender.disconnect()
    receiver.disconnect()
    attacker.disconnect()
    _clear_signaling_state()


def test_expired_room_closes_socketio_membership_before_recreation():
    _clear_signaling_state()
    app, socketio = create_app()
    assert socketio is not None

    room = "1122334455667788"
    old_sender = socketio.test_client(app)
    new_sender = socketio.test_client(app)
    new_receiver = socketio.test_client(app)

    old_sender.emit("join_room", {"room": room, "role": "sender", "ttl_seconds": 30})
    old_sender.get_received()

    with signaling._rooms_lock:
        signaling.active_rooms[room]["expires_at"] = time.time() - 5

    # Rejected receiver join must notify existing participants and close old Socket.IO room
    new_receiver.emit("join_room", {"room": room, "role": "receiver"})
    assert any(m["name"] == "room_expired" for m in new_receiver.get_received())
    assert any(m["name"] == "room_expired" for m in old_sender.get_received())

    # Recreating the room must not leak broadcasts to old_sender
    new_sender.emit("join_room", {"room": room, "role": "sender", "ttl_seconds": 60})
    new_receiver.emit("join_room", {"room": room, "role": "receiver"})
    new_sender.get_received()
    new_receiver.get_received()
    old_sender.get_received()

    new_sender.emit("transfer_meta", {"room": room, "meta": {"fileName": "fresh.bin", "iv": "aa" * 12, "salt": "bb" * 16}})
    assert any(m["name"] == "transfer_meta" for m in new_receiver.get_received())
    assert old_sender.get_received() == []

    old_sender.disconnect()
    new_sender.disconnect()
    new_receiver.disconnect()
    _clear_signaling_state()


def test_network_info_omits_hardcoded_turn_credentials_by_default():
    app, _ = create_app()
    client = app.test_client()
    res = client.get("/api/v1/system/network-info")
    assert res.status_code == 200
    data = res.get_json()
    assert data["signaling_enabled"] is True
    assert "turn_servers" not in data or all(
        "openrelayproject" not in str(t) for t in data["turn_servers"]
    )


def test_signaling_mandatory_ttl_and_burn_sync():
    _clear_signaling_state()
    app, socketio = create_app()
    assert socketio is not None
    http_client = app.test_client()

    room = "ffeeddccbbaa9988"
    sender = socketio.test_client(app)
    receiver = socketio.test_client(app)

    # Missing, zero, and unsupported TTL values must be rejected with room_error
    for bad_payload in (
        {"room": room, "role": "sender"},
        {"room": room, "role": "sender", "ttl_seconds": 0},
        {"room": room, "role": "sender", "ttl_seconds": 90},
    ):
        sender.emit("join_room", bad_payload)
        msgs = sender.get_received()
        assert any(m["name"] == "room_error" for m in msgs)
        assert room not in signaling.active_rooms

    # Valid preset TTL succeeds and returns synchronized timestamps
    sender.emit("join_room", {"room": room, "role": "sender", "ttl_seconds": 45})
    joined = [m for m in sender.get_received() if m["name"] == "room_joined"][-1]["args"][0]
    assert joined["ttl_seconds"] == 45
    assert isinstance(joined["server_now"], str)
    assert isinstance(joined["expires_at"], str)
    assert 0 < joined["remaining_seconds"] <= 45

    status_res = http_client.get(f"/api/v1/p2p/rooms/{room}")
    assert status_res.status_code == 200
    status_json = status_res.get_json()
    assert status_json["active"] is True
    assert status_json["ttl_seconds"] == 45
    assert isinstance(status_json["server_now"], str)

    receiver.emit("join_room", {"room": room, "role": "receiver"})
    sender.get_received()
    receiver.get_received()

    # Active transfer protects against mid-stream expiry, then transfer_completed burns cleanly
    sender.emit("transfer_started", {"room": room})
    assert signaling.active_rooms[room]["in_transfer"] is True

    receiver.emit("transfer_completed", {"room": room, "burned": True})
    s_done = sender.get_received()
    r_done = receiver.get_received()
    assert any(m["name"] == "transfer_burned" for m in s_done)
    assert any(m["name"] == "transfer_burned" for m in r_done)
    assert room not in signaling.active_rooms

    burned_status = http_client.get(f"/api/v1/p2p/rooms/{room}").get_json()
    assert burned_status["burned"] is True
    assert burned_status["active"] is False

    # Joining a burned room reports transfer_burned rather than room_expired
    late = socketio.test_client(app)
    late.emit("join_room", {"room": room, "role": "receiver"})
    assert any(m["name"] == "transfer_burned" for m in late.get_received())

    sender.disconnect()
    receiver.disconnect()
    late.disconnect()
    _clear_signaling_state()


def test_http_polling_p2p_signaling_roundtrip_and_burn():
    """Verify stateless HTTP polling signaling works end-to-end (used on Vercel serverless)."""
    _clear_signaling_state()
    app, _ = create_app()
    client = app.test_client()
    room = "0011223344556677"

    # Missing or invalid expiry TTL must return 400
    assert client.post(f"/api/v1/p2p/rooms/{room}/join", json={"role": "sender"}).status_code == 400
    assert client.post(f"/api/v1/p2p/rooms/{room}/join", json={"role": "sender", "ttl_seconds": 99}).status_code == 400

    # Sender joins with valid preset TTL (45s)
    s_join = client.post(f"/api/v1/p2p/rooms/{room}/join", json={"role": "sender", "ttl_seconds": 45})
    assert s_join.status_code == 200
    s_data = s_join.get_json()
    assert s_data["ttl_seconds"] == 45
    sender_peer = s_data["peer_id"]
    sender_seq = s_data["last_seq"]

    # Sender publishes transfer metadata
    m_res = client.post(
        f"/api/v1/p2p/rooms/{room}/signal",
        json={
            "peer_id": sender_peer,
            "event": "transfer_meta",
            "data": {"meta": {"fileName": "serverless.bin", "fileSize": 1024, "iv": "aa" * 12, "salt": "bb" * 16}},
        },
    )
    assert m_res.status_code == 200

    # Discovery endpoint shows active HTTP P2P room with server sync
    probe = client.get(f"/api/v1/p2p/rooms/{room}").get_json()
    assert probe["active"] is True
    assert probe["ttl_seconds"] == 45

    # Receiver joins room and receives synced meta + server clock
    r_join = client.post(f"/api/v1/p2p/rooms/{room}/join", json={"role": "receiver"})
    assert r_join.status_code == 200
    r_data = r_join.get_json()
    assert r_data["peer_count"] == 2
    assert r_data["meta"]["fileName"] == "serverless.bin"
    receiver_peer = r_data["peer_id"]
    receiver_seq = r_data["last_seq"]

    # Sender polls room_joined event from receiver
    s_poll = client.get(f"/api/v1/p2p/rooms/{room}/poll?peer_id={sender_peer}&after={sender_seq}").get_json()
    assert any(ev["event"] == "room_joined" for ev in s_poll["events"])
    sender_seq = s_poll["last_seq"]

    # WebRTC offer/answer relay via HTTP polling
    client.post(
        f"/api/v1/p2p/rooms/{room}/signal",
        json={"peer_id": sender_peer, "event": "webrtc_offer", "data": {"offer": {"type": "offer", "sdp": "v=0 ok"}}},
    )
    r_poll = client.get(f"/api/v1/p2p/rooms/{room}/poll?peer_id={receiver_peer}&after={receiver_seq}").get_json()
    assert any(ev["event"] == "webrtc_offer" for ev in r_poll["events"])

    # Transfer completion burns room and leave_room after burn stays idempotent 200
    done_res = client.post(
        f"/api/v1/p2p/rooms/{room}/signal",
        json={"peer_id": receiver_peer, "event": "transfer_completed", "data": {"burned": True}},
    )
    assert done_res.status_code == 200 and done_res.get_json()["burned"] is True

    leave_after_burn = client.post(
        f"/api/v1/p2p/rooms/{room}/signal",
        json={"peer_id": sender_peer, "event": "leave_room", "data": {}},
    )
    assert leave_after_burn.status_code == 200

    burned_probe = client.get(f"/api/v1/p2p/rooms/{room}").get_json()
    assert burned_probe["burned"] is True
    assert client.post(f"/api/v1/p2p/rooms/{room}/join", json={"role": "receiver"}).status_code == 410

    _clear_signaling_state()
