"""Real local API/executor tests with explicitly substituted detector data.

These tests do not certify model accuracy; real Rex acceptance is separate.
"""

from __future__ import annotations

import asyncio
import io
import json
import threading
from copy import deepcopy
from uuid import uuid4

import httpx
import pytest
from PIL import Image

from backend.app import create_app
from backend.images.model import ModelConnection, ModelProtocolError, RecordingRex
from backend.images.storage import (
    ImageInputError,
    ImageStorage,
    opaque_path,
    write_json,
)
from tests.test_authoring_api import configured

CONNECTION = ModelConnection(
    "http://127.0.0.1:8000/v1", "test-rex", "test-secret-not-for-output"
)


def png(width=40, height=30):
    image = Image.new("RGB", (width, height), (40, 180, 120))
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


class ControlledDetector:
    calls_total = 0

    def __init__(self, connection):
        self.calls = 0
        self.responses = []

    def detect(self, image, phrases, *, query_prompt=None):
        self.calls += 1
        ControlledDetector.calls_total += 1
        self.responses.append(
            {
                "content": "controlled test detection, not real Rex",
                "finish_reason": "stop",
            }
        )
        return [
            {
                "phrase": phrases[0],
                "bbox": [0.1, 0.1, 0.5, 0.8],
                "raw_output": "controlled",
            }
        ]

    def close(self):
        pass


async def setup(c):
    row = (
        await c.post("/api/authoring/skills", json={"display_name": "图片验证测试"})
    ).json()
    saved = (
        await c.put(
            "/api/authoring/skills/" + row["skill_id"],
            json={"expected_revision": 1, "document": configured()},
        )
    ).json()
    compiled = (await c.post("/api/authoring/compile", json=saved["document"])).json()
    media = (
        await c.post(
            "/api/authoring/media", content=png(), headers={"Content-Type": "image/png"}
        )
    ).json()
    return (
        saved,
        media,
        {
            "skill_id": saved["skill_id"],
            "expected_revision": saved["revision"],
            "document_hash": compiled["document_hash"],
            "media_id": media["media_id"],
            "request_id": uuid4().hex,
        },
    )


async def settle(app):
    if app.state.image_runs.tasks:
        await asyncio.gather(*app.state.image_runs.tasks)


