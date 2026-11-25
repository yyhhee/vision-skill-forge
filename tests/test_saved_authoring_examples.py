"""Already-authored examples and complete saved-skill reuse without model calls."""
from __future__ import annotations

import asyncio
import hashlib
import json
import shutil

import httpx
import pytest
from PIL import Image

from backend.app import create_app
from backend.authoring.compilation import fingerprint
from backend.authoring.execution_settings import ExecutionSettings
from backend.authoring.store import DraftStore
from backend.images.storage import read_json, write_json
from backend.saved_examples import BUNDLE_ROOT, LoadExample, SavedExamples
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry

CASES = [row["id"] for row in json.loads((BUNDLE_ROOT / "manifest.json").read_text(encoding="utf-8"))["items"]]


def no_model(*args, **kwargs):
    raise AssertionError("Loading, saving or copying cannot call any model")


def app(tmp_path):
    return create_app(tmp_path, detector_factory=no_model, planner_completion=no_model)


def test_discovery_exposes_saved_versions_without_seeding_or_inference(tmp_path):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app(tmp_path)), base_url="http://testserver") as client:
            response = await client.get("/api/authoring/examples")
            assert response.status_code == 200
            rows = response.json()["items"]
            assert [row["id"] for row in rows] == CASES
            for row in rows:
                template = row["saved_template"]
                assert template["version"] == "2026.10.29.1"
                assert template["configuration_status"] == "compiled"
                assert template["known_limits"]
                assert template["existing_skill_id"] is None and template["existing_revision"] is None
                assert not row["new_version_verified"]
            assert (await client.get("/api/authoring/skills")).json() == []
            assert not (tmp_path / "media").exists()
            assert not (tmp_path / "video-media").exists()
            assert not (tmp_path / "generations").exists()
    asyncio.run(scenario())


@pytest.mark.parametrize("case_id", CASES)
def test_each_saved_case_loads_complete_snapshot_media_compile_and_reload(tmp_path, case_id):
    async def scenario():
        application = app(tmp_path)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url="http://testserver") as client:
            payload = {"request_id": "a" * 32, "mode": "reuse"}
            response = await client.post(f"/api/authoring/examples/{case_id}/load", json=payload)
            assert response.status_code == 200, response.text
            row = response.json()
            document = row["document"]
            assert document["generation"] and document["reference_example"]["id"] == case_id
            assert not document["display_name"].startswith("QA")
            assert document["reuse_origin"]["kind"] == "bundled_example"
            assert document["reuse_origin"]["source_id"] == case_id
            assert row["validation"]["draft_valid"]
            original = json.loads((BUNDLE_ROOT / "documents" / f"{case_id}.json").read_text(encoding="utf-8"))
            for key in ("branches", "resources", "patterns", "final_decision", "results", "generation", "reference_example"):
                assert document[key] == original["document"][key]
            # Old integrity-checked bundles stay byte-for-byte intact. Loading
            # hydrates additive schema defaults without rewriting their identity.
            assert original["document_sha256"] == fingerprint(original["document"])
            assert document["execution_settings"] == ExecutionSettings.model_validate(original["document"]["execution_settings"]).model_dump(mode="json")
            for scene, before in zip(document["scene_profiles"], original["document"]["scene_profiles"]):
                assert scene["collections"] == before["collections"]
                image = (await client.get(f"/api/authoring/media/{scene['source_image']['media_id']}"))
                assert image.status_code == 200
                assert image.json()["sha256"] == scene["media_fingerprint"]
                if scene["source_video"]:
                    video = await client.get(f"/api/authoring/video-media/{scene['source_video']['video_id']}")
                    assert video.status_code == 200
                    assert video.json()["preview_image"]["sha256"] == scene["source_image"]["sha256"]
            report = (await client.post("/api/authoring/compile", json=document)).json()
            assert report["status"] == "compiled", report["issues"]
            assert not report["models_called"]
            assert (await client.get(f"/api/authoring/skills/{row['skill_id']}" )).json() == row
            again = (await client.post(f"/api/authoring/examples/{case_id}/load", json={**payload, "request_id": "b" * 32})).json()
            assert again == row
            assert len((await client.get("/api/authoring/skills")).json()) == 1
            status = (await client.get(f"/api/authoring/examples/{case_id}")).json()["saved_template"]
            assert status["existing_skill_id"] == row["skill_id"] and status["existing_revision"] == 1
            assert not (tmp_path / "generations").exists()
            assert not (tmp_path / "image-runs").exists()
            assert not (tmp_path / "video-runs").exists()
    asyncio.run(scenario())


