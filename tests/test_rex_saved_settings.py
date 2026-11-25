"""Saved decoding settings reach the actual adapter and immutable run snapshot.

Controlled detections exercise the real compilation/execution chain, not Rex accuracy.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from PIL import Image

from backend.app import create_app
from backend.authoring.schema import AuthoringDraft
from backend.images.model import RecordingRex, request_settings_for_spec
from clients.rex_client import rex_decoding_settings
from tests.test_authoring_api import configured
from tests.test_authoring_compilation import compile_document
from tests.test_image_validation import CONNECTION, png
from tests.test_video_validation import video_bytes


def test_compiled_decoding_settings_are_explicit_and_change_the_effective_plan():
    original = configured()
    default = compile_document(original)
    changed = {**original, "execution_settings": {"repetition_penalty": 1.15}}
    updated = compile_document(changed)
    assert default.artifact and updated.artifact
    before, after = default.artifact, updated.artifact
    assert before.document_hash != after.document_hash
    assert before.plan_hash != after.plan_hash
    nodes = [node for node in after.spec.nodes if node.op == "rex.ground@1.1"]
    assert len(nodes) == 1
    assert nodes[0].params["repetition_penalty"] == 1.15
    assert [item["label"] for item in nodes[0].params["targets"]] == ["sofa", "chair"]
    assert request_settings_for_spec(after.spec) == rex_decoding_settings(1.15)
    assert request_settings_for_spec(before.spec) == rex_decoding_settings(1.05)
    assert AuthoringDraft.model_validate_json(after.draft_snapshot.model_dump_json()) == after.draft_snapshot


def test_recording_adapter_forwards_explicit_decoding_setting_without_retry():
    calls = []
    adapter = RecordingRex.__new__(RecordingRex)
    adapter.calls, adapter.responses = 0, []

    def detect(image, phrases, **kwargs):
        calls.append((phrases, kwargs))
        return []

    adapter.gateway = SimpleNamespace(detect=detect)
    assert adapter.detect(Image.new("RGB", (8, 8)), ["vehicle", "object"], repetition_penalty=1.2) == []
    assert calls == [(["vehicle", "object"], {"query_prompt": None, "repetition_penalty": 1.2})]
    assert adapter.calls == 1


@pytest.mark.parametrize("media_kind", ["image", "video"])
def test_save_reload_execute_journals_exact_nondefault_request_settings(tmp_path, media_kind):
    captured = []

    class Controlled:
        def __init__(self, connection):
            self.calls, self.responses = 0, []

        def detect(self, image, phrases, *, query_prompt=None, repetition_penalty=1.05):
            self.calls += 1
            captured.append((list(phrases), repetition_penalty))
            self.responses.append({"content": "controlled test evidence", "finish_reason": "stop"})
            return [{"phrase": phrase, "bbox": [0.1, 0.2, 0.5, 0.8]} for phrase in phrases]

        def close(self):
            pass

    async def scenario():
        app = create_app(tmp_path / "server", model_connection=CONNECTION, detector_factory=Controlled)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            row = (await client.post("/api/authoring/skills", json={"display_name": "显式防重复设置"})).json()
            document = configured()
            document["media_requirement"] = media_kind
            document["branches"][0]["media_type"] = media_kind
            document["execution_settings"] = {"repetition_penalty": 1.15, "max_side": 256, "sample_fps": 1, "max_video_seconds": 2, "max_frames": 2}
            url = f"/api/authoring/skills/{row['skill_id']}"
            response = await client.put(url, json={"expected_revision": 1, "document": document})
            assert response.status_code == 200, response.text
            saved = response.json()
            assert (await client.get(url)).json() == saved
            compiled = (await client.post("/api/authoring/compile", json=saved["document"])).json()
            assert compiled["status"] == "compiled", compiled
            if media_kind == "video":
                media = (await client.post("/api/authoring/video-media", content=video_bytes(tmp_path), headers={"Content-Type": "video/x-msvideo"})).json()
                media_ref = {"video_id": media["video_id"]}
                service = app.state.video_runs
                resource = "video-runs"
            else:
                media = (await client.post("/api/authoring/media", content=png(), headers={"Content-Type": "image/png"})).json()
                media_ref = {"media_id": media["media_id"]}
                service = app.state.image_runs
                resource = "image-runs"
            payload = {"skill_id": saved["skill_id"], "expected_revision": saved["revision"], "document_hash": compiled["document_hash"], "request_id": uuid4().hex, **media_ref}
            response = await client.post(f"/api/authoring/{resource}", json=payload)
            assert response.status_code == 202, response.text
            started = response.json()
            assert started["model"]["request_settings"] == rex_decoding_settings(1.15)
            await asyncio.gather(*service.tasks)
            run_url = f"/api/authoring/{resource}/{started['run_id']}"
            finished = (await client.get(run_url)).json()
            assert finished["status"] == "succeeded", finished["error"]
            assert finished["model"]["prompt_protocol"] == "rex-detection-native.2"
            assert finished["model"]["request_settings"] == rex_decoding_settings(1.15)
            assert finished["model_calls"] == (2 if media_kind == "video" else 1)
            assert captured == [(["sofa", "chair"], 1.15)] * finished["model_calls"]
            assert (await client.get(run_url)).json() == finished
            assert len(captured) == finished["model_calls"]
    asyncio.run(scenario())