def test_upload_run_annotation_reopen_and_idempotency(tmp_path):
    async def scenario():
        app = create_app(
            tmp_path, model_connection=CONNECTION, detector_factory=ControlledDetector
        )
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as c:
            saved, media, payload = await setup(c)
            status = (await c.get("/api/authoring/vision")).json()
            assert status["configured"] and not status["connection_checked"]
            assert "test-secret" not in json.dumps(status)
            original = await c.get(f"/api/authoring/media/{media['media_id']}/image")
            assert Image.open(io.BytesIO(original.content)).size == (40, 30)
            response = await c.post("/api/authoring/image-runs", json=payload)
            assert response.status_code == 202, response.text
            run_id = response.json()["run_id"]
            await settle(app)
            run = (await c.get("/api/authoring/image-runs/" + run_id)).json()
            assert run["status"] == "succeeded", run.get("error")
            assert run["model_calls"] == 1 and run["elapsed_ms"] > 0
            assert len(run["results"][0]["items"]) == 1
            assert "test-secret" not in json.dumps(run)
            render = run["results"][0]["render_node_id"]
            annotation = await c.get(
                f"/api/authoring/image-runs/{run_id}/annotations/{render}"
            )
            assert annotation.status_code == 200
            assert annotation.headers["x-content-type-options"] == "nosniff"
            assert Image.open(io.BytesIO(annotation.content)).size == (40, 30)
            assert any(t["operator"] == "output.draw@1.0" for t in run["trace"])
            assert (await c.post("/api/authoring/image-runs", json=payload)).json()[
                "run_id"
            ] == run_id
            assert (await c.get("/api/authoring/image-runs/" + run_id)).json() == run
            assert (
                await c.post(
                    "/api/authoring/image-runs",
                    json={**payload, "document_hash": "a" * 64},
                )
            ).status_code == 409
            changed = deepcopy(saved["document"])
            changed["display_name"] = "后来修改的技能"
            await c.put(
                "/api/authoring/skills/" + saved["skill_id"],
                json={"expected_revision": saved["revision"], "document": changed},
            )
            assert (await c.get("/api/authoring/image-runs/" + run_id)).json() == run
            assert (await c.get("/api/authoring/skills/" + saved["skill_id"])).json()[
                "revision"
            ] == 3
            assert (
                await c.get(
                    "/api/authoring/image-runs", params={"skill_id": saved["skill_id"]}
                )
            ).json()[0]["run_id"] == run_id
        fresh = create_app(tmp_path, model_connection=ModelConnection())
        async with fresh.router.lifespan_context(fresh), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=fresh), base_url="http://127.0.0.1:6176"
        ) as c:
            assert (await c.get("/api/authoring/image-runs/" + run_id)).json() == run

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "case,status",
    [
        ("missing_model", 503),
        ("stale", 409),
        ("hash", 409),
        ("missing_media", 404),
        ("policy", 422),
        ("bad_id", 422),
    ],
)
def test_run_preconditions_do_not_call_detector(tmp_path, case, status):
    count_before = ControlledDetector.calls_total

    async def scenario():
        app = create_app(
            tmp_path,
            model_connection=(
                ModelConnection() if case == "missing_model" else CONNECTION
            ),
            detector_factory=ControlledDetector,
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as c:
            saved, _media, payload = await setup(c)
            if case == "stale":
                payload["expected_revision"] = 1
            if case == "hash":
                payload["document_hash"] = "f" * 64
            if case == "missing_media":
                payload["media_id"] = "media_" + "a" * 32
            if case == "bad_id":
                payload["media_id"] = "../../anything"
            if case == "policy":
                doc = saved["document"]
                doc["results"][0]["save_policy"] = "never"
                saved = (
                    await c.put(
                        "/api/authoring/skills/" + saved["skill_id"],
                        json={"expected_revision": 2, "document": doc},
                    )
                ).json()
                compiled = (await c.post("/api/authoring/compile", json=doc)).json()
                payload.update(
                    expected_revision=3, document_hash=compiled["document_hash"]
                )
            response = await c.post("/api/authoring/image-runs", json=payload)
            assert response.status_code == status, response.text
            assert not app.state.image_runs.tasks

    asyncio.run(scenario())
    assert ControlledDetector.calls_total == count_before


@pytest.mark.parametrize(
    "content,mime,status",
    [
        (b"<svg/>", "image/svg+xml", 415),
        (b"not an image", "image/png", 422),
        (b"", "image/png", 422),
        (b"x" * (10 * 1024 * 1024 + 1), "image/png", 413),
    ],
    ids=["svg", "corrupt", "empty", "over_10mb"],
)
def test_upload_rejects_untrusted_content(tmp_path, content, mime, status):
    async def scenario():
        app = create_app(tmp_path, model_connection=ModelConnection())
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as c:
            assert (
                await c.post(
                    "/api/authoring/media",
                    content=content,
                    headers={"Content-Type": mime},
                )
            ).status_code == status
            assert list(tmp_path.glob("media/*")) == []

    asyncio.run(scenario())


def test_oversized_animated_and_traversal_images(tmp_path):
    store = ImageStorage(tmp_path)
    with pytest.raises(ImageInputError, match="800万"):
        store.upload(png(4001, 2000))
    stream = io.BytesIO()
    Image.new("RGB", (2, 2), "white").save(
        stream,
        format="PNG",
        save_all=True,
        append_images=[Image.new("RGB", (2, 2), "black")],
    )
    with pytest.raises(ImageInputError, match="静态"):
        store.upload(stream.getvalue())
    with pytest.raises(FileNotFoundError):
        opaque_path(tmp_path, "../path", "media")
    media = store.upload(png())
    store.image_path(media["media_id"]).write_bytes(b"corrupt")
    with pytest.raises(ImageInputError, match="校验"):
        store.verify(media["media_id"])


@pytest.mark.parametrize(
    "raw,finish",
    [
        (
            "<|object_ref_start|>chair<|object_ref_end|><|box_start|><1><2><4><6>",
            "stop",
        ),
        ("[]", "length"),
        ("some prose", "stop"),
        (None, "stop"),
        ("x" * 100001, "stop"),
        (
            "<|object_ref_start|>chair<|object_ref_end|><|box_start|><1><2><1><6><|box_end|>",
            "stop",
        ),
    ],
    ids=[
        "incomplete_box",
        "truncated",
        "prose",
        "missing",
        "oversized_response",
        "zero_area",
    ],
)
def test_invalid_model_response_is_not_zero_detection(raw, finish):
    adapter = RecordingRex.__new__(RecordingRex)
    adapter.responses = []
    with pytest.raises(ModelProtocolError):
        adapter.observe(raw, finish)


def test_explicit_empty_protocol_and_bad_url():
    adapter = RecordingRex.__new__(RecordingRex)
    adapter.responses = []
    adapter.observe("[]", "stop")
    assert adapter.responses[0]["content"] == "[]"
    assert not ModelConnection("http://[", "x").configured
    assert not ModelConnection("http://user:password@localhost/v1", "x").configured
    assert not ModelConnection("http://localhost/v1?secret=hidden", "x").configured


def test_failure_journal_sanitizes_secrets_and_never_has_partial_success(tmp_path):
    class Failed(ControlledDetector):
        def detect(self, *args, **kwargs):
            self.calls += 1
            raise ModelProtocolError("test-secret-not-for-output /private/path")

    async def scenario():
        app = create_app(tmp_path, model_connection=CONNECTION, detector_factory=Failed)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as c:
            _saved, _media, payload = await setup(c)
            row = (await c.post("/api/authoring/image-runs", json=payload)).json()
            await settle(app)
            result = (await c.get("/api/authoring/image-runs/" + row["run_id"])).json()
            assert result["status"] == "failed" and result["results"] == []
            assert (
                result["error"]["code"] == "model_protocol"
                and result["model_calls"] == 1
            )
            assert result["trace"][-1]["status"] == "failed"
            assert "test-secret" not in json.dumps(
                result
            ) and "/private/path" not in json.dumps(result)

    asyncio.run(scenario())


def test_concurrency_and_restart_never_resume_model(tmp_path):
    gate = threading.Event()

    class Slow(ControlledDetector):
        def detect(self, *args, **kwargs):
            gate.wait(5)
            return super().detect(*args, **kwargs)

    async def scenario():
        app = create_app(tmp_path, model_connection=CONNECTION, detector_factory=Slow)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as c:
            _saved, _media, payload = await setup(c)
            first = (await c.post("/api/authoring/image-runs", json=payload)).json()
            second = await c.post(
                "/api/authoring/image-runs", json={**payload, "request_id": uuid4().hex}
            )
            assert second.status_code == 409
            gate.set()
            await settle(app)
            run_id = first["run_id"]
            directory = app.state.image_runs.path(run_id)
            row = app.state.image_runs.read(run_id)
            row["status"] = "running"
            write_json(directory / "run.json", row)
            app.state.image_runs.recover()
            recovered = app.state.image_runs.read(run_id)
            assert recovered["status"] == "interrupted"
            assert recovered["model_calls"] == 1

    try:
        asyncio.run(scenario())
    finally:
        gate.set()