def test_reuse_preserves_user_edits_and_concurrent_load_and_copy_are_idempotent(tmp_path):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app(tmp_path)), base_url="http://testserver") as client:
            url = "/api/authoring/examples/P08_road_debris/load"
            body = {"request_id": "a" * 32, "mode": "reuse"}
            responses = await asyncio.gather(*(client.post(url, json=body) for _ in range(3)))
            assert all(response.status_code == 200 for response in responses)
            row = responses[0].json()
            assert all(response.json() == row for response in responses)
            document = row["document"]
            document["display_name"] = "我修改后的道路检查"
            document["description"] += " 人工保留说明。"
            changed = (await client.put(f"/api/authoring/skills/{row['skill_id']}", json={"expected_revision": 1, "document": document})).json()
            assert changed["revision"] == 2
            assert (await client.post(url, json=body)).json() == changed
            copy_body = {"request_id": "c" * 32, "mode": "copy"}
            copies = await asyncio.gather(client.post(url, json=copy_body), client.post(url, json=copy_body))
            assert copies[0].json() == copies[1].json()
            copy = copies[0].json()
            assert copy["skill_id"] != changed["skill_id"]
            assert copy["document"]["display_name"].endswith("（副本）")
            assert copy["document"]["display_name"] != changed["document"]["display_name"]
            assert len((await client.get("/api/authoring/skills")).json()) == 2
            assert len(list((tmp_path / "media").iterdir())) == 2
    asyncio.run(scenario())


def test_saved_skill_copy_freezes_revision_preserves_complete_structure_and_references(tmp_path):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app(tmp_path)), base_url="http://testserver") as client:
            source = (await client.post("/api/authoring/examples/P07_illegal_parking/load", json={"mode": "reuse", "request_id": "a" * 32})).json()
            url = f"/api/authoring/skills/{source['skill_id']}/copy"
            body = {"request_id": "d" * 32, "expected_revision": 1, "display_name": "停车规则的副本"}
            response = await client.post(url, json=body)
            assert response.status_code == 201
            copied = response.json()
            assert copied["skill_id"] != source["skill_id"]
            assert copied["revision"] == 1
            for key, value in source["document"].items():
                if key not in {"display_name", "reuse_origin"}:
                    assert copied["document"][key] == value
            assert copied["document"]["reuse_origin"]["source_id"] == source["skill_id"]
            assert copied["document"]["reuse_origin"]["source_revision"] == 1
            assert (await client.post(url, json=body)).json() == copied
            assert (await client.get(f"/api/authoring/skills/{source['skill_id']}" )).json() == source
            changed = {**source["document"], "description": "保存后的新修订"}
            assert (await client.put(f"/api/authoring/skills/{source['skill_id']}", json={"expected_revision": 1, "document": changed})).status_code == 200
            stale = await client.post(url, json={**body, "request_id": "e" * 32})
            assert stale.status_code == 409
            # Retry the already completed request even when the original later changes.
            assert (await client.post(url, json=body)).json() == copied
            assert (await client.post(url, json={**body, "request_id": "f" * 32, "expected_revision": 2})).status_code == 201
    asyncio.run(scenario())


