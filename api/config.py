"""
FileShare Configuration
Centralizes all configuration constants, environment detection, and path resolution.
Loads environment variables from .env files automatically when available.
"""

import json
import logging
import os
import secrets

# Load environment variables from .env if python-dotenv is installed
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

# ─── Environment Detection ──────────────────────────────────────────────────
ENVIRONMENT = os.environ.get("ENVIRONMENT", os.environ.get("FLASK_ENV", "development")).lower()
IS_PRODUCTION = ENVIRONMENT == "production"
IS_VERCEL = os.environ.get("VERCEL") == "1" or os.environ.get("VERCEL_ENV") is not None
is_vercel = IS_VERCEL  # Backward compatibility alias

# ─── Logging ────────────────────────────────────────────────────────────────
LOG_LEVEL = os.environ.get("LOG_LEVEL", "INFO").upper()
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S",
)
logger = logging.getLogger("fileshare")

# ─── Path Defaults Based on Environment ──────────────────────────────────────
default_db = "/tmp/app.db" if IS_VERCEL else "database/app.db"
default_upload = "/tmp/uploads" if IS_VERCEL else "uploads"

DB_PATH = os.environ.get("DB_PATH", default_db)
UPLOAD_DIR = os.environ.get("UPLOAD_DIR", default_upload)

# ─── Security / Secrets ─────────────────────────────────────────────────────
_env_secret = os.environ.get("SECRET_KEY")
if _env_secret:
    SECRET_KEY = _env_secret
else:
    SECRET_KEY = secrets.token_hex(32)
    if IS_PRODUCTION and not IS_VERCEL:
        logger.warning(
            "SECRET_KEY is not set in production — using an auto-generated ephemeral key. "
            "Please configure SECRET_KEY in your environment or .env file for session stability."
        )
    elif IS_VERCEL:
        logger.warning(
            "SECRET_KEY is not set — using an auto-generated ephemeral key. "
            "Set SECRET_KEY in Vercel Environment Variables for stable sessions."
        )

CRON_SECRET = os.environ.get("CRON_SECRET", "").strip()
METRICS_TOKEN = os.environ.get("METRICS_TOKEN", "").strip()
CSP_CONNECT_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("CSP_CONNECT_ORIGINS", "").split(",")
    if origin.strip()
]

# ─── CORS and Proxy Settings ────────────────────────────────────────────────
_raw_origins = os.environ.get("FRONTEND_ORIGIN", "*").strip()
if _raw_origins == "*":
    FRONTEND_ORIGIN = "*"
    CORS_ORIGINS = "*"
    if IS_PRODUCTION:
        logger.warning(
            "CORS is set to wildcard '*' in production. This is highly discouraged and insecure. "
            "Set FRONTEND_ORIGIN to your frontend's actual URL."
        )
elif "," in _raw_origins:
    FRONTEND_ORIGIN = _raw_origins
    CORS_ORIGINS = [origin.strip() for origin in _raw_origins.split(",") if origin.strip()]
else:
    FRONTEND_ORIGIN = _raw_origins
    CORS_ORIGINS = [_raw_origins]

_trust_proxy_env = os.environ.get("TRUST_PROXY", "").strip().lower()
TRUST_PROXY = _trust_proxy_env in ("1", "true", "yes", "t") or IS_VERCEL

# ─── Transfer Limits ────────────────────────────────────────────────────────
def _get_int_env(key: str, default: int) -> int:
    try:
        return int(os.environ.get(key, default))
    except (TypeError, ValueError):
        return default

MAX_FILE_SIZE = _get_int_env("MAX_FILE_SIZE", 1 * 1024 * 1024 * 1024)  # 1 GB Max File Size
PER_USER_MAX_STORAGE = _get_int_env("PER_USER_MAX_STORAGE", 1 * 1024 * 1024 * 1024)  # 1 GB Per-User Storage Limit
MAX_SYSTEM_STORAGE = _get_int_env("MAX_SYSTEM_STORAGE", 100 * 1024 * 1024 * 1024)  # Total system safety limit (100 GB)
MAX_SYSTEM_USERS = _get_int_env("MAX_SYSTEM_USERS", 100)  # Maximum concurrent users across system
MAX_FILES_PER_TRANSFER = _get_int_env("MAX_FILES_PER_TRANSFER", 20)  # Maximum 20 files per transfer
MAX_REFRESHES_PER_SESSION = _get_int_env("MAX_REFRESHES_PER_SESSION", 5)
MAX_PREVIEWS_PER_FILE = _get_int_env("MAX_PREVIEWS_PER_FILE", 2)  # Max 2 Views in browser memory
DEFAULT_MAX_DOWNLOADS = _get_int_env("DEFAULT_MAX_DOWNLOADS", 10)  # Max 10 Saves to disk
MAX_EXPIRY_HOURS = 0.05  # 3 minutes (180 seconds) maximum cap
ALLOWED_EXPIRY_SECONDS = (15, 30, 45, 54, 60, 120, 180)
DEFAULT_EXPIRY_SECONDS = 60  # 60 seconds (1 min)
DEFAULT_P2P_ROOM_TTL_SECONDS = _get_int_env("DEFAULT_P2P_ROOM_TTL_SECONDS", 60)
MAX_P2P_ROOM_TTL_SECONDS = _get_int_env("MAX_P2P_ROOM_TTL_SECONDS", 180)

