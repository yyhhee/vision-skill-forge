"""Saved source-image reuse is independent of detection and business semantics."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
from copy import deepcopy
from pathlib import Path
from typing import Any

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError

from backend.app import create_app
from backend.authoring.compilation import compile_draft
from backend.authoring.schema import (
    AuthoringBusiness,
    AuthoringDraft,
    SceneImageReference,
)
from backend.images.storage import ImageStorage, write_json
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry
from tests.test_authoring_api import configured
from tests.test_image_validation import png


def reference(media: dict[str, Any], name: str = "原图.png") -> dict[str, Any]:
    return {
        **{
            key: media[key]
            for key in ("media_id", "sha256", "pixel_image_sha256", "width", "height")
        },
        "name": name,
    }


def document(media: dict[str, Any]) -> dict[str, Any]:
    result = configured()
    result["scene_profiles"] = [
        {
            "scene_profile_id": "source_scene",
            "display_name": "原图场景",
            "media_fingerprint": media["sha256"],
            "collections": [],
            "source_image": reference(media),
        }
    ]
    return result


def test_old_scenes_and_model_schema_do_not_gain_storage_requirements() -> None:
    old = {
        **configured(),
        "scene_profiles": [{"scene_profile_id": "old", "display_name": "旧场景"}],
    }
    parsed = AuthoringDraft.model_validate(old)
    assert parsed.scene_profiles[0].source_image is None
    assert (
        "source_image"
        not in AuthoringBusiness.model_json_schema()["$defs"]["SceneProfile"][
            "properties"
        ]
    )
    assert AuthoringDraft.model_validate(parsed.model_dump(mode="json")) == parsed


@pytest.mark.parametrize(
    "name",
    [
        "../secret.png",
        r"C:\\secret.png",
        "https://x/image.png",
        "file:secret.png",
        "bad\x00name.png",
        "\nimage.png",
        ".",
        "..",
        " image.png ",
        "x" * 256,
    ],
    ids=[
        "parent",
        "windows-path",
        "url",
        "scheme",
        "nul",
        "newline",
        "dot",
        "double-dot",
        "whitespace",
        "long",
    ],
)
def test_source_name_is_a_plain_filename(name: str) -> None:
    value = reference(
        {
            "media_id": "media_" + "a" * 32,
            "sha256": "a" * 64,
            "pixel_image_sha256": "b" * 64,
            "width": 2,
            "height": 2,
        },
        name,
    )
    with pytest.raises(ValidationError):
        SceneImageReference.model_validate(value)


@pytest.mark.parametrize(
    "field,value",
    [
        ("media_id", "../outside"),
        ("sha256", "bad"),
        ("pixel_image_sha256", "bad"),
        ("width", True),
        ("height", 0),
        ("width", "30"),
        ("width", 8_000_000),
    ],
    ids=[
        "path-id",
        "original-hash",
        "pixel-hash",
        "boolean-width",
        "zero-height",
        "string-width",
        "pixel-limit",
    ],
)
def test_source_reference_has_bounded_typed_fields(field: str, value: Any) -> None:
    media = {
        "media_id": "media_" + "a" * 32,
        "sha256": "a" * 64,
        "pixel_image_sha256": "b" * 64,
        "width": 40,
        "height": 30,
    }
    source = reference(media)
    source[field] = value
    with pytest.raises(ValidationError):
        SceneImageReference.model_validate(source)


def test_reference_agrees_with_scene_fingerprint_and_geometry() -> None:
    media = {
        "media_id": "media_" + "a" * 32,
        "sha256": "a" * 64,
        "pixel_image_sha256": "b" * 64,
        "width": 40,
        "height": 30,
    }
    value = document(media)
    value["scene_profiles"][0]["media_fingerprint"] = "c" * 64
    with pytest.raises(ValidationError, match="指纹"):
        AuthoringDraft.model_validate(value)
    value = document(media)
    value["scene_profiles"][0]["collections"] = [
        {
            "requirement_id": "r",
            "items": [
                {
                    "resource_id": "i",
                    "resource_type": "region",
                    "display_name": "区域",
                    "semantic_role": "user_defined",
                    "geometry": {"source_width": 41, "source_height": 30},
                }
            ],
        }
    ]
    with pytest.raises(ValidationError, match="尺寸"):
        AuthoringDraft.model_validate(value)


def test_source_reference_persists_across_app_restart_without_loading_asset(
    tmp_path: Path,
) -> None:
    expected: dict[str, Any] = {}
    missing_media = {
        "media_id": "media_" + "a" * 32,
        "sha256": "a" * 64,
        "pixel_image_sha256": "b" * 64,
        "width": 40,
        "height": 30,
    }

    async def write() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(tmp_path)),
            base_url="http://testserver",
        ) as client:
            initial = (
                await client.post(
                    "/api/authoring/skills", json={"display_name": "场景图测试"}
                )
            ).json()
            result = await client.put(
                "/api/authoring/skills/" + initial["skill_id"],
                json={"expected_revision": 1, "document": document(missing_media)},
            )
            assert result.status_code == 200, result.text
            expected.update(result.json())

    async def read() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(tmp_path)),
            base_url="http://testserver",
        ) as client:
            result = await client.get("/api/authoring/skills/" + expected["skill_id"])
            assert result.json() == expected
            assert result.json()["document"]["scene_profiles"][0][
                "source_image"
            ] == reference(missing_media)
            assert (
                await client.get("/api/authoring/media/" + missing_media["media_id"])
            ).status_code == 404
            assert (
                await client.get("/api/authoring/skills/" + expected["skill_id"])
            ).json() == expected

    asyncio.run(write())
    asyncio.run(read())


@pytest.mark.parametrize(
    "profile_count",
    [0, 1, 2],
    ids=["no-preview", "single-preview", "multiple-previews"],
)
def test_preview_only_scenes_never_force_runtime_roi_or_image_binding(
    profile_count: int,
) -> None:
    media = {
        "media_id": "media_" + "a" * 32,
        "sha256": "a" * 64,
        "pixel_image_sha256": "b" * 64,
        "width": 40,
        "height": 30,
    }
    value = document(media)
    value["scene_profiles"] = [
        {**value["scene_profiles"][0], "scene_profile_id": f"scene_{index}"}
        for index in range(profile_count)
    ]
    registry = build_default_registry()
    catalog = build_business_capability_registry(registry)
    draft = AuthoringDraft.model_validate(value)
    report = compile_draft(draft, registry, catalog)
    assert report.status == "compiled", report.issues
    assert report.artifact is not None
    serialized = json.dumps(report.artifact.spec.model_dump(mode="json"))
    assert media["media_id"] not in serialized
    assert "media.image_bound@1.0" not in serialized
    assert report.artifact.draft_snapshot == draft
    if profile_count:
        value["active_scene_profile_id"] = "missing_scene"
        blocked = compile_draft(AuthoringDraft.model_validate(value), registry, catalog)
        assert blocked.status == "blocked" and blocked.artifact is None
        assert any(issue.code == "scene_binding" for issue in blocked.issues)


def test_nonempty_annotation_collections_are_not_treated_as_preview_only() -> None:
    value = configured()
    value["scene_profiles"] = [
        {
            "scene_profile_id": "s",
            "display_name": "不能忽略的标注",
            "media_fingerprint": "a" * 64,
            "collections": [{"requirement_id": "r", "items": []}],
        }
    ]
    registry = build_default_registry()
    result = compile_draft(
        AuthoringDraft.model_validate(value),
        registry,
        build_business_capability_registry(registry),
    )
    assert result.status == "blocked" and result.artifact is None


def test_metadata_image_and_exif_dimensions_are_verified_without_model_calls(
    tmp_path: Path,
) -> None:
    calls: list[str] = []

    def forbidden_detector(_connection: Any) -> None:
        calls.append("constructed")
        raise AssertionError("Source image reuse must not construct a detector")

    async def scenario() -> None:
        app = create_app(tmp_path, detector_factory=forbidden_detector)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            source = Image.new("RGB", (20, 10), "red")
            exif = source.getexif()
            exif[274] = 6
            stream = io.BytesIO()
            source.save(stream, format="JPEG", exif=exif)
            response = await client.post(
                "/api/authoring/media",
                content=stream.getvalue(),
                headers={"Content-Type": "image/jpeg"},
            )
            assert response.status_code == 201
            uploaded = response.json()
            assert (uploaded["width"], uploaded["height"]) == (10, 20)
            metadata = await client.get("/api/authoring/media/" + uploaded["media_id"])
            assert metadata.status_code == 200 and metadata.json() == uploaded
            image = await client.get(
                "/api/authoring/media/" + uploaded["media_id"] + "/image"
            )
            assert (
                image.status_code == 200
                and image.headers["content-type"] == "image/png"
            )
            assert (
                hashlib.sha256(image.content).hexdigest()
                == uploaded["pixel_image_sha256"]
            )
            assert image.headers["x-content-type-options"] == "nosniff"
            assert calls == []
            assert (await client.get("/openapi.json")).json()["paths"][
                "/api/authoring/media/{media_id}"
            ]["get"]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "damage,status",
    [
        ("original", 422),
        ("pixels", 422),
        ("missing-original", 404),
        ("missing-pixels", 404),
        ("missing-metadata", 404),
        ("malformed-json", 422),
        ("extra-field", 422),
        ("dimensions", 422),
        ("boolean-dimensions", 422),
        ("wrong-id", 422),
        ("hash", 422),
    ],
    ids=lambda value: str(value),
)
def test_damaged_source_is_never_served_or_replaced(
    tmp_path: Path, damage: str, status: int
) -> None:
    store = ImageStorage(tmp_path)
    media = store.upload(png())
    folder = tmp_path / "media" / media["media_id"]
    metadata = deepcopy(media)
    if damage == "original":
        (folder / "original.bin").write_bytes(b"corrupt original")
    elif damage == "pixels":
        (folder / "image.png").write_bytes(b"corrupt pixels")
    elif damage.startswith("missing-"):
        filename = {
            "missing-original": "original.bin",
            "missing-pixels": "image.png",
            "missing-metadata": "media.json",
        }[damage]
        (folder / filename).unlink()
    elif damage == "malformed-json":
        (folder / "media.json").write_text("invalid", encoding="utf-8")
    else:
        if damage == "extra-field":
            metadata["secret"] = "DO_NOT_LEAK"
        elif damage == "dimensions":
            metadata["width"] += 1
        elif damage == "boolean-dimensions":
            metadata["height"] = True
        elif damage == "wrong-id":
            metadata["media_id"] = "media_" + "b" * 32
        elif damage == "hash":
            metadata["pixel_image_sha256"] = "a" * 64
        write_json(folder / "media.json", metadata)

    async def scenario() -> None:
        app = create_app(tmp_path)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            for suffix in ("", "/image"):
                response = await client.get(
                    "/api/authoring/media/" + media["media_id"] + suffix
                )
                assert response.status_code == status, response.text
                assert "DO_NOT_LEAK" not in response.text
                assert str(tmp_path) not in response.text
            assert list((tmp_path / "media").iterdir()) == [folder]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "identifier",
    ["wrong", "run_" + "a" * 32, "media_" + "a" * 31, "..%2Foutside"],
    ids=["invalid", "wrong-kind", "short", "traversal"],
)
def test_asset_endpoint_accepts_only_opaque_media_ids(
    tmp_path: Path, identifier: str
) -> None:
    async def scenario() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(tmp_path)),
            base_url="http://testserver",
        ) as client:
            for suffix in ("", "/image"):
                assert (
                    await client.get("/api/authoring/media/" + identifier + suffix)
                ).status_code == 404

    asyncio.run(scenario())
