"""Bounded Windows handle contention recovery; never reset damaged run evidence."""

from __future__ import annotations

import errno
import json
import os
import threading
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from backend.images.storage import read_json, write_json


def test_atomic_replace_retries_one_permission_failure_without_losing_old_bytes(
    tmp_path: Path,
) -> None:
    path = tmp_path / "run.json"
    original_bytes = b'{"status":"queued","model_calls":0}'
    path.write_bytes(original_bytes)
    replace = Path.replace
    attempts = []

    def once_locked(source: Path, target: Path) -> Path:
        attempts.append(source)
        assert path.read_bytes() == original_bytes
        if len(attempts) == 1:
            raise PermissionError("sharing violation")
        return replace(source, target)

    with (
        patch.object(Path, "replace", new=once_locked),
        patch("backend.images.storage.time.sleep") as sleep,
    ):
        write_json(path, {"status": "running", "model_calls": 1})
    assert len(attempts) == 2 and attempts[0] == attempts[1]
    sleep.assert_called_once_with(0.02)
    assert read_json(path) == {"status": "running", "model_calls": 1}
    assert not list(tmp_path.glob("*.tmp"))


def test_exhausted_permission_replace_keeps_original_journal_exactly(
    tmp_path: Path,
) -> None:
    path = tmp_path / "run.json"
    original = b'{ "status": "queued", "model_calls": 0 }\n'
    path.write_bytes(original)
    with (
        patch.object(Path, "replace", side_effect=PermissionError("locked")) as replace,
        patch("backend.images.storage.time.sleep") as sleep,
    ):
        with pytest.raises(PermissionError):
            write_json(path, {"status": "succeeded", "model_calls": 2})
    assert replace.call_count == 5
    assert [c.args[0] for c in sleep.call_args_list] == [0.02, 0.05, 0.1, 0.2]
    assert path.read_bytes() == original
    assert not list(tmp_path.glob("*.tmp"))


def test_read_retries_one_permission_failure_then_reads_actual_bytes(
    tmp_path: Path,
) -> None:
    path = tmp_path / "run.json"
    original = b'{ "status": "succeeded", "model_calls": 2 }\n'
    path.write_bytes(original)
    read = Path.read_text
    attempts = []

    def once_locked(source: Path, **kwargs: object) -> str:
        attempts.append(source)
        if len(attempts) == 1:
            raise PermissionError("sharing violation")
        return read(source, **kwargs)

    with (
        patch.object(Path, "read_text", new=once_locked),
        patch("backend.images.storage.time.sleep") as sleep,
    ):
        assert read_json(path) == {"status": "succeeded", "model_calls": 2}
    assert len(attempts) == 2
    sleep.assert_called_once_with(0.02)
    assert path.read_bytes() == original


def test_exhausted_permission_read_fails_without_resetting_evidence(
    tmp_path: Path,
) -> None:
    path = tmp_path / "run.json"
    original = b'{ "status": "running", "model_calls": 7 }\n'
    path.write_bytes(original)
    with (
        patch.object(Path, "read_text", side_effect=PermissionError("locked")) as read,
        patch("backend.images.storage.time.sleep") as sleep,
    ):
        with pytest.raises(PermissionError):
            read_json(path)
    assert read.call_count == 5 and sleep.call_count == 4
    assert path.read_bytes() == original


@pytest.mark.parametrize(
    "raw, error", [(b'{"status":', json.JSONDecodeError), (b"[]", OSError)]
)
def test_corruption_is_never_retried_or_replaced(
    tmp_path: Path, raw: bytes, error: type[Exception]
) -> None:
    path = tmp_path / "run.json"
    path.write_bytes(raw)
    with patch("backend.images.storage.time.sleep") as sleep:
        with pytest.raises(error):
            read_json(path)
    sleep.assert_not_called()
    assert path.read_bytes() == raw


def test_non_permission_replace_failure_is_not_retried(tmp_path: Path) -> None:
    path = tmp_path / "run.json"
    raw = b'{"status":"queued"}'
    path.write_bytes(raw)
    with (
        patch.object(
            Path, "replace", side_effect=OSError(errno.EIO, "I/O failure")
        ) as replace,
        patch("backend.images.storage.time.sleep") as sleep,
    ):
        with pytest.raises(OSError):
            write_json(path, {"status": "running"})
    assert replace.call_count == 1
    sleep.assert_not_called()
    assert path.read_bytes() == raw and not list(tmp_path.glob("*.tmp"))


def test_missing_journal_is_not_retried_or_created(tmp_path: Path) -> None:
    path = tmp_path / "run.json"
    with patch("backend.images.storage.time.sleep") as sleep:
        with pytest.raises(FileNotFoundError):
            read_json(path)
    sleep.assert_not_called()
    assert not path.exists()


def _windows_read_lock(path: Path, share: int):
    """A real OS handle, including a reader that denies FILE_SHARE_DELETE."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    handle = kernel.CreateFileW(str(path), 0x80000000, share, None, 3, 0x80, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    return lambda: kernel.CloseHandle(handle)


@pytest.mark.skipif(os.name != "nt", reason="Requires actual Windows sharing semantics")
@pytest.mark.parametrize("reading", [False, True])
def test_actual_windows_handle_contention_can_clear_within_bounded_retry(
    tmp_path: Path, reading: bool
) -> None:
    path = tmp_path / "run.json"
    path.write_text('{"status":"queued"}', encoding="utf-8")
    close = _windows_read_lock(path, 0 if reading else 1)
    release = threading.Event()
    sleep = time.sleep

    def unlock() -> None:
        release.wait(1)
        sleep(0.03)
        close()

    def pause(seconds: float) -> None:
        release.set()
        sleep(seconds)

    thread = threading.Thread(target=unlock)
    thread.start()
    try:
        with patch("backend.images.storage.time.sleep", side_effect=pause) as wait:
            if reading:
                assert read_json(path) == {"status": "queued"}
            else:
                write_json(path, {"status": "running"})
                assert read_json(path) == {"status": "running"}
        assert 1 <= wait.call_count <= 4
    finally:
        release.set()
        thread.join(1)
    assert not thread.is_alive()
    assert not list(tmp_path.glob("*.tmp"))


@pytest.mark.skipif(os.name != "nt", reason="Requires actual Windows sharing semantics")
def test_actual_windows_persistent_read_lock_leaves_formal_journal_unchanged(
    tmp_path: Path,
) -> None:
    path = tmp_path / "run.json"
    raw = b'{ "status": "queued", "model_calls": 0 }\n'
    path.write_bytes(raw)
    close = _windows_read_lock(path, 1)
    try:
        with pytest.raises(PermissionError):
            write_json(path, {"status": "running", "model_calls": 0})
    finally:
        close()
    assert path.read_bytes() == raw
    assert not list(tmp_path.glob("*.tmp"))
