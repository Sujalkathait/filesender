"""
FileShare Cleanup Service
Background task that purges expired files, transfers, and orphaned disk blobs.

Performance notes:
- Expired rows are collected and deleted with batched queries
  (DELETE ... WHERE expires_at < ?) instead of one DELETE per row.
- File blobs are deleted only for rows that actually expired.
- The orphan disk scan includes an mtime grace period (300s) to avoid deleting in-flight uploads.
"""

import os
import time
from api.config import ORPHAN_GRACE_PERIOD_SECONDS
from api.database import DatabaseManager
from api.storage import StorageManager
from api.utils import get_utc_now_iso, is_expired


class CleanupService:
    """Periodic background cleanup: purges expired records and orphaned files."""

    def __init__(self, db_manager: DatabaseManager, storage_manager: StorageManager):
        self.db = db_manager
        self.storage = storage_manager

    def run(self):
        """Execute one cleanup pass: expired files, expired transfers, orphan blobs."""
        conn = None
        try:
            conn = self.db.get_connection()
            now_iso = get_utc_now_iso()

            from datetime import timedelta
            from api.utils import get_utc_now, parse_iso_datetime
            now_utc = get_utc_now()
            # Use 'Z' suffix upper bound so indexed text scan covers spaces, '+00:00', and 'Z' ISO variants
            exp_upper_bound = (now_utc + timedelta(seconds=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
            created_upper_bound = (now_utc - timedelta(hours=24) + timedelta(seconds=5)).strftime("%Y-%m-%dT%H:%M:%SZ")

            def _collect_expired(table: str) -> list[str]:
                extra_where = ""
                params = [exp_upper_bound, created_upper_bound]
                if table == "files":
                    # Never unlink a file currently mid-stream under an active burn-on-read reservation
                    reserve_cutoff = (now_utc - timedelta(minutes=5)).isoformat()
                    extra_where = " AND NOT (status = 'reserved' AND reserved_at IS NOT NULL AND reserved_at >= ?)"
                    params.append(reserve_cutoff)
                    rows = conn.execute(
                        f"""
                        SELECT id, expires_at, created_at FROM {table}
                        WHERE expires_at IS NOT NULL AND expires_at <= ?{extra_where}
                        UNION
                        SELECT id, expires_at, created_at FROM {table}
                        WHERE created_at IS NOT NULL AND created_at <= ?{extra_where}
                        """,
                        (exp_upper_bound, reserve_cutoff, created_upper_bound, reserve_cutoff),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        f"""
                        SELECT id, expires_at, created_at FROM {table}
                        WHERE expires_at IS NOT NULL AND expires_at <= ?
                        UNION
                        SELECT id, expires_at, created_at FROM {table}
                        WHERE created_at IS NOT NULL AND created_at <= ?
                        """,
                        tuple(params),
                    ).fetchall()
                ids = set()
                for row in rows:
                    if is_expired(row["expires_at"]):
                        ids.add(row["id"])
                    elif row["created_at"]:
                        c_dt = parse_iso_datetime(row["created_at"])
                        if c_dt and (now_utc - c_dt).total_seconds() >= 86400:
                            ids.add(row["id"])
                return list(ids)

            # 1. Expired files: collect IDs (either by expires_at or 24-hour daily TTL limit)
            expired_id_list = _collect_expired("files")
            for file_id in expired_id_list:
                self.storage.delete_file(file_id)

            if expired_id_list:
                placeholders = ",".join("?" for _ in expired_id_list)
                conn.execute(f"DELETE FROM files WHERE id IN ({placeholders})", expired_id_list)
                conn.execute(f"DELETE FROM chunks WHERE file_id IN ({placeholders})", expired_id_list)

            # 1.5. Release stale reservations
            timeout_iso = (now_utc - timedelta(minutes=5)).isoformat()
            conn.execute("UPDATE files SET status = 'ready', reserved_at = NULL WHERE status = 'reserved' AND reserved_at < ?", (timeout_iso,))

            # 2. Expired transfers: purge their chunk dirs, then bulk-delete rows
            expired_t_list = _collect_expired("transfers")
            for transfer_id in expired_t_list:
                self.storage.purge_transfer_chunks(transfer_id)

            if expired_t_list:
                placeholders = ",".join("?" for _ in expired_t_list)
                conn.execute(f"DELETE FROM transfers WHERE id IN ({placeholders})", expired_t_list)
                conn.execute(f"DELETE FROM chunks WHERE transfer_id IN ({placeholders})", expired_t_list)

            conn.commit()

            # 3. Orphan blob scan: query only IDs present on disk instead of scanning whole table
            upload_files = list(self.storage.list_upload_files())
            if upload_files:
                active_ids = set()
                for i in range(0, len(upload_files), 500):
                    batch = upload_files[i:i + 500]
                    placeholders = ",".join("?" for _ in batch)
                    rows = conn.execute(f"SELECT id FROM files WHERE id IN ({placeholders})", batch).fetchall()
                    active_ids.update(row["id"] for row in rows)
                current_time = time.time()

                for filename in upload_files:
                    if filename not in active_ids:
                        fpath = self.storage.get_file_path(filename)
                        try:
                            file_mtime = os.path.getmtime(fpath)
                            if (current_time - file_mtime) > ORPHAN_GRACE_PERIOD_SECONDS:
                                self.storage.delete_file(filename)
                        except OSError:
                            pass

            # 4. Purge expired HTTP P2P rooms and stale signal records
            try:
                from api.services.http_signaling_service import HttpSignalingService
                HttpSignalingService(self.db).cleanup_expired(conn)
                conn.commit()
            except Exception:
                pass

        except Exception as e:
            import logging
            logging.getLogger(__name__).exception("Cleanup pass failed: %s", e)
        finally:
            if conn:
                try:
                    conn.close()
                except Exception:
                    pass
