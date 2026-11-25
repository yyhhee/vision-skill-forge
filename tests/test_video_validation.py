"""Real file decoding/execution/storage with controlled detector responses, not model accuracy."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import cv2
import httpx
import numpy as np
import pytest
from fastapi import FastAPI

from backend.authoring.compilation import CompilationArtifact, fingerprint
from backend.authoring.schema import AuthoringDraft
from backend.authoring.store import DraftStore
from backend.images.model import ModelConnection
from backend.images.service import ImageRuns, RunBlocked
from backend.images.storage import write_json
from backend.videos.routes import video_routes
from backend.videos.service import StartVideoRun, VideoRuns, sampling_contract
from backend.videos.storage import VideoInputError, VideoStorage
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry
from core.schema import SkillInput, SkillNode, VisualSkillSpec


def video_bytes(tmp_path: Path, *, frames=20, fps=5) -> bytes:
    path = tmp_path / (uuid4().hex + ".avi")
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), fps, (64, 48))
    assert writer.isOpened()
    for index in range(frames):
        image = np.full((48, 64, 3), (index * 10) % 255, dtype=np.uint8)
        cv2.rectangle(image, (4 + index % 8, 8), (28, 38), (50, 180, 40), -1)
        writer.write(image)
    writer.release()
    return path.read_bytes()


def draft() -> AuthoringDraft:
    return AuthoringDraft.model_validate(
        {
            "display_name": "视频闭环",
            "media_requirement": "video",
            "branches": [
                {
                    "key": "b",
                    "name": "目标分支",
                    "media_type": "video",
                    "conditions": [
                        {
                            "key": "detect",
                            "name": "目标",
                            "capability_id": "target.detect",
                            "parameters": {"targets": ["small object", "large object"]},
                        }
                    ],
                }
            ],
            "results": [
                {
                    "key": "out",
                    "name": "目标列表",
                    "source_ref": "branch:b",
                    "result_kind": "entities",
                }
            ],
        }
    )


def artifact(document: AuthoringDraft) -> CompilationArtifact:
    nodes = [
        SkillNode(id="step_1", op="media.video@1.0", inputs={"media": "$input"}),
        SkillNode(
            id="step_2",
            op="video.sample@1.1",
            inputs={"video": "$step_1"},
            params={
                "mode": "fps",
                "fps": 1,
                "start_seconds": 0,
                "end_seconds": 2,
                "max_frames": 4,
            },
        ),
        SkillNode(
            id="step_3",
            op="image.resize@1.1",
            inputs={"frames": "$step_2"},
            params={"mode": "long_side", "long_side": 256},
        ),
        SkillNode(
            id="step_4",
            op="rex.ground@1.1",
            inputs={"frames": "$step_3"},
            params={
                "targets": [
                    {"label": label, "phrases": [label]}
                    for label in ("small object", "large object")
                ]
            },
        ),
        SkillNode(
            id="step_5",
            op="objects.deduplicate@1.0",
            inputs={"objects": "$step_4"},
            params={
                "metric": "instance",
                "threshold": 0.45,
                "keep": "best_localization",
            },
        ),
        SkillNode(
            id="step_6",
            op="output.draw@1.0",
            inputs={"frames": "$step_2", "objects": "$step_5"},
        ),
    ]
    return CompilationArtifact(
        document_hash=fingerprint(document.model_dump(mode="json")),
        registry_hash="a" * 64,
        plan_hash="b" * 64,
        spec=VisualSkillSpec(
            version="0.1",
            name="video_test",
            display_name="视频闭环",
            source_type="manual",
            input=SkillInput(accept=["video"]),
            nodes=nodes,
            outputs={"objects": "$step_5", "media": "$step_6"},
        ),
        source_nodes={"branch:b": "step_5"},
        node_sources={},
        output_bindings=[
            {
                "key": "out",
                "name": "目标列表",
                "source_ref": "branch:b",
                "result_kind": "entities",
                "node_id": "step_5",
                "render_node_id": "step_6",
            }
        ],
        draft_snapshot=document,
    )


class ControlledFactory:
    def __init__(self):
        self.instances = []

    def __call__(self, connection):
        inner = SimpleNamespace(calls=0, responses=[], requests=[])

        def detect(image, phrases, *, query_prompt=None):
            inner.calls += 1
            inner.requests.append((image.size, list(phrases), query_prompt))
            inner.responses.append(
                {
                    "content": "controlled detector evidence, not real Rex",
                    "finish_reason": "stop",
                }
            )
            return [
                {"phrase": phrase, "bbox": [0.1, 0.2, 0.5, 0.8]} for phrase in phrases
            ]

        inner.detect, inner.close = detect, lambda: None
        self.instances.append(inner)
        return inner


def make_service(tmp_path, factory=None, image_runs=None):
    registry = build_default_registry()
    catalog = build_business_capability_registry(registry)
    store = DraftStore(tmp_path / "server")
    factory = factory or ControlledFactory()
    compiler = lambda document, *args, media_kind=None: SimpleNamespace(
        artifact=artifact(document)
    )
    return VideoRuns(
        tmp_path / "server",
        store,
        registry,
        catalog,
        ModelConnection(
            "http://localhost:8000/v1", "controlled", "never-echo-this-key"
        ),
        factory,
        image_runs=image_runs,
        compiler=compiler,
    ), factory


def test_storage_decodes_first_frame_and_preserves_video_identity(tmp_path):
    storage = VideoStorage(tmp_path / "media")
    content = video_bytes(tmp_path)
    media = storage.upload(content)
    assert media["fps"] == 5 and media["frame_count"] == 20
    assert media["duration"] == 4 and media["width"] == 64 and media["height"] == 48
    assert media["preview_frame_index"] == 0
    assert storage.verify(media["video_id"]) == media
    assert storage.preview_path(media["video_id"]).is_file()
    assert storage.original_path(media["video_id"]).read_bytes() == content
    storage.original_path(media["video_id"]).write_bytes(content[:-1] + b"x")
    with pytest.raises(VideoInputError, match="校验"):
        storage.verify(media["video_id"])


def test_invalid_video_and_path_never_become_valid_media(tmp_path):
    storage = VideoStorage(tmp_path)
    with pytest.raises(VideoInputError):
        storage.upload(b"not a video")
    for value in ("../file", "video_bad", "media_" + "a" * 32):
        with pytest.raises(FileNotFoundError):
            storage.preview_path(value)


def test_swapped_preview_metadata_is_not_accepted_as_the_same_video(tmp_path):
    storage = VideoStorage(tmp_path / "media")
    first = storage.upload(video_bytes(tmp_path))
    second = storage.upload(video_bytes(tmp_path, frames=5))
    # Same first frame is deliberately acceptable, but swapping to a different
    # verified image with identical dimensions is not.
    from PIL import Image
    import io

    pixels = io.BytesIO()
    Image.new("RGB", (64, 48), "red").save(pixels, format="PNG")
    other = storage.images.upload(pixels.getvalue())
    first["preview_image"] = {**other, "name": "wrong.png"}
    write_json(storage.directory(first["video_id"]) / "video.json", first)
    with pytest.raises(VideoInputError, match="首帧"):
        storage.verify(first["video_id"])
    assert storage.verify(second["video_id"])["frame_count"] == 5


@pytest.mark.parametrize(
    "patch",
    [
        {"max_frames": None},
        {"end_seconds": None},
        {"fps": 11},
        {"start_seconds": 4},
        {"mode": "interval"},
    ],
)
def test_unbounded_or_unsupported_sampling_is_blocked_before_model(tmp_path, patch):
    plan = artifact(draft())
    plan.spec.nodes[1].params.update(patch)
    media = VideoStorage(tmp_path / "media").upload(video_bytes(tmp_path))
    with pytest.raises(RunBlocked, match="抽帧"):
        sampling_contract(plan, media)


def test_sampling_contract_reports_actual_frame_indices_and_cost_limits(tmp_path):
    media = VideoStorage(tmp_path / "media").upload(video_bytes(tmp_path))
    result = sampling_contract(artifact(draft()), media)
    assert result["expected_frame_indices"] == [0, 5]
    assert result["estimated_max_model_calls"] == 2
    media["width"], media["height"] = 8001, 8000
    with pytest.raises(RunBlocked, match="像素"):
        sampling_contract(artifact(draft()), media)


def test_excessive_tiling_cost_is_blocked_instead_of_truncated(tmp_path):
    media = VideoStorage(tmp_path / "media").upload(video_bytes(tmp_path))
    plan = artifact(draft())
    plan.spec.nodes[1].params.update(fps=10, end_seconds=4, max_frames=20)
    plan.spec.nodes.insert(
        3,
        SkillNode(
            id="step_7",
            op="image.tile@1.1",
            inputs={"frames": "$step_3"},
            params={
                "tile_width": 128,
                "tile_height": 128,
                "overlap_x": 0.8,
                "overlap_y": 0.8,
                "include_full_frame": True,
            },
        ),
    )
    next(node for node in plan.spec.nodes if node.id == "step_4").inputs["frames"] = (
        "$step_7"
    )
    with pytest.raises(RunBlocked, match="300次"):
        sampling_contract(plan, media)


def test_whole_video_graph_executes_once_with_timestamps_annotations_and_idempotency(
    tmp_path,
):
    async def scenario():
        service, factory = make_service(tmp_path)
        saved = await service.store.create(draft())
        media = service.videos.upload(video_bytes(tmp_path))
        request = StartVideoRun(
            skill_id=saved["skill_id"],
            expected_revision=1,
            document_hash=fingerprint(saved["document"]),
            video_id=media["video_id"],
            request_id=uuid4().hex,
        )
        queued = await service.start(request)
        await asyncio.gather(*service.tasks)
        row = service.read(queued["run_id"])
        assert row["status"] == "succeeded", row
        assert row["model_calls"] == 2
        assert len(row["results"][0]["items"]) == 4
        assert row["sampled_timeline"] == [
            {"frame_index": 0, "timestamp": 0},
            {"frame_index": 5, "timestamp": 1},
        ]
        assert (
            factory.instances[0].requests
            == [((256, 192), ["small object", "large object"], None)] * 2
        )
        assert all(
            item["bbox"] == [0.1, 0.2, 0.5, 0.8] for item in row["results"][0]["items"]
        )
        video_path, content_type = service.artifact_path(row["run_id"], "step_6")
        assert video_path.is_file() and content_type == "video/mp4"
        assert service.artifact_path(row["run_id"], "step_6", True)[0].is_file()
        capture = cv2.VideoCapture(str(video_path))
        assert capture.get(cv2.CAP_PROP_FRAME_COUNT) == 2
        assert capture.get(cv2.CAP_PROP_FRAME_WIDTH) == 64
        capture.release()
        before = deepcopy(row)
        assert await service.start(request) == before
        assert factory.instances[0].calls == 2
        assert service.read(row["run_id"]) == before
        assert "never-echo-this-key" not in str(before)

    asyncio.run(scenario())


def test_stale_version_and_shared_image_run_block_without_model(tmp_path):
    async def scenario():
        registry = build_default_registry()
        catalog = build_business_capability_registry(registry)
        images = ImageRuns(
            tmp_path / "server",
            DraftStore(tmp_path / "server"),
            registry,
            catalog,
            ModelConnection(),
        )
        service, factory = make_service(tmp_path, image_runs=images)
        saved = await service.store.create(draft())
        media = service.videos.upload(video_bytes(tmp_path))
        request = StartVideoRun(
            skill_id=saved["skill_id"],
            expected_revision=2,
            document_hash=fingerprint(saved["document"]),
            video_id=media["video_id"],
            request_id=uuid4().hex,
        )
        with pytest.raises(RunBlocked, match="保存版本"):
            await service.start(request)
        images.active = True
        with pytest.raises(RunBlocked, match="正在处理"):
            await service.start(request.model_copy(update={"expected_revision": 1}))
        assert factory.instances == [] and service.list() == []

    asyncio.run(scenario())


def test_api_invalid_upload_preview_history_and_artifact_allowlist(tmp_path):
    async def scenario():
        service, factory = make_service(tmp_path)
        app = FastAPI()
        app.include_router(video_routes(service))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
        ) as client:
            assert (
                await client.post(
                    "/api/authoring/video-media",
                    content=b"bad",
                    headers={"Content-Type": "application/json"},
                )
            ).status_code == 415
            assert (
                await client.post(
                    "/api/authoring/video-media",
                    content=b"bad",
                    headers={"Content-Type": "video/mp4"},
                )
            ).status_code == 422
            source_bytes = video_bytes(tmp_path)
            response = await client.post(
                "/api/authoring/video-media",
                content=source_bytes,
                headers={"Content-Type": "video/x-msvideo"},
            )
            assert response.status_code == 201
            media = response.json()
            assert (
                await client.get(f"/api/authoring/video-media/{media['video_id']}")
            ).json() == media
            preview = await client.get(
                f"/api/authoring/video-media/{media['video_id']}/preview"
            )
            assert (
                preview.status_code == 200
                and preview.headers["content-type"] == "image/png"
            )
            original = await client.get(
                f"/api/authoring/video-media/{media['video_id']}/video"
            )
            assert original.status_code == 200
            assert original.headers["content-type"] == "video/x-msvideo"
            assert original.content == source_bytes
            ranged = await client.get(
                f"/api/authoring/video-media/{media['video_id']}/video",
                headers={"Range": "bytes=0-63"},
            )
            assert ranged.status_code == 206 and ranged.content == source_bytes[:64]
            assert (
                await client.get(
                    "/api/authoring/video-media/video_" + "a" * 32 + "/video"
                )
            ).status_code == 404
            assert (await client.get("/api/authoring/video-runs")).json() == []
            assert (
                await client.get(
                    "/api/authoring/video-runs/run_" + "a" * 32 + "/artifacts/step_6"
                )
            ).status_code == 404
            assert factory.instances == []

    asyncio.run(scenario())


def test_actual_mp4v_fallback_is_transcoded_to_h264_without_replacing_raw(tmp_path):
    from backend.videos.service import _browser_video, _video_codec

    raw = tmp_path / "step_6.mp4"
    writer = cv2.VideoWriter(str(raw), cv2.VideoWriter_fourcc(*"mp4v"), 2, (64, 48))
    assert writer.isOpened()
    writer.write(np.full((48, 64, 3), 140, dtype=np.uint8))
    writer.release()
    original = raw.read_bytes()
    browser = _browser_video(raw)
    assert browser.name == "step_6.browser.mp4"
    assert _video_codec(browser) in {"avc1", "h264"}
    assert raw.read_bytes() == original


def test_missing_encoder_is_explicit_failure_not_a_fake_playable_artifact(
    tmp_path, monkeypatch
):
    import backend.videos.service as module

    raw = tmp_path / "step_6.mp4"
    writer = cv2.VideoWriter(str(raw), cv2.VideoWriter_fourcc(*"mp4v"), 2, (64, 48))
    writer.write(np.full((48, 64, 3), 100, dtype=np.uint8))
    writer.release()
    monkeypatch.setattr(module, "_ffmpeg_executable", lambda: None)
    with pytest.raises(module.VideoEncodingError):
        module._browser_video(raw)
    assert raw.is_file() and not raw.with_name("step_6.browser.mp4").exists()


def test_failed_model_is_sanitized_and_recover_does_not_repeat_calls(tmp_path):
    async def scenario():
        factory = ControlledFactory()
        original_call = factory.__call__

        def fail(connection):
            inner = original_call(connection)

            def detect(*args, **kwargs):
                inner.calls += 1
                raise ValueError("never-echo-this-key https://secret.invalid/private")

            inner.detect = detect
            return inner

        service, _ = make_service(tmp_path, factory=fail)
        saved = await service.store.create(draft())
        media = service.videos.upload(video_bytes(tmp_path))
        payload = StartVideoRun(
            skill_id=saved["skill_id"],
            expected_revision=1,
            document_hash=fingerprint(saved["document"]),
            video_id=media["video_id"],
            request_id=uuid4().hex,
        )
        row = await service.start(payload)
        await asyncio.gather(*service.tasks)
        failed = service.read(row["run_id"])
        assert failed["status"] == "failed" and failed["results"] == []
        assert failed["error"]["code"] == "model_connection"
        assert "never-echo-this-key" not in str(failed)
        assert "secret.invalid" not in str(failed)
        failed["status"] = "running"
        write_json(service.path(row["run_id"]) / "run.json", failed)
        service.recover()
        interrupted = service.read(row["run_id"])
        assert interrupted["status"] == "interrupted"
        assert factory.instances[0].calls == 1
        assert await service.start(payload) == interrupted
        assert factory.instances[0].calls == 1

    asyncio.run(scenario())


def test_scene_requires_exact_video_and_actual_first_frame(tmp_path):
    from backend.authoring.schema import (
        AuthoringScene,
        SceneImageReference,
        SceneVideoReference,
    )

    storage = VideoStorage(tmp_path / "media")
    media = storage.upload(video_bytes(tmp_path))
    document = draft()
    document.scene_profiles = [
        AuthoringScene.model_validate(
            {
                "scene_profile_id": "site",
                "display_name": "检查场景",
                "media_fingerprint": media["preview_image"]["sha256"],
                "source_image": {
                    key: media["preview_image"][key]
                    for key in SceneImageReference.model_fields
                },
                "source_video": {
                    key: media[key] for key in SceneVideoReference.model_fields
                },
                "collections": [
                    {
                        "requirement_id": "roi",
                        "completed": True,
                        "items": [
                            {
                                "resource_id": "r1",
                                "resource_type": "region",
                                "display_name": "区域",
                                "semantic_role": "inspection",
                                "geometry": {"points": [[0, 0], [1, 0], [1, 1]]},
                            }
                        ],
                    }
                ],
            }
        )
    ]
    plan = artifact(document)
    VideoRuns._check_scene(plan, media)
    wrong = {**media, "sha256": "a" * 64}
    with pytest.raises(RunBlocked, match="原视频"):
        VideoRuns._check_scene(plan, wrong)
    wrong_preview = {
        **media,
        "preview_image": {**media["preview_image"], "sha256": "b" * 64},
    }
    with pytest.raises(RunBlocked, match="首帧"):
        VideoRuns._check_scene(plan, wrong_preview)


def test_incomplete_decoder_frames_fail_before_any_detector_request(
    tmp_path, monkeypatch
):
    import backend.videos.service as module

    real = module.build_default_implementations

    def implementations():
        result = real()
        sample = result["video.sample@1.1"]

        def broken(*args):
            frames = sample(*args)
            frames.items = frames.items[:1]
            return frames

        result["video.sample@1.1"] = broken
        return result

    monkeypatch.setattr(module, "build_default_implementations", implementations)

    async def scenario():
        service, factory = make_service(tmp_path)
        saved = await service.store.create(draft())
        media = service.videos.upload(video_bytes(tmp_path))
        payload = StartVideoRun(
            skill_id=saved["skill_id"],
            expected_revision=1,
            document_hash=fingerprint(saved["document"]),
            video_id=media["video_id"],
            request_id=uuid4().hex,
        )
        row = await service.start(payload)
        await asyncio.gather(*service.tasks)
        failed = service.read(row["run_id"])
        assert (
            failed["status"] == "failed" and failed["error"]["code"] == "video_decode"
        )
        assert failed["model_calls"] == 0 and failed["results"] == []
        assert factory.instances[0].calls == 0

    asyncio.run(scenario())


def test_real_authoring_api_compiles_video_and_runs_saved_plan(tmp_path):
    from backend.app import create_app

    async def scenario():
        factory = ControlledFactory()
        app = create_app(
            tmp_path / "integrated",
            model_connection=ModelConnection("http://localhost:8000/v1", "controlled"),
            detector_factory=factory,
        )
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
            ) as client,
        ):
            document = draft().model_dump(mode="json")
            document["execution_settings"].update(
                max_side=256, max_video_seconds=2, max_frames=4
            )
            created = await client.post(
                "/api/authoring/skills/from-draft",
                json={"creation_id": uuid4().hex, "document": document},
            )
            assert created.status_code == 201, created.text
            saved = created.json()
            checked = (
                await client.post("/api/authoring/compile", json=saved["document"])
            ).json()
            assert checked["status"] == "compiled", checked
            assert (
                sum(
                    node["op"].startswith("rex.ground@")
                    for node in checked["artifact"]["spec"]["nodes"]
                )
                == 1
            )
            media = (
                await client.post(
                    "/api/authoring/video-media",
                    content=video_bytes(tmp_path),
                    headers={"Content-Type": "video/x-msvideo"},
                )
            ).json()
            started = await client.post(
                "/api/authoring/video-runs",
                json={
                    "skill_id": saved["skill_id"],
                    "expected_revision": saved["revision"],
                    "document_hash": checked["document_hash"],
                    "video_id": media["video_id"],
                    "request_id": uuid4().hex,
                },
            )
            assert started.status_code == 202, started.text
            await asyncio.gather(*app.state.video_runs.tasks)
            row = (
                await client.get(
                    "/api/authoring/video-runs/" + started.json()["run_id"]
                )
            ).json()
            assert row["status"] == "succeeded", row
            assert row["model_calls"] == 2
            assert row["results"][0]["browser_codec"] == "h264"
            rendered = await client.get(
                f"/api/authoring/video-runs/{row['run_id']}/artifacts/{row['results'][0]['render_node_id']}"
            )
            assert (
                rendered.status_code == 200
                and rendered.headers["content-type"] == "video/mp4"
            )
            assert (
                await client.get("/api/authoring/skills/" + saved["skill_id"])
            ).json()["document"] == saved["document"]

    asyncio.run(scenario())


def test_real_video_plan_qualifies_global_duration_from_actual_sample_times(tmp_path):
    """Controlled responses prove temporal graph wiring, not visual accuracy."""
    from backend.app import create_app

    async def scenario():
        factory = ControlledFactory()

        def first_two_frames(connection):
            inner = factory(connection)
            detect = inner.detect

            def intermittent(image, phrases, *, query_prompt=None):
                if inner.calls < 2:
                    return detect(image, phrases, query_prompt=query_prompt)
                inner.calls += 1
                inner.requests.append((image.size, list(phrases), query_prompt))
                inner.responses.append(
                    {"content": "controlled absence", "finish_reason": "stop"}
                )
                return []

            inner.detect = intermittent
            return inner

        app = create_app(
            tmp_path / "timed",
            model_connection=ModelConnection("http://localhost:8000/v1", "controlled"),
            detector_factory=first_two_frames,
        )
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
            ) as client,
        ):
            document = draft().model_dump(mode="json")
            document["execution_settings"].update(
                max_side=256, max_video_seconds=3, max_frames=4
            )
            document["branches"][0]["time"].update(
                mode="continuous", duration_seconds=1, identity_scope="global"
            )
            document["final_decision"] = {
                "name": "连续出现事件",
                "decision_type": "event_decision",
                "combination": "AND",
                "source_refs": ["branch:b"],
            }
            document["results"] = [
                {
                    "key": "event",
                    "name": "事件结果",
                    "source_ref": "final:primary",
                    "result_kind": "events",
                }
            ]
            created = await client.post(
                "/api/authoring/skills/from-draft",
                json={"creation_id": uuid4().hex, "document": document},
            )
            assert created.status_code == 201, created.text
            saved = created.json()
            checked = (
                await client.post("/api/authoring/compile", json=saved["document"])
            ).json()
            assert checked["status"] == "compiled", checked
            media = (
                await client.post(
                    "/api/authoring/video-media",
                    content=video_bytes(tmp_path),
                    headers={"Content-Type": "video/x-msvideo"},
                )
            ).json()
            started = await client.post(
                "/api/authoring/video-runs",
                json={
                    "skill_id": saved["skill_id"],
                    "expected_revision": saved["revision"],
                    "document_hash": checked["document_hash"],
                    "video_id": media["video_id"],
                    "request_id": uuid4().hex,
                },
            )
            assert started.status_code == 202, started.text
            await asyncio.gather(*app.state.video_runs.tasks)
            row = (
                await client.get(
                    "/api/authoring/video-runs/" + started.json()["run_id"]
                )
            ).json()
            assert row["status"] == "succeeded", row
            assert row["model_calls"] == 3
            assert [point["timestamp"] for point in row["sampled_timeline"]] == [
                0,
                1,
                2,
            ]
            assert len(row["results"][0]["items"]) == 1
            event = row["results"][0]["items"][0]
            assert event["label"] == "连续出现事件"
            assert event["start_time"] == 1 and event["end_time"] == 1
            assert event["metadata"]["qualification_start_time"] == 0
            assert event["metadata"]["trigger_time"] == 1
            assert len(factory.instances[0].requests) == 3
            assert all(
                request[1] == ["small object", "large object"]
                for request in factory.instances[0].requests
            )

    asyncio.run(scenario())


def test_real_video_region_plan_rejects_another_video_before_model_and_reuses_original(
    tmp_path,
):
    from backend.app import create_app
    from backend.authoring.schema import SceneImageReference, SceneVideoReference

    async def scenario():
        factory = ControlledFactory()
        app = create_app(
            tmp_path / "bound",
            model_connection=ModelConnection("http://localhost:8000/v1", "controlled"),
            detector_factory=factory,
        )
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:6176"
            ) as client,
        ):
            media = (
                await client.post(
                    "/api/authoring/video-media",
                    content=video_bytes(tmp_path),
                    headers={"Content-Type": "video/x-msvideo"},
                )
            ).json()
            other = (
                await client.post(
                    "/api/authoring/video-media",
                    content=video_bytes(tmp_path, frames=15),
                    headers={"Content-Type": "video/x-msvideo"},
                )
            ).json()
            document = draft().model_dump(mode="json")
            document["execution_settings"].update(
                max_side=256, max_video_seconds=2, max_frames=4
            )
            document["resources"] = [
                {
                    "key": "roi",
                    "name": "检查区域",
                    "resource_type": "region",
                    "semantic_role": "inspection",
                    "media_types": ["video"],
                    "minimum_items": 1,
                }
            ]
            document["branches"][0]["conditions"].append(
                {
                    "key": "filter",
                    "name": "区域内目标",
                    "capability_id": "spatial.membership",
                    "parameters": {
                        "source": "condition:detect",
                        "scope": "resource:roi",
                        "membership": "center",
                        "inside": True,
                        "minimum_overlap": 10,
                    },
                }
            )
            document["results"][0]["source_ref"] = "condition:filter"
            document["active_scene_profile_id"] = "site"
            document["scene_profiles"] = [
                {
                    "scene_profile_id": "site",
                    "display_name": "场景",
                    "media_fingerprint": media["preview_image"]["sha256"],
                    "source_image": {
                        key: media["preview_image"][key]
                        for key in SceneImageReference.model_fields
                    },
                    "source_video": {
                        key: media[key] for key in SceneVideoReference.model_fields
                    },
                    "collections": [
                        {
                            "requirement_id": "roi",
                            "completed": True,
                            "items": [
                                {
                                    "resource_id": "r1",
                                    "resource_type": "region",
                                    "display_name": "检查区域",
                                    "semantic_role": "inspection",
                                    "geometry": {
                                        "coordinate_space": "normalized",
                                        "points": [[0, 0], [1, 0], [1, 1], [0, 1]],
                                        "source_width": 64,
                                        "source_height": 48,
                                    },
                                }
                            ],
                        }
                    ],
                }
            ]
            created = await client.post(
                "/api/authoring/skills/from-draft",
                json={"creation_id": uuid4().hex, "document": document},
            )
            assert created.status_code == 201, created.text
            saved = created.json()
            checked = (
                await client.post("/api/authoring/compile", json=saved["document"])
            ).json()
            assert checked["status"] == "compiled", checked
            bound = next(
                node
                for node in checked["artifact"]["spec"]["nodes"]
                if node["op"] == "media.video_bound@1.0"
            )
            assert bound["params"]["sha256"] == media["sha256"]
            payload = {
                "skill_id": saved["skill_id"],
                "expected_revision": saved["revision"],
                "document_hash": checked["document_hash"],
                "video_id": other["video_id"],
                "request_id": uuid4().hex,
            }
            denied = await client.post("/api/authoring/video-runs", json=payload)
            assert denied.status_code == 422, denied.text
            assert factory.instances == []
            started = await client.post(
                "/api/authoring/video-runs",
                json={
                    **payload,
                    "video_id": media["video_id"],
                    "request_id": uuid4().hex,
                },
            )
            assert started.status_code == 202, started.text
            await asyncio.gather(*app.state.video_runs.tasks)
            row = (
                await client.get(
                    "/api/authoring/video-runs/" + started.json()["run_id"]
                )
            ).json()
            assert row["status"] == "succeeded", row
            assert row["model_calls"] == 2
            assert len(row["results"][0]["items"]) == 4
            assert (
                await client.get("/api/authoring/skills/" + saved["skill_id"])
            ).json()["document"] == saved["document"]

    asyncio.run(scenario())