def test_copy_keeps_missing_media_refs_and_geometry_as_an_editable_draft(tmp_path):
    async def scenario():
        application = app(tmp_path)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url="http://testserver") as client:
            row = (await client.post("/api/authoring/examples/P08_road_debris/load", json={"mode": "reuse", "request_id": "1" * 32})).json()
            document = row["document"]
            scene = document["scene_profiles"][0]
            missing_id = "media_" + "9" * 32
            scene["source_image"]["media_id"] = missing_id
            changed = (await client.put(f"/api/authoring/skills/{row['skill_id']}", json={"expected_revision": 1, "document": document})).json()
            copied = await client.post(f"/api/authoring/skills/{row['skill_id']}/copy", json={"expected_revision": 2, "request_id": "2" * 32})
            assert copied.status_code == 201
            assert copied.json()["document"]["scene_profiles"] == changed["document"]["scene_profiles"]
            assert (await client.get(f"/api/authoring/media/{missing_id}")).status_code == 404
    asyncio.run(scenario())


def portable_catalog(tmp_path):
    source = BUNDLE_ROOT
    destination = tmp_path / "portable"
    destination.mkdir()
    shutil.copytree(source / "documents", destination / "documents")
    shutil.copy2(source / "manifest.json", destination / "manifest.json")
    shutil.copytree(source / "media", destination / "media")
    registry = build_default_registry()
    return SavedExamples(DraftStore(tmp_path / "storage"), registry, build_business_capability_registry(registry), destination)


@pytest.mark.parametrize("problem", ["missing_asset", "changed_asset", "changed_bundle", "asset_path_escape"])
def test_corrupt_portable_assets_fail_without_creating_skill_or_replacing_geometry(tmp_path, problem):
    service = portable_catalog(tmp_path)
    case_id = "P08_road_debris"
    path = service.root / "documents" / f"{case_id}.json"
    bundle = json.loads(path.read_text(encoding="utf-8"))
    asset = service.root / bundle["bindings"][0]["file"]
    if problem == "missing_asset":
        asset.unlink()
    elif problem == "changed_asset":
        asset.write_bytes(b"not the original image")
    elif problem == "changed_bundle":
        path.write_text("{}", encoding="utf-8")
    else:
        bundle["bindings"][0]["file"] = "../../outside.jpg"
        path.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
        manifest = json.loads((service.root / "manifest.json").read_text(encoding="utf-8"))
        next(row for row in manifest["items"] if row["id"] == case_id)["sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
        (service.root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    async def scenario():
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as error:
            await service.load(case_id, LoadExample(request_id="a" * 32))
        assert error.value.status_code == 503
        assert await service.store.list() == []
    asyncio.run(scenario())


def test_request_validation_and_missing_skills_do_not_create_anything(tmp_path):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app(tmp_path)), base_url="http://testserver") as client:
            assert (await client.post("/api/authoring/examples/P09_no_helmet/load", json={"request_id": "invalid", "mode": "reuse"})).status_code == 422
            assert (await client.post("/api/authoring/examples/P09_no_helmet/load", json={"request_id": "a" * 32, "mode": "regenerate"})).status_code == 422
            assert (await client.post("/api/authoring/examples/P99_unknown/load", json={"request_id": "a" * 32})).status_code == 404
            assert (await client.post("/api/authoring/skills/skill_missing/copy", json={"request_id": "a" * 32, "expected_revision": 1})).status_code == 404
            assert (await client.get("/api/authoring/skills")).json() == []
    asyncio.run(scenario())


