from __future__ import annotations

import json
import hashlib
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import anyio

from .schema import AuthoringDraft


class MissingDraft(Exception):
    pass


class RevisionConflict(Exception):
    pass


class DraftStore:
    """One SQLite transaction per save; blocking I/O stays off the API loop."""

    def __init__(self, root: Path):
        self.path = root / "drafts.sqlite3"

    def _operation(self, operation: str, skill_id: str = "", document: AuthoringDraft | None = None, expected: int = 0) -> list[dict] | dict:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=10)) as connection, connection:
            connection.row_factory = sqlite3.Row
            connection.execute("CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, document TEXT NOT NULL)")
            if operation == "list":
                rows = connection.execute("SELECT * FROM drafts ORDER BY updated_at DESC, id").fetchall()
                return [self._row(row) for row in rows]
            if operation == "get":
                row = connection.execute("SELECT * FROM drafts WHERE id=?", (skill_id,)).fetchone()
                if row is None:
                    raise MissingDraft
                return self._row(row)
            if operation == "delete":
                connection.execute("BEGIN IMMEDIATE")
                row = connection.execute("SELECT * FROM drafts WHERE id=?", (skill_id,)).fetchone()
                if row is None:
                    raise MissingDraft
                if row["revision"] != expected:
                    raise RevisionConflict
                connection.execute("DELETE FROM drafts WHERE id=?", (skill_id,))
                return self._row(row)
            assert document is not None
            text = json.dumps(document.model_dump(mode="json"), ensure_ascii=False, allow_nan=False)
            stamp = datetime.now(timezone.utc).isoformat()
            connection.execute("BEGIN IMMEDIATE")
            if operation == "create":
                skill_id = skill_id or "skill_" + uuid4().hex
                existing = connection.execute("SELECT * FROM drafts WHERE id=?", (skill_id,)).fetchone()
                if existing is not None:
                    if json.loads(existing["document"]) != document.model_dump(mode="json"):
                        raise RevisionConflict
                    return self._row(existing)
                connection.execute("INSERT INTO drafts VALUES (?,1,?,?)", (skill_id, stamp, text))
            else:
                row = connection.execute("SELECT revision FROM drafts WHERE id=?", (skill_id,)).fetchone()
                if row is None:
                    raise MissingDraft
                if row["revision"] != expected:
                    raise RevisionConflict
                connection.execute("UPDATE drafts SET revision=revision+1, updated_at=?, document=? WHERE id=? AND revision=?", (stamp, text, skill_id, expected))
            row = connection.execute("SELECT * FROM drafts WHERE id=?", (skill_id,)).fetchone()
            return self._row(row)

    @staticmethod
    def _row(row: sqlite3.Row) -> dict:
        return {"skill_id": row["id"], "revision": row["revision"], "updated_at": row["updated_at"], "document": json.loads(row["document"])}

    async def list(self) -> list[dict]:
        return await anyio.to_thread.run_sync(self._operation, "list")

    async def get(self, skill_id: str) -> dict:
        return await anyio.to_thread.run_sync(self._operation, "get", skill_id)

    async def create(self, document: AuthoringDraft, creation_id: str = "") -> dict:
        return await anyio.to_thread.run_sync(self._operation, "create", "skill_" + creation_id if creation_id else "", document)

    async def save(self, skill_id: str, document: AuthoringDraft, expected: int) -> dict:
        return await anyio.to_thread.run_sync(self._operation, "save", skill_id, document, expected)

    async def delete(self, skill_id: str, expected: int) -> dict:
        return await anyio.to_thread.run_sync(self._operation, "delete", skill_id, None, expected)

    def _copy_operation(self, source_id: str, expected: int, request_id: str, display_name: str | None) -> dict:
        """Freeze and copy one exact saved revision in the same transaction."""
        target = "skill_" + hashlib.sha256(f"saved-skill-copy:{source_id}:{request_id}".encode()).hexdigest()[:32]
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=10)) as connection, connection:
            connection.row_factory = sqlite3.Row
            connection.execute("CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, document TEXT NOT NULL)")
            connection.execute("BEGIN IMMEDIATE")
            existing = connection.execute("SELECT * FROM drafts WHERE id=?", (target,)).fetchone()
            if existing is not None:
                origin = json.loads(existing["document"]).get("reuse_origin") or {}
                if origin.get("kind") != "saved_skill" or origin.get("source_id") != source_id or origin.get("source_revision") != expected:
                    raise RevisionConflict
                return self._row(existing)
            source = connection.execute("SELECT * FROM drafts WHERE id=?", (source_id,)).fetchone()
            if source is None:
                raise MissingDraft
            if source["revision"] != expected:
                raise RevisionConflict
            document = json.loads(source["document"])
            source_hash = hashlib.sha256(json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()
            document["display_name"] = display_name or (document["display_name"][:115] + "（副本）")
            document["reuse_origin"] = {"kind": "saved_skill", "source_id": source_id, "source_revision": expected, "version": None, "document_sha256": source_hash}
            canonical = AuthoringDraft.model_validate(document).model_dump(mode="json")
            stamp = datetime.now(timezone.utc).isoformat()
            connection.execute("INSERT INTO drafts VALUES (?,1,?,?)", (target, stamp, json.dumps(canonical, ensure_ascii=False, allow_nan=False)))
            return self._row(connection.execute("SELECT * FROM drafts WHERE id=?", (target,)).fetchone())

    async def copy(self, source_id: str, expected: int, request_id: str, display_name: str | None = None) -> dict:
        return await anyio.to_thread.run_sync(self._copy_operation, source_id, expected, request_id, display_name)