# ─── Background Cleanup & Storage Management ────────────────────────────────
CLEANUP_INTERVAL_SECONDS = _get_int_env("CLEANUP_INTERVAL_SECONDS", 15)  # 15s fast sweep
ORPHAN_GRACE_PERIOD_SECONDS = _get_int_env("ORPHAN_GRACE_PERIOD_SECONDS", 300)  # 5 min

# ─── Request Rate Limiting (Sliding Window, per Client IP) ─────────────────
RATE_LIMITS = {
    "upload": (_get_int_env("RATE_LIMIT_UPLOAD_MAX", 30), _get_int_env("RATE_LIMIT_UPLOAD_WINDOW", 60)),
    "refresh": (_get_int_env("RATE_LIMIT_REFRESH_MAX", 20), _get_int_env("RATE_LIMIT_REFRESH_WINDOW", 60)),
    "file_info": (_get_int_env("RATE_LIMIT_FILE_INFO_MAX", 180), _get_int_env("RATE_LIMIT_FILE_INFO_WINDOW", 60)),
    "download": (_get_int_env("RATE_LIMIT_DOWNLOAD_MAX", 120), _get_int_env("RATE_LIMIT_DOWNLOAD_WINDOW", 60)),
    "preview": (_get_int_env("RATE_LIMIT_PREVIEW_MAX", 40), _get_int_env("RATE_LIMIT_PREVIEW_WINDOW", 60)),
    "delete": (_get_int_env("RATE_LIMIT_DELETE_MAX", 30), _get_int_env("RATE_LIMIT_DELETE_WINDOW", 60)),
    "storage": (_get_int_env("RATE_LIMIT_STORAGE_MAX", 60), _get_int_env("RATE_LIMIT_STORAGE_WINDOW", 60)),
    "signaling_join": (_get_int_env("RATE_LIMIT_SIGNALING_MAX", 20), _get_int_env("RATE_LIMIT_SIGNALING_WINDOW", 60)),
    "p2p_signal": (_get_int_env("RATE_LIMIT_P2P_SIGNAL_MAX", 1200), _get_int_env("RATE_LIMIT_P2P_SIGNAL_WINDOW", 60)),
}

# ─── Server Host and Port ───────────────────────────────────────────────────
DEFAULT_PORT = _get_int_env("PORT", 8000)
HOST = os.environ.get("HOST", "0.0.0.0")

# ─── CORS Exposed Headers ───────────────────────────────────────────────────
CORS_EXPOSE_HEADERS = [
    "Content-Length",
    "Content-Disposition",
    "Retry-After",
    "X-File-ID",
    "X-Original-Name",
    "X-Compressed",
    "X-Burn-On-Read",
    "X-IV",
    "X-Salt",
    "X-Checksum",
    "X-Refresh-Count",
    "X-Max-Refreshes",
    "X-Wrapped-Key",
    "X-Wrap-IV",
    "X-Preview-Count",
    "X-Previews-Remaining",
    "X-Download-Count",
    "X-Downloads-Remaining",
]

# ─── Network — STUN/TURN Servers ────────────────────────────────────────────
_DEFAULT_STUN_SERVERS = [
    "stun:stun.l.google.com:19302",
    "stun:stun1.l.google.com:19302",
    "stun:stun2.l.google.com:19302",
    "stun:global.stun.twilio.com:3478",
]

_env_stun = os.environ.get("STUN_SERVERS")
if _env_stun:
    try:
        parsed = json.loads(_env_stun)
        STUN_SERVERS = parsed if isinstance(parsed, list) else [str(parsed)]
    except json.JSONDecodeError:
        STUN_SERVERS = [s.strip() for s in _env_stun.split(",") if s.strip()]
else:
    STUN_SERVERS = _DEFAULT_STUN_SERVERS

_DEFAULT_TURN_SERVERS = []

_env_turn = os.environ.get("TURN_SERVERS")
if _env_turn:
    try:
        parsed = json.loads(_env_turn)
        TURN_SERVERS = parsed if isinstance(parsed, list) else _DEFAULT_TURN_SERVERS
    except json.JSONDecodeError:
        TURN_SERVERS = _DEFAULT_TURN_SERVERS
elif os.environ.get("TURN_URL"):
    TURN_SERVERS = [
        {
            "urls": os.environ["TURN_URL"],
            "username": os.environ.get("TURN_USERNAME", ""),
            "credential": os.environ.get("TURN_CREDENTIAL", ""),
        }
    ]
else:
    TURN_SERVERS = _DEFAULT_TURN_SERVERS
