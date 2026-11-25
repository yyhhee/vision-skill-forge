"""Real local capture/render/cache; controlled detections are not Rex acceptance."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
from uuid import uuid4

import httpx
import pytest
from PIL import Image

import backend.process_evidence as process
from backend.app import create_app
from backend.images.storage import write_json
from core.context import ConditionSet, TimedValue
from tests.test_authoring_api import configured
from tests.test_image_validation import CONNECTION, png
from tests.test_video_validation import video_bytes


class Detector:
    calls_total = 0

    def __init__(self, connection):
        self.calls = 0
        self.responses = []

    def detect(self, image, phrases, **kwargs):
        self.calls += 1
        Detector.calls_total += 1
        self.responses.append(
            {"content": "controlled evidence, not real Rex", "finish_reason": "stop"}
        )
        return [
            {
                "phrase": phrase,
                "bbox": [0.1 + index * 0.3, 0.1, 0.3 + index * 0.3, 0.8],
                "raw_output": "REPEATED_PROVIDER_PAYLOAD" * 1000,
            }
            for index, phrase in enumerate(phrases)
        ]

    def close(self):
        pass


async def saved_run(client, app, tmp_path, kind="image", *, tracks=False, count=False):
    document = configured()
    document["media_requirement"] = kind
    document["branches"][0]["media_type"] = kind
    document["execution_settings"] = {
        "max_side": 256,
        "max_video_seconds": 2,
        "max_frames": 2,
    }
    if tracks or count:
        document["branches"][0]["conditions"][0]["role"] = "support"
    if tracks:
        document["branches"][0]["conditions"].append(
            {
                "key": "tracks",
                "name": "建立轨迹",
                "capability_id": "motion.track",
                "parameters": {"source": "condition:detect"},
            }
        )
        document["results"][0].update(
            source_ref="condition:tracks", result_kind="tracks"
        )
    if count:
        document["branches"][0]["conditions"].append(
            {
                "key": "count",
                "name": "目标数量",
                "capability_id": "measure.count",
                "parameters": {
                    "source": "condition:detect",
                    "scope": "full_frame",
                    "group_by": "total",
                    "operator": ">=",
                    "threshold": 2,
                },
            }
        )
        document["results"][0].update(source_ref="condition:count", result_kind="count")
    created = (
        await client.post("/api/authoring/skills", json={"display_name": "过程验证"})
    ).json()
    response = await client.put(
        "/api/authoring/skills/" + created["skill_id"],
        json={"expected_revision": 1, "document": document},
    )
    assert response.status_code == 200, response.text
    saved = response.json()
    report = (
        await client.post("/api/authoring/compile", json=saved["document"])
    ).json()
    assert report["status"] == "compiled", report["issues"]
    assert report["artifact"]["process_bindings"]
    if kind == "video":
        response = await client.post(
            "/api/authoring/video-media",
            content=video_bytes(tmp_path, frames=10, fps=5),
            headers={"Content-Type": "video/x-msvideo"},
        )
        ref = {"video_id": response.json()["video_id"]}
        service = app.state.video_runs
    else:
        response = await client.post(
            "/api/authoring/media", content=png(), headers={"Content-Type": "image/png"}
        )
        ref = {"media_id": response.json()["media_id"]}
        service = app.state.image_runs
    payload = {
        "skill_id": saved["skill_id"],
        "expected_revision": saved["revision"],
        "document_hash": report["document_hash"],
        "request_id": uuid4().hex,
        **ref,
    }
    started = await client.post(f"/api/authoring/{kind}-runs", json=payload)
    assert started.status_code == 202, started.text
    await asyncio.gather(*service.tasks)
    endpoint = f"/api/authoring/{kind}-runs/{started.json()['run_id']}"
    run = (await client.get(endpoint)).json()
    assert run["status"] == "succeeded", run.get("error")
    return service, run, endpoint


@pytest.mark.parametrize("kind,tracks", [("image", False), ("video", True)])
def test_real_capture_and_explicit_render_are_cached_without_more_models_or_journal_changes(
    tmp_path, monkeypatch, kind, tracks
):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            service, run, endpoint = await saved_run(
                client, app, tmp_path, kind, tracks=tracks
            )
            calls = Detector.calls_total
            before = (service.path(run["run_id"]) / "run.json").read_bytes()
            prefix = endpoint + "/process-evidence"
            manifest = (await client.get(prefix)).json()
            assert manifest["status"] == "available"
            stage = next(
                stage
                for stage in manifest["stages"]
                if stage["value_type"] == ("TrackSet" if tracks else "ObjectSet")
            )
            assert stage["renderable"] and stage["record_count"] == 2
            assert stage["time"] is None or isinstance(stage["time"], dict)
            for file in (service.path(run["run_id"]) / "process-evidence").glob(
                "*.json"
            ):
                assert b"raw_output" not in file.read_bytes()
                assert b"REPEATED_PROVIDER_PAYLOAD" not in file.read_bytes()
            assert not (service.path(run["run_id"]) / "process-previews").exists()
            assert (await client.get(prefix)).json() == manifest
            real = process.build_default_implementations
            renders = []

            def implementations():
                registry = real()
                draw = registry["output.draw@1.1"]

                def counted(*args):
                    renders.append(True)
                    return draw(*args)

                registry["output.draw@1.1"] = counted
                return registry

            monkeypatch.setattr(
                process, "build_default_implementations", implementations
            )
            request = prefix + f"/{stage['stage_id']}/render"
            responses = await asyncio.gather(*(client.post(request) for _ in range(3)))
            assert all(response.status_code == 200 for response in responses), [
                r.text for r in responses
            ]
            rendered = responses[0].json()
            assert all(response.json() == rendered for response in responses)
            assert len(renders) == 1
            assert (
                rendered["process_only"] is True and rendered["models_called"] is False
            )
            media = await client.get(rendered["artifact_url"])
            assert media.status_code == 200
            assert (
                hashlib.sha256(media.content).hexdigest() == rendered["artifact_sha256"]
            )
            if kind == "image":
                assert Image.open(io.BytesIO(media.content)).size == (40, 30)
            else:
                assert media.headers["content-type"] == "video/mp4"
                assert (
                    await client.get(
                        rendered["artifact_url"], headers={"Range": "bytes=0-31"}
                    )
                ).status_code == 206
                assert (await client.get(rendered["poster_url"])).status_code == 200
            assert (await client.get(prefix)).json()["stages"][
                int(stage["stage_id"].split("_")[1])
            ]["render"] == rendered
            assert Detector.calls_total == calls
            assert (service.path(run["run_id"]) / "run.json").read_bytes() == before
            assert (await client.get(endpoint)).json() == run

    asyncio.run(scenario())


def test_count_and_boolean_snapshots_are_real_records_and_not_guessed_boxes(tmp_path):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            _, _, endpoint = await saved_run(client, app, tmp_path, count=True)
            manifest = (await client.get(endpoint + "/process-evidence")).json()
            count = next(
                stage for stage in manifest["stages"] if stage["result_kind"] == "count"
            )
            predicate = next(
                stage
                for stage in manifest["stages"]
                if stage["stage_type"] == "predicate"
            )
            assert [row["value"] for row in count["items"]] == [2]
            assert [row["value"] for row in predicate["items"]] == [True]
            assert "满足1条" in predicate["summary"]
            for stage in [count, predicate]:
                assert stage["renderable"] is False
                response = await client.post(
                    endpoint + f"/process-evidence/{stage['stage_id']}/render"
                )
                assert response.status_code == 409

    asyncio.run(scenario())


def test_legacy_read_is_unavailable_and_never_reconstructs_or_changes_the_run(tmp_path):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            service, run, endpoint = await saved_run(client, app, tmp_path)
            run.pop("process_evidence")
            path = service.path(run["run_id"]) / "run.json"
            write_json(path, run)
            before, calls = path.read_bytes(), Detector.calls_total
            manifest = (await client.get(endpoint + "/process-evidence")).json()
            assert manifest["status"] == "unavailable" and manifest["stages"] == []
            assert (
                await client.post(endpoint + "/process-evidence/stage_0/render")
            ).status_code == 409
            assert path.read_bytes() == before and Detector.calls_total == calls

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "tamper", ["snapshot", "cache-descriptor", "cached-media", "original-image"]
)
def test_tampering_is_rejected_without_touching_business_result_or_calling_models(
    tmp_path, tamper
):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            service, run, endpoint = await saved_run(client, app, tmp_path)
            directory = service.path(run["run_id"])
            manifest = (await client.get(endpoint + "/process-evidence")).json()
            stage = manifest["stages"][0]
            render = endpoint + f"/process-evidence/{stage['stage_id']}/render"
            if tamper.startswith("cache"):
                assert (await client.post(render)).status_code == 200
            if tamper == "snapshot":
                path = directory / "process-evidence" / (stage["stage_id"] + ".json")
                path.write_bytes(path.read_bytes() + b" ")
            elif tamper == "cache-descriptor":
                path = (
                    directory / "process-previews" / stage["stage_id"] / "render.json"
                )
                data = json.loads(path.read_text(encoding="utf-8"))
                data["render_descriptor"] = []
                write_json(path, data)
            elif tamper == "cached-media":
                (
                    directory / "process-previews" / stage["stage_id"] / "media.png"
                ).write_bytes(b"tampered")
            else:
                service.images.image_path(run["media"]["media_id"]).write_bytes(
                    b"tampered"
                )
            before, calls = (directory / "run.json").read_bytes(), Detector.calls_total
            response = await client.post(render)
            assert response.status_code == 409, response.text
            assert Detector.calls_total == calls
            assert (directory / "run.json").read_bytes() == before
            assert (await client.get(endpoint)).json()["results"] == run["results"]
            if tamper != "original-image":
                checked = (await client.get(endpoint + "/process-evidence")).json()
                assert checked["status"] == "partial"
                assert checked["stages"][0]["status"] == "unavailable"
                assert checked["stages"][1]["status"] == "recorded"

    asyncio.run(scenario())


def test_failed_render_is_sanitized_and_its_temporary_directory_is_cleaned(
    tmp_path, monkeypatch
):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            service, run, endpoint = await saved_run(client, app, tmp_path)
            real = process.build_default_implementations

            def broken():
                values = real()

                def fail(*args):
                    raise RuntimeError("provider-secret-not-for-client")

                values["output.draw@1.1"] = fail
                return values

            monkeypatch.setattr(process, "build_default_implementations", broken)
            calls = Detector.calls_total
            response = await client.post(endpoint + "/process-evidence/stage_0/render")
            assert (
                response.status_code == 409 and "provider-secret" not in response.text
            )
            assert (
                list((service.path(run["run_id"]) / "process-previews").glob(".work_*"))
                == []
            )
            assert Detector.calls_total == calls
            assert (await client.get(endpoint)).json() == run

    asyncio.run(scenario())


def test_capture_failure_does_not_discard_successful_business_results(
    tmp_path, monkeypatch
):
    def fail(*args):
        raise OSError("controlled capture failure")

    monkeypatch.setattr("backend.images.service.capture_process_evidence", fail)

    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            _, run, endpoint = await saved_run(client, app, tmp_path)
            assert len(run["results"][0]["items"]) == 2
            assert run["process_evidence"]["status"] == "unavailable"
            assert (await client.get(endpoint + "/process-evidence")).json()[
                "status"
            ] == "unavailable"

    asyncio.run(scenario())


def test_capture_limits_are_explicit_summary_only_and_raw_metadata_is_stripped(
    tmp_path, monkeypatch
):
    value = ConditionSet(
        [
            TimedValue(
                "same",
                0,
                True,
                0,
                {"raw_output": "REPEATED_PROVIDER_PAYLOAD" * 1000, "kept": 1},
            )
        ]
    )
    rows, _, _, _ = process._typed_rows(value, 100)
    assert rows[0]["metadata"] == {"kept": 1}
    monkeypatch.setattr(process, "MAX_STAGE_RECORDS", 1)

    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            service, run, endpoint = await saved_run(client, app, tmp_path)
            manifest = (await client.get(endpoint + "/process-evidence")).json()
            assert manifest["status"] == "partial"
            assert all(
                stage["status"] == "summary_only" and not stage["renderable"]
                for stage in manifest["stages"]
            )
            assert all(stage["record_count"] == 2 for stage in manifest["stages"])
            assert (
                list((service.path(run["run_id"]) / "process-evidence").glob("*.json"))
                == []
            )

    asyncio.run(scenario())


def test_render_budget_and_unknown_stage_are_checked_before_drawing(
    tmp_path, monkeypatch
):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            _, run, endpoint = await saved_run(client, app, tmp_path)
            calls = Detector.calls_total
            monkeypatch.setattr(process, "MAX_RENDER_PIXELS", 1)
            assert (
                await client.post(endpoint + "/process-evidence/stage_0/render")
            ).status_code == 422
            assert (
                await client.post(endpoint + "/process-evidence/unknown/render")
            ).status_code == 404
            assert (
                await client.get(
                    "/api/authoring/unknown/" + run["run_id"] + "/process-evidence"
                )
            ).status_code == 404
            assert Detector.calls_total == calls

    asyncio.run(scenario())


def test_listing_is_bounded_but_same_size_cache_tampering_is_rejected_before_serving(
    tmp_path, monkeypatch
):
    async def scenario():
        app = create_app(
            tmp_path / "server", model_connection=CONNECTION, detector_factory=Detector
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            service, run, endpoint = await saved_run(client, app, tmp_path)
            rendered = (
                await client.post(endpoint + "/process-evidence/stage_0/render")
            ).json()
            path = (
                service.path(run["run_id"])
                / "process-previews"
                / "stage_0"
                / "media.png"
            )
            raw = bytearray(path.read_bytes())
            raw[-1] ^= 1
            path.write_bytes(raw)
            real_digest, checked = process._file_digest, []

            def digest(file):
                checked.append(file)
                return real_digest(file)

            monkeypatch.setattr(process, "_file_digest", digest)
            calls = Detector.calls_total
            manifest = (await client.get(endpoint + "/process-evidence")).json()
            assert manifest["stages"][0]["render"]["status"] == "ready"
            assert checked == []  # Listing never scans potentially large videos.
            assert (await client.get(rendered["artifact_url"])).status_code == 409
            assert (
                await client.post(endpoint + "/process-evidence/stage_0/render")
            ).status_code == 409
            assert checked and Detector.calls_total == calls
            assert (await client.get(endpoint)).json() == run

    asyncio.run(scenario())
