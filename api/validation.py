"""
FileShare Request Validation
Centralized input validation for API endpoints.

All helpers raise ValidationError with a clear message instead of
silently coercing bad input (the old code defaulted invalid values,
which made mistakes invisible).
"""

import re

from api.config import (
    MAX_FILE_SIZE,
    MAX_FILES_PER_TRANSFER,
    DEFAULT_MAX_DOWNLOADS,
    MAX_EXPIRY_HOURS,
    ALLOWED_EXPIRY_SECONDS,
)
from api.errors import ValidationError

# 4-32 hex chars (supports 5-char 10-digit transfer codes, 8-char legacy, 10-char, 16-char, 32-char)
HEX_ID_RE = re.compile(r"^[0-9a-fA-F]{4,32}$")
HEX_STR_RE = re.compile(r"^[0-9a-fA-F]+$")
IV_HEX_LEN = 24   # 12 bytes
SALT_HEX_LEN = 32  # 16 bytes

MIN_EXPIRY_HOURS = 15 / 3600.0  # 15 seconds minimum
ALLOWED_EXPIRY_SET = frozenset(ALLOWED_EXPIRY_SECONDS)
EXPIRY_OPTIONS_LABEL = "15s, 30s, 45s, 54s, 1 min (60s), 2 min (120s), or 3 min (180s)"

SHARING_MODES = frozenset({"standard", "steganography", "burn_on_read", "both"})


def validate_file_id(file_id: str) -> str:
    """File IDs must be hex, 4-32 chars. Normalizes to lowercase."""
    if not file_id or not HEX_ID_RE.match(file_id):
        raise ValidationError("Invalid file ID format")
    return file_id.lower()


def sanitize_filename(name: str) -> str:
    """Keep only the basename; strip path separators and nulls."""
    raw = (name or "file").replace("\\", "/").split("/")[-1]
    raw = raw.replace("\x00", "").replace("..", "")
    raw = raw.strip().strip(".")
    if len(raw) > 255:
        raw = raw[:255]
    return raw or "file"


def validate_upload_form(form: dict) -> dict:
    """Validate and normalize an upload's form fields. Raises ValidationError."""
    iv = form.get("iv", "").strip()
    salt = form.get("salt", "").strip()
    if not iv or not salt:
        raise ValidationError("IV and salt are required for encrypted uploads")

    if not HEX_STR_RE.match(iv) or len(iv) != IV_HEX_LEN:
        raise ValidationError("IV must be a 24-character hex string (12 bytes)")

    if not HEX_STR_RE.match(salt) or len(salt) != SALT_HEX_LEN:
        raise ValidationError("Salt must be a 32-character hex string (16 bytes)")

    original_name = sanitize_filename(form.get("original_name", ""))

    original_size = _to_int(form.get("original_size"), 0, 0, MAX_FILE_SIZE, "original_size")

    sharing_mode = (form.get("sharing_mode") or "standard").strip()[:32]
    if sharing_mode not in SHARING_MODES:
        sharing_mode = "standard"

    wrapped_key = (form.get("wrapped_key") or "").strip().lower()
    if wrapped_key and not HEX_STR_RE.match(wrapped_key):
        raise ValidationError("wrapped_key must be a hex string")

    wrap_iv = (form.get("wrap_iv") or "").strip().lower()
    if wrap_iv and not HEX_STR_RE.match(wrap_iv):
        raise ValidationError("wrap_iv must be a hex string")

    transfer_id = (form.get("transfer_id") or "").strip()[:64] or None
    if transfer_id:
        transfer_id = validate_file_id(transfer_id)

    file_id = (form.get("file_id") or "").strip()[:64] or None
    if file_id:
        file_id = validate_file_id(file_id)

    client_id = (form.get("client_id") or "").strip()[:128] or None

    checksum = (form.get("checksum") or "").strip()[:64]
    if checksum and not re.match(r"^[A-Za-z0-9:_-]+$", checksum):
        raise ValidationError("Invalid checksum marker")

    access_hash = (form.get("access_hash") or "").strip().lower()
    if access_hash and (not HEX_STR_RE.match(access_hash) or len(access_hash) != 64):
        raise ValidationError("access_hash must be a 64-character hex SHA-256 digest")

    burn_on_read = _to_int(form.get("burn_on_read"), 0, 0, 1, "burn_on_read")
    raw_max = form.get("max_downloads")
    default_max = 1 if burn_on_read else DEFAULT_MAX_DOWNLOADS
    max_downloads = _to_int(raw_max, default_max, 0, 100, "max_downloads")

    expiry_seconds = validate_expiry_duration(
        form.get("expiry_seconds"),
        form.get("expiry_hours"),
    )
    expiry_hours = expiry_seconds / 3600.0

    file_count = _to_int(form.get("file_count"), 1, 1, MAX_FILES_PER_TRANSFER, "file_count")

    return {
        "iv": iv.lower(),
        "salt": salt.lower(),
        "original_name": original_name,
        "original_size": original_size,
        "file_count": file_count,
        "compressed": _to_int(form.get("compressed"), 1, 0, 1, "compressed"),
        "max_downloads": max_downloads,
        "burn_on_read": burn_on_read,
        "expiry_seconds": expiry_seconds,
        "expiry_hours": expiry_hours,
        "sharing_mode": sharing_mode,
        "transfer_id": transfer_id,
        "file_id": file_id,
        "client_id": client_id,
        "checksum": checksum,
        "access_hash": access_hash,
        "wrapped_key": wrapped_key,
        "wrap_iv": wrap_iv,
    }


