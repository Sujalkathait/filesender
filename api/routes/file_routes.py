"""
FileShare File Routes
REST API endpoints for file upload, download, info, deletion, and stats.
Uses Flask Blueprint for modular registration.

All routes delegate to the service layer and raise ApiError subclasses;
the global error handler in api/index.py converts them to JSON responses.
"""

import hmac
import re
import threading
import time
import urllib.parse

# pyrefly: ignore [missing-import]
from flask import Blueprint, request, jsonify, Response, send_from_directory

from api.config import (
    CRON_SECRET, DEFAULT_PORT, METRICS_TOKEN, SECRET_KEY,
    STUN_SERVERS, TRUST_PROXY, TURN_SERVERS, is_vercel
)
from api.error_handlers import find_frontend_dist
from api.utils import get_utc_now_iso, get_local_ips
from api.errors import ApiError, PayloadTooLargeError, ConflictError, ForbiddenError
from api.validation import validate_upload_form, validate_file_id, validate_access_proof
from api.rate_limit import RateLimiter
from api.services.transfer_service import TransferService
from api.services.http_signaling_service import HttpSignalingService
from api.services.cleanup_service import CleanupService
from api.routes.signaling import get_room_status

file_bp = Blueprint("files", __name__)
_VALID_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,128}$")

# These will be injected by create_app()
_transfer_service: TransferService = None
_rate_limiter: RateLimiter = None
_http_signaling: HttpSignalingService = None
_cleanup_lock = threading.Lock()
_last_serverless_cleanup = 0.0


def init_file_routes(transfer_service: TransferService, rate_limiter: RateLimiter):
    """Inject service dependencies into the blueprint (DIP)."""
    global _transfer_service, _rate_limiter, _http_signaling
    _transfer_service = transfer_service
    _rate_limiter = rate_limiter
    _http_signaling = HttpSignalingService(transfer_service.db)


def _maybe_run_serverless_cleanup():
    """Synchronously sweep expired files/rooms every 10s on serverless runtimes without daemon threads."""
    global _last_serverless_cleanup
    if not is_vercel or not _transfer_service:
        return
    now = time.time()
    if now - _last_serverless_cleanup < 10.0:
        return
    with _cleanup_lock:
        if time.time() - _last_serverless_cleanup < 10.0:
            return
        _last_serverless_cleanup = time.time()
    try:
        CleanupService(_transfer_service.db, _transfer_service.storage).run()
    except Exception:
        pass


def _client_ip() -> str:
    """Resolve the real client IP. Trust X-Forwarded-For only behind a known proxy."""
    if TRUST_PROXY:
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _client_id() -> str:
    """Resolve anonymous client ID from X-Client-ID header or fallback to client IP."""
    raw = (request.headers.get("X-Client-ID") or request.headers.get("X-User-ID") or "").strip()
    if raw:
        return raw[:128]
    return f"ip_{_client_ip()}"


def _request_access_proof() -> str:
    raw = request.headers.get("X-Access-Proof") or request.args.get("proof") or ""
    return validate_access_proof(raw)