def test_verified_source_import_is_portable_across_png_encoding_without_rewriting_bundle(tmp_path, monkeypatch):
    service = portable_catalog(tmp_path)
    case_id = "P08_road_debris"
    bundle = service.bundle(case_id)
    binding = bundle["bindings"][0]
    immutable_paths = [service.root / "manifest.json", service.root / "documents" / f"{case_id}.json", service.root / binding["file"]]
    immutable_before = {path: path.read_bytes() for path in immutable_paths}
    original_save = Image.Image.save
    compression = 0

    def different_png_encoding(image, fp, format=None, **options):
        if format == "PNG":
            options["compress_level"] = compression
        return original_save(image, fp, format, **options)

    monkeypatch.setattr(Image.Image, "save", different_png_encoding)

    async def scenario():
        nonlocal compression
        receipts = []
        for compression in (0, 9):
            row = await service.load(case_id, LoadExample(mode="copy", request_id=format(compression + 1, "x") * 32))
            scene = row["document"]["scene_profiles"][0]
            media = service.images.verify(scene["source_image"]["media_id"])
            assert scene["collections"] == bundle["document"]["scene_profiles"][0]["collections"]
            assert media["sha256"] == binding["sha256"] == scene["media_fingerprint"]
            assert media["pixel_image_sha256"] == scene["source_image"]["pixel_image_sha256"]
            receipt = read_json(service.images.image_path(media["media_id"]).with_name("source-import.json"))
            assert receipt["format"] == "vision-skill-forge.verified-source-derivation.1"
            assert receipt["legacy_image_metadata"] == binding["image_metadata"]
            assert receipt["document_sha256"] == bundle["document_sha256"]
            assert receipt["source_asset_sha256"] == binding["sha256"]
            assert receipt["local_image_metadata"]["pixel_image_sha256"] == media["pixel_image_sha256"]
            assert receipt["normalized_encoding_changed"]
            receipts.append(receipt)
        assert receipts[0]["local_image_metadata"]["pixel_image_sha256"] != receipts[1]["local_image_metadata"]["pixel_image_sha256"]
        assert receipts[0]["decoded_pixel_identity"] == receipts[1]["decoded_pixel_identity"]
        assert {path: path.read_bytes() for path in immutable_paths} == immutable_before

    asyncio.run(scenario())


@pytest.mark.parametrize("problem", ["image_sha", "width", "height", "invalid_normalized_sha", "video_fps", "video_frames", "video_duration", "video_preview_sha"])
def test_verified_source_import_retains_exact_source_geometry_and_video_guards(tmp_path, problem):
    service = portable_catalog(tmp_path)
    case_id = "P04_highway_congestion" if problem.startswith("video_") else "P08_road_debris"
    bundle_path = service.root / "documents" / f"{case_id}.json"
    bundle = json.loads(bundle_path.read_text(encoding="utf-8"))
    binding = bundle["bindings"][0]
    if problem == "image_sha" or problem == "video_preview_sha":
        binding["image_metadata"]["sha256"] = "0" * 64
    elif problem in {"width", "height"}:
        binding["image_metadata"][problem] += 1
    elif problem == "invalid_normalized_sha":
        binding["image_metadata"]["pixel_image_sha256"] = "not-a-digest"
    else:
        key = {"video_fps": "fps", "video_frames": "frame_count", "video_duration": "duration"}[problem]
        binding["video_metadata"][key] += 1
    bundle_path.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
    manifest_path = service.root / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    next(row for row in manifest["items"] if row["id"] == case_id)["sha256"] = hashlib.sha256(bundle_path.read_bytes()).hexdigest()
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    async def scenario():
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as error:
            await service.load(case_id, LoadExample(request_id="a" * 32))
        assert error.value.status_code == 503
        assert await service.store.list() == []

    asyncio.run(scenario())


def test_verified_source_import_rejects_pixel_change_even_with_self_consistent_png_digest(tmp_path, monkeypatch):
    service = portable_catalog(tmp_path)
    original_upload = service.images.upload

    def corrupt_derivative(data):
        media = original_upload(data)
        path = service.images.image_path(media["media_id"])
        with Image.open(path) as decoded:
            pixels = decoded.convert("RGB")
        before = pixels.getpixel((0, 0))
        pixels.putpixel((0, 0), (before[0] ^ 1, before[1], before[2]))
        pixels.save(path, format="PNG")
        media["pixel_image_sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
        write_json(path.with_name("media.json"), media)
        return media

    monkeypatch.setattr(service.images, "upload", corrupt_derivative)

    async def scenario():
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as error:
            await service.load("P08_road_debris", LoadExample(request_id="a" * 32))
        assert error.value.status_code == 503
        assert "像素不一致" in error.value.detail
        assert await service.store.list() == []
        assert not list((service.images.root / "media").glob("*/source-import.json"))

    asyncio.run(scenario())