def validate_expiry_duration(expiry_seconds_val=None, expiry_hours_val=None) -> int:
    """Validate mandatory expiry duration against allowed presets (15s, 30s, 45s, 54s, 1m, 2m, 3m)."""
    _INVALID_TOKENS = frozenset({"", "0", "0.0", "none", "never", "unlimited", "null", "undefined"})

    if expiry_seconds_val is not None:
        raw_sec_str = str(expiry_seconds_val).strip().lower()
        if raw_sec_str in _INVALID_TOKENS:
            raise ValidationError(
                f"Expiry countdown is required. Select one of: {EXPIRY_OPTIONS_LABEL}."
            )
        try:
            sec = int(float(raw_sec_str)) if "." in raw_sec_str else int(raw_sec_str)
            if "." in raw_sec_str and float(raw_sec_str) != sec:
                raise ValueError
        except (TypeError, ValueError):
            raise ValidationError("Field 'expiry_seconds' must be a valid integer") from None
    elif expiry_hours_val is not None:
        raw_hr_str = str(expiry_hours_val).strip().lower()
        if raw_hr_str in _INVALID_TOKENS:
            raise ValidationError(
                f"Expiry countdown is required. Select one of: {EXPIRY_OPTIONS_LABEL}."
            )
        try:
            hr = float(raw_hr_str)
        except (TypeError, ValueError):
            raise ValidationError("Field 'expiry_hours' must be a valid number") from None
        sec = int(round(hr * 3600))
    else:
        raise ValidationError(
            f"Expiry countdown is required. Select one of: {EXPIRY_OPTIONS_LABEL}."
        )

    if sec not in ALLOWED_EXPIRY_SET:
        raise ValidationError(
            f"Unsupported expiry duration ({sec}s). Allowed options: {EXPIRY_OPTIONS_LABEL}."
        )
    return sec


def validate_access_proof(proof: str) -> str:
    """Normalize a client access proof. Empty is allowed here; callers reject it."""
    proof = (proof or "").strip().lower()
    if proof and (not HEX_STR_RE.match(proof) or len(proof) != 64):
        raise ValidationError("Invalid access proof")
    return proof


def _to_int(value, default, min_val, max_val, field_name):
    if value is None or value == "":
        return default
    try:
        result = int(value)
    except (TypeError, ValueError):
        raise ValidationError(f"Field '{field_name}' must be an integer") from None
    if result < min_val or result > max_val:
        raise ValidationError(
            f"Field '{field_name}' must be between {min_val} and {max_val}"
        )
    return result


def _to_float(value, default, min_val, max_val, field_name):
    if value is None or value == "":
        return default
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValidationError(f"Field '{field_name}' must be a number") from None
    if result < min_val or result > max_val:
        raise ValidationError(
            f"Field '{field_name}' must be between {min_val} and {max_val}"
        )
    return result