@file_bp.route("/", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
@file_bp.route("/api", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
@file_bp.route("/api/", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
@file_bp.route("/api/index.py", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
@file_bp.route("/index.py", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
def root():
    if request.method == "OPTIONS":
        return ("", 204)
    if request.method == "POST":
        # Keep handling rewritten upload calls dispatched to root for backwards compatibility temporarily
        if "file" in request.files:
            return upload_file()
        return jsonify({"detail": "Root endpoint does not accept POST without file payload"}), 400

    if request.path == "/":
        dist_dir = find_frontend_dist()
        if dist_dir:
            return send_from_directory(dist_dir, "index.html")

    return jsonify({
        "service": "FileNexa",
        "version": "3.0.0",
        "signaling_supported": True,
        "signaling_transport": "http" if is_vercel else "socketio",
        "features": [
            "webrtc-datachannel",
            "flask-websocket-signaling",
            "stun-turn-nat-traversal",
            "multi-file-transfers",
            "direct-disk-streaming",
            "optional-room-ttl",
            "e2e-encryption"
        ],
        "status": "operational"
    })


@file_bp.route("/api/v1/system/health", methods=["GET", "OPTIONS"], strict_slashes=False)
def health():
    if request.method == "OPTIONS":
        return ("", 204)
    return jsonify({
        "status": "healthy",
        "timestamp": get_utc_now_iso(),
        "persistent_storage": not is_vercel,
        "storage": "ephemeral" if is_vercel else "local-disk",
    })


@file_bp.route("/api/v1/system/network-info", methods=["GET", "OPTIONS"], strict_slashes=False)
def network_info():
    """Get network info for LAN/WAN detection and signaling configuration."""
    if request.method == "OPTIONS":
        return ("", 204)
    payload = {
        "local_ips": get_local_ips() if not is_vercel else [],
        "port": DEFAULT_PORT,
        "is_lan_accessible": not is_vercel,
        "signaling_enabled": True,
        "signaling_transport": "http" if is_vercel else "socketio",
        "stun_servers": STUN_SERVERS,
        "timestamp": get_utc_now_iso()
    }
    if not is_vercel and TURN_SERVERS:
        payload["turn_servers"] = TURN_SERVERS
    return jsonify(payload)


@file_bp.route("/api/v1/files", methods=["POST", "OPTIONS"], strict_slashes=False)
def upload_file():
    """Upload encrypted file blob in a single request."""
    if request.method == "OPTIONS":
        return ("", 204)

    _maybe_run_serverless_cleanup()
    _rate_limiter.check("upload", _client_ip())

    if 'file' not in request.files:
        raise ApiError("No file part in request", 400)

    file_obj = request.files['file']
    if not file_obj or not file_obj.filename:
        raise ApiError("No file selected or empty file uploaded", 400)

    form = validate_upload_form(dict(request.form))
    if not form.get("client_id"):
        form["client_id"] = _client_id()

    try:
        result = _transfer_service.upload_file(file_obj, form)
    except ValueError as e:
        raise PayloadTooLargeError(str(e)) if ("1 GB" in str(e) or "2 GB" in str(e)) else ApiError(str(e))

    return jsonify(result)


@file_bp.route("/api/v1/transfers", methods=["POST", "OPTIONS"], strict_slashes=False)
def upload_init():
    """Initialize a chunked upload session for large files."""
    if request.method == "OPTIONS":
        return ("", 204)

    _maybe_run_serverless_cleanup()
    _rate_limiter.check("upload", _client_ip())

    data = request.get_json(silent=True) or dict(request.form)
    form = validate_upload_form(data)
    if not form.get("client_id"):
        form["client_id"] = _client_id()
    filename = (data.get("filename") or data.get("original_name") or "file.encrypted")[:255]
    content_type = (data.get("content_type") or "application/octet-stream")[:128]

    result = _transfer_service.init_chunked_upload(form, filename, content_type)
    return jsonify(result)


@file_bp.route("/api/v1/transfers/<transfer_id>/chunks/<chunk_index>", methods=["PUT", "OPTIONS"], strict_slashes=False)
def upload_chunk(transfer_id, chunk_index):
    """Upload an individual chunk (< 4 MB) for memory-safe and proxy-safe streaming."""
    if request.method == "OPTIONS":
        return ("", 204)

    _maybe_run_serverless_cleanup()
    _rate_limiter.check("upload", _client_ip())

    if 'chunk' not in request.files:
        raise ApiError("No chunk file in request", 400)

    chunk_file = request.files['chunk']
    transfer_id = validate_file_id(transfer_id)
    file_id = validate_file_id(request.form.get("file_id", ""))
    
    try:
        chunk_idx = int(chunk_index)
        total_chunks = int(request.form.get("total_chunks", 1))
    except (ValueError, TypeError):
        raise ApiError("Invalid chunk index or total chunks", 400)

    checksum = (request.form.get("checksum") or "").strip()[:64]
    result = _transfer_service.save_chunk(transfer_id, file_id, chunk_idx, total_chunks, chunk_file, checksum)
    return jsonify(result)


@file_bp.route("/api/v1/transfers/<transfer_id>/complete", methods=["POST", "OPTIONS"], strict_slashes=False)
def upload_complete(transfer_id):
    """Assemble and finalize chunked upload."""
    if request.method == "OPTIONS":
        return ("", 204)

    _maybe_run_serverless_cleanup()
    _rate_limiter.check("upload", _client_ip())

    data = request.get_json(silent=True) or dict(request.form)
    transfer_id = validate_file_id(transfer_id)
    file_id = validate_file_id(data.get("file_id", ""))
    try:
        total_chunks = int(data.get("total_chunks", 1))
    except (ValueError, TypeError):
        raise ApiError("Invalid total chunks", 400)

    owner_token = (data.get("owner_token") or "").strip()
    try:
        result = _transfer_service.complete_chunked_upload(transfer_id, file_id, total_chunks, owner_token)
    except ValueError as e:
        raise PayloadTooLargeError(str(e)) if ("1 GB" in str(e) or "2 GB" in str(e)) else ApiError(str(e))

    return jsonify(result)


@file_bp.route("/api/v1/transfers/<transfer_id>/token/refresh", methods=["POST", "OPTIONS"], strict_slashes=False)
def refresh_token(transfer_id):
    """Refresh transfer token / QR code. Enforces max refreshes per session."""
    if request.method == "OPTIONS":
        return ("", 204)

    _rate_limiter.check("refresh", _client_ip())
    try:
        result = _transfer_service.refresh_token(transfer_id)
        return jsonify(result)
    except ConflictError as e:
        # Limit reached: keep the exact response shape the frontend expects
        parts = str(e.detail).split("|")
        current_refresh = int(parts[1]) if len(parts) > 1 else 0
        max_ref = int(parts[2]) if len(parts) > 2 else 0
        return jsonify({
            "detail": "QR refresh limit reached. Generate a new transfer.",
            "transfer_id": transfer_id,
            "refresh_count": current_refresh,
            "max_refreshes": max_ref,
            "limit_reached": True
        }), 429


@file_bp.route("/api/v1/files/<file_id>", methods=["GET", "OPTIONS"], strict_slashes=False)
def get_file_info(file_id):
    """Get metadata for an encrypted file."""
    if request.method == "OPTIONS":
        return ("", 204)

    _maybe_run_serverless_cleanup()
    _rate_limiter.check("file_info", _client_ip())
    file_id = validate_file_id(file_id)
    proof = _request_access_proof()
    return jsonify(_transfer_service.get_file_info(file_id, proof))


@file_bp.route("/api/v1/p2p/rooms/<room_id>", methods=["GET", "OPTIONS"], strict_slashes=False)
def get_p2p_room(room_id):
    """Lightweight P2P signaling room discovery probe (always returns 200 JSON)."""
    if request.method == "OPTIONS":
        return ("", 204)
    _maybe_run_serverless_cleanup()
    _rate_limiter.check("file_info", _client_ip())
    mem_status = get_room_status(room_id)
    if mem_status.get("active") or mem_status.get("burned") or mem_status.get("expired"):
        return jsonify(mem_status)
    if _http_signaling:
        http_status = _http_signaling.get_room_status(room_id)
        if http_status:
            return jsonify(http_status)
    return jsonify(mem_status)


@file_bp.route("/api/v1/p2p/rooms/<room_id>/join", methods=["POST", "OPTIONS"], strict_slashes=False)
def join_http_p2p_room(room_id):
    """Join or create an HTTP-backed P2P signaling room (used on serverless runtimes)."""
    if request.method == "OPTIONS":
        return ("", 204)
    _maybe_run_serverless_cleanup()
    _rate_limiter.check("file_info", _client_ip())
    body = request.get_json(silent=True) or {}
    res = _http_signaling.join_room(
        room_id,
        role=body.get("role", "receiver"),
        ttl_seconds=body.get("ttl_seconds"),
        peer_id=body.get("peer_id"),
    )
    return jsonify(res)


@file_bp.route("/api/v1/p2p/rooms/<room_id>/signal", methods=["POST", "OPTIONS"], strict_slashes=False)
def send_http_p2p_signal(room_id):
    """Publish a WebRTC signaling event (offer/answer/ICE/meta/burn) via HTTP."""
    if request.method == "OPTIONS":
        return ("", 204)
    _rate_limiter.check("p2p_signal", _client_ip())
    body = request.get_json(silent=True) or {}
    res = _http_signaling.post_signal(
        room_id,
        peer_id=body.get("peer_id", ""),
        event_name=body.get("event", ""),
        data=body.get("data"),
    )
    return jsonify(res)


@file_bp.route("/api/v1/p2p/rooms/<room_id>/poll", methods=["GET", "OPTIONS"], strict_slashes=False)
def poll_http_p2p_signals(room_id):
    """Poll new signaling events from the remote peer over HTTP."""
    if request.method == "OPTIONS":
        return ("", 204)
    _rate_limiter.check("p2p_signal", _client_ip())
    peer_id = (request.args.get("peer_id") or "").strip()
    try:
        after_seq = int(request.args.get("after", 0))
    except (TypeError, ValueError):
        after_seq = 0
    return jsonify(_http_signaling.poll_signals(room_id, peer_id, after_seq))


@file_bp.route("/api/v1/files/<file_id>/content", methods=["GET", "OPTIONS"], strict_slashes=False)
def download_file(file_id):
    """Download encrypted file blob."""
    if request.method == "OPTIONS":
        return ("", 204)

    _rate_limiter.check("download", _client_ip())
    file_id = validate_file_id(file_id)
    proof = _request_access_proof()
    is_preview = (request.args.get("preview") or "").strip().lower() in ("1", "true", "yes")

    row, file_path, is_burn = _transfer_service.download_file(file_id, preview=is_preview, proof=proof)

    def generate_stream():
        bytes_sent = 0
        expected_size = row["encrypted_size"]
        try:
            with open(file_path, "rb") as f:
                while chunk := f.read(65536):
                    bytes_sent += len(chunk)
                    yield chunk
        finally:
            if not is_preview and bytes_sent >= expected_size:
                _transfer_service.record_successful_download(file_id)

    response = Response(generate_stream(), mimetype="application/octet-stream")
    clean_name = row["filename"].replace('"', '\\"').replace('\r', '').replace('\n', '')
    quoted_name = urllib.parse.quote(row["filename"], safe='')
    response.headers["Content-Disposition"] = f'attachment; filename="{clean_name}"; filename*=UTF-8\'\'{quoted_name}'
    response.headers["Content-Length"] = str(row["encrypted_size"])
    response.headers["X-File-ID"] = row["id"]
    response.headers["X-Original-Name"] = urllib.parse.quote(row["original_name"], safe='')
    response.headers["X-Burn-On-Read"] = "1" if (bool(row["burn_on_read"]) and is_burn) else "0"
    response.headers["X-IV"] = row["iv"]
    response.headers["X-Salt"] = row["salt"]
    response.headers["X-Compressed"] = str(row["compressed"])
    response.headers["X-Preview-Count"] = str(row.get("preview_count", 0))
    response.headers["X-Previews-Remaining"] = str(row.get("previews_remaining", 0))
    response.headers["X-Download-Count"] = str(row.get("download_count", 0))
    response.headers["X-Downloads-Remaining"] = str(row.get("downloads_remaining") if row.get("downloads_remaining") is not None else "")
    if row.get("wrapped_key"):
        response.headers["X-Wrapped-Key"] = row["wrapped_key"]
    if row.get("wrap_iv"):
        response.headers["X-Wrap-IV"] = row["wrap_iv"]
    if row.get("checksum"):
        response.headers["X-Checksum"] = row["checksum"]
    return response


@file_bp.route("/api/v1/user/storage", methods=["GET", "OPTIONS"], strict_slashes=False)
def get_user_storage():
    """Get personal 1 GB quota usage for the current anonymous client ID."""
    if request.method == "OPTIONS":
        return ("", 204)

    _maybe_run_serverless_cleanup()
    _rate_limiter.check("storage", _client_ip())
    client_id = _client_id()
    return jsonify(_transfer_service.get_user_storage(client_id))


def _has_bearer_token(expected: str) -> bool:
    auth_header = request.headers.get("Authorization", "")
    if not expected or not auth_header.startswith("Bearer "):
        return False
    return hmac.compare_digest(auth_header[7:].strip(), expected)


@file_bp.route("/api/v1/user/storage", methods=["DELETE", "OPTIONS"], strict_slashes=False)
@file_bp.route("/api/v1/user/clear-storage", methods=["POST", "DELETE", "OPTIONS"], strict_slashes=False)
def clear_user_storage():
    """Wipe all active files for an explicit validated client ID and reset personal quota to 0 MB."""
    if request.method == "OPTIONS":
        return ("", 204)

    _rate_limiter.check("delete", _client_ip())
    raw_id = (request.headers.get("X-Client-ID") or request.headers.get("X-User-ID") or "").strip()
    if not _VALID_CLIENT_ID_RE.match(raw_id):
        raise ForbiddenError("Valid X-Client-ID header required to clear personal storage")
    result = _transfer_service.clear_user_storage(raw_id)
    return jsonify(result)


@file_bp.route("/api/v1/files/<file_id>", methods=["DELETE", "OPTIONS"], strict_slashes=False)
def delete_file(file_id):
    """Delete a transfer file (requires owner token)."""
    if request.method == "OPTIONS":
        return ("", 204)

    file_id = validate_file_id(file_id)
    owner_token = (request.headers.get("X-Owner-Token") or request.args.get("token") or "").strip()
    _transfer_service.delete_file(file_id, owner_token)
    return jsonify({"message": "File deleted successfully"})


@file_bp.route("/api/v1/system/stats", methods=["GET", "OPTIONS"], strict_slashes=False)
def get_stats():
    """Public limits only — no internal data exposed."""
    if request.method == "OPTIONS":
        return ("", 204)
    return jsonify(_transfer_service.get_stats())


@file_bp.route("/api/v1/system/db-metrics", methods=["GET", "OPTIONS"], strict_slashes=False)
def get_db_metrics():
    """Database scalability, indexing, sizing, and concurrency performance telemetry (authorized)."""
    if request.method == "OPTIONS":
        return ("", 204)
    if not (_has_bearer_token(SECRET_KEY) or _has_bearer_token(METRICS_TOKEN)):
        raise ForbiddenError("Authorization required for system database metrics")
    return jsonify(_transfer_service.get_db_metrics())


@file_bp.route("/api/v1/system/cleanup", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
@file_bp.route("/api/cleanup", methods=["GET", "POST", "OPTIONS"], strict_slashes=False)
def trigger_cleanup():
    """Trigger background cleanup. Protected by SECRET_KEY or configured CRON_SECRET Bearer token."""
    if request.method == "OPTIONS":
        return ("", 204)

    if not (_has_bearer_token(SECRET_KEY) or _has_bearer_token(CRON_SECRET)):
        raise ForbiddenError("Unauthorized cron trigger")

    from api.services.cleanup_service import CleanupService
    cleanup = CleanupService(_transfer_service.db, _transfer_service.storage)
    cleanup.run()

    return jsonify({"message": "Cleanup executed successfully"})
