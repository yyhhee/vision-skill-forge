"""Portable, already authored examples. Loading never invokes a model.

Bundles contain the reviewed business AST and explicit source assets, never a
legacy execution plan, QA journal or machine-local media identifier.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from pathlib import Path
from typing import Literal

import anyio
from fastapi import HTTPException
from PIL import Image, ImageOps
from pydantic import Field, model_validator

from core.schema import StrictModel

from .authoring.compilation import compile_draft, fingerprint
from .authoring.schema import AuthoringDraft, ReuseOrigin
from .authoring.store import DraftStore, MissingDraft, RevisionConflict
from .images.storage import ImageStorage, write_json
from .videos.storage import VideoStorage

BUNDLE_ROOT = Path(__file__).resolve().parents[1] / "examples" / "authoring"
_CASE = re.compile(r"P(?:0[1-9]|1[0-3])_[a-z0-9_]+\Z")
_DIGEST = re.compile(r"^[0-9a-f]{64}$")


class LoadExample(StrictModel):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    mode: Literal["reuse", "copy"] = "reuse"


class CopySkill(StrictModel):
    expected_revision: int = Field(ge=1, strict=True)
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    display_name: str | None = Field(default=None, min_length=1, max_length=120)

    @model_validator(mode="after")
    def name_not_blank(self):
        if self.display_name is not None and not self.display_name.strip():
            raise ValueError("副本名称不能为空。")
        return self


class SavedExamples:
    def __init__(self, store: DraftStore, registry, catalog, root: Path = BUNDLE_ROOT):
        self.store, self.registry, self.catalog, self.root = store, registry, catalog, root
        self.images = ImageStorage(store.path.parent)
        self.videos = VideoStorage(store.path.parent)
        self.lock = asyncio.Lock()

    def _path(self, relative: str) -> Path:
        path = (self.root / relative).resolve()
        if not path.is_relative_to(self.root.resolve()) or not path.is_file():
            raise HTTPException(503, "案例素材或配置缺失，请恢复案例文件；不会重新生成或替换内容。")
        return path

    def bundle(self, case_id: str) -> dict:
        if not _CASE.fullmatch(case_id):
            raise HTTPException(404, "没有这个已保存案例。")
        try:
            manifest = json.loads(self._path("manifest.json").read_text(encoding="utf-8"))
            entry = next((row for row in manifest["items"] if row["id"] == case_id), None)
            if entry is None:
                raise HTTPException(404, "这个案例尚未提供已保存的新版本配置。")
            raw = self._path(entry["file"]).read_bytes()
            if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
                raise ValueError("bundle digest")
            bundle = json.loads(raw)
            if bundle["format"] != "vision-skill-forge.saved-example.1" or bundle["id"] != case_id or fingerprint(bundle["document"]) != bundle["document_sha256"]:
                raise ValueError("bundle identity")
            document = AuthoringDraft.model_validate(bundle["document"])
            ids = {scene.scene_profile_id for scene in document.scene_profiles}
            bindings = bundle["bindings"]
            if len(bindings) != len(ids) or {binding["scene_profile_id"] for binding in bindings} != ids:
                raise ValueError("scene bindings")
            if any(scene.source_image or scene.source_video for scene in document.scene_profiles):
                raise ValueError("machine-local media reference")
            if not isinstance(bundle["known_limits"], list) or any(not isinstance(value, str) for value in bundle["known_limits"]):
                raise ValueError("known limits")
            return bundle
        except (OSError, ValueError, TypeError, KeyError):
            raise HTTPException(503, "已保存案例配置校验失败，请恢复案例文件；原有技能不会被覆盖。") from None

    @staticmethod
    def local_id(bundle: dict, payload: LoadExample | None = None) -> str:
        identity = f"saved-example:{bundle['id']}:{bundle['version']}:{bundle['document_sha256']}"
        if payload and payload.mode == "copy":
            identity += f":copy:{payload.request_id}"
        return "skill_" + hashlib.sha256(identity.encode()).hexdigest()[:32]

    def _bind(self, bundle: dict, *, import_media: bool) -> AuthoringDraft:
        data = json.loads(json.dumps(bundle["document"]))
        scenes = {scene["scene_profile_id"]: scene for scene in data["scene_profiles"]}
        for binding in bundle["bindings"]:
            image_metadata = binding["image_metadata"]
            video_metadata = binding["video_metadata"]
            if import_media:
                source = self._path(binding["file"]).read_bytes()
                if hashlib.sha256(source).hexdigest() != binding["sha256"]:
                    raise HTTPException(503, "案例原始媒体指纹不一致，未建立技能；请恢复素材。")
                if binding["kind"] == "video":
                    imported = self.videos.upload(source)
                    if any(imported.get(key) != value for key, value in video_metadata.items()):
                        raise HTTPException(503, "案例视频的尺寸或时间信息不一致，未建立技能。")
                    image = imported["preview_image"]
                    video = {key: imported[key] for key in ["video_id", *video_metadata]}
                elif binding["kind"] == "image":
                    image = self.images.upload(source)
                    video = None
                else:
                    raise HTTPException(503, "案例声明了不支持的媒体类型，未建立技能。")
                self._verify_derived_image(bundle, binding, image)
            else:
                # Schema/compile inspection uses declared content identities;
                # only explicit loading imports and verifies actual local media.
                image = {**image_metadata, "media_id": "media_" + image_metadata["sha256"][:32]}
                video = {**video_metadata, "video_id": "video_" + binding["sha256"][:32]} if video_metadata else None
            scene = scenes[binding["scene_profile_id"]]
            scene["source_image"] = {key: image[key] for key in ("media_id", "sha256", "pixel_image_sha256", "width", "height")}
            scene["source_image"]["name"] = binding["name"]
            scene["source_video"] = video
            scene["media_fingerprint"] = image["sha256"]
        data["reuse_origin"] = ReuseOrigin(kind="bundled_example", source_id=bundle["id"], version=bundle["version"], document_sha256=bundle["document_sha256"]).model_dump(mode="json")
        return AuthoringDraft.model_validate(data)

    def _verify_derived_image(self, bundle: dict, binding: dict, image: dict) -> None:
        """Bind a new derivative of the exact authenticated source, not old PNG bytes.

        saved-example.1 called a normalized PNG *file* digest pixel_image_sha256.
        PNG encoders can produce different bytes for the same source. The bundle
        and source asset have already passed their recorded hashes in _bind; its
        source image (or exact video preview JPEG), dimensions and every video
        metadata field must still match. Only this explicit import boundary may
        derive a new local PNG, with a receipt preserving both byte identities.
        Existing media verification and historical references stay strict.
        """
        expected = binding["image_metadata"]
        if (
            set(expected) != {"sha256", "pixel_image_sha256", "width", "height"}
            or any(
                not isinstance(expected[key], str) or not _DIGEST.fullmatch(expected[key])
                for key in ("sha256", "pixel_image_sha256")
            )
            or any(
                isinstance(expected[key], bool)
                or not isinstance(expected[key], int)
                or expected[key] < 1
                for key in ("width", "height")
            )
            or any(image.get(key) != expected[key] for key in ("sha256", "width", "height"))
        ):
            raise HTTPException(503, "案例原图或视频首帧与保存标注不一致，未建立技能；不会调整坐标。")
        # Verify the freshly created local original and PNG with their own exact
        # recorded digests, even if a faulty importer returned plausible metadata.
        verified = self.images.verify(image["media_id"])
        if any(verified.get(key) != image.get(key) for key in expected):
            raise HTTPException(503, "案例本地图片派生校验失败，未建立技能。")
        with Image.open(self.images.image_path(image["media_id"])) as decoded:
            rgb = decoded.convert("RGB")
            rgb_bytes = rgb.tobytes()
            with Image.open(self.images.image_path(image["media_id"]).with_name("original.bin")) as original:
                source_rgb = ImageOps.exif_transpose(original).convert("RGB")
                if source_rgb.size != rgb.size or source_rgb.tobytes() != rgb_bytes:
                    raise HTTPException(503, "案例本地图片与已验证原图的像素不一致，未建立技能。")
            pixel_digest = hashlib.sha256(
                b"vision-skill-forge.rgb8.1\0"
                + rgb.width.to_bytes(4, "big")
                + rgb.height.to_bytes(4, "big")
                + rgb_bytes
            ).hexdigest()
        receipt = {
            "format": "vision-skill-forge.verified-source-derivation.1",
            "bundle_id": bundle["id"],
            "bundle_version": bundle["version"],
            "document_sha256": bundle["document_sha256"],
            "scene_profile_id": binding["scene_profile_id"],
            "source_asset_sha256": binding["sha256"],
            "source_kind": binding["kind"],
            "legacy_image_metadata": expected,
            "local_image_metadata": {key: image[key] for key in ("media_id", *expected)},
            "normalized_encoding_changed": image["pixel_image_sha256"] != expected["pixel_image_sha256"],
            "decoded_pixel_identity": {"format": "vision-skill-forge.rgb8.1", "sha256": pixel_digest},
        }
        write_json(self.images.image_path(image["media_id"]).with_name("source-import.json"), receipt)

    def summary(self, bundle: dict, saved: dict[str, dict]) -> dict:
        document = self._bind(bundle, import_media=False)
        report = compile_draft(document, self.registry, self.catalog, media_kind=document.media_requirement)
        existing = saved.get(self.local_id(bundle))
        return {
            "version": bundle["version"], "document_sha256": bundle["document_sha256"],
            "name": document.display_name, "instruction": document.description,
            "media_kind": document.media_requirement, "configuration_status": report.status,
            "known_limits": bundle["known_limits"],
            "existing_skill_id": existing["skill_id"] if existing else None,
            "existing_revision": existing["revision"] if existing else None,
        }

    async def load(self, case_id: str, payload: LoadExample) -> dict:
        # Serialize local import/create so a double click cannot make duplicate
        # media or overwrite a user's subsequently edited saved copy.
        async with self.lock:
            bundle = await anyio.to_thread.run_sync(self.bundle, case_id)
            identifier = self.local_id(bundle, payload)
            try:
                existing = await self.store.get(identifier)
                origin = existing["document"].get("reuse_origin") or {}
                if origin.get("kind") != "bundled_example" or origin.get("source_id") != case_id or origin.get("version") != bundle["version"] or origin.get("document_sha256") != bundle["document_sha256"]:
                    raise HTTPException(409, "案例副本标识已被其它内容使用，未覆盖。请明确另存副本。")
                return existing
            except MissingDraft:
                pass
            document = await anyio.to_thread.run_sync(lambda: self._bind(bundle, import_media=True))
            if payload.mode == "copy":
                document.display_name = document.display_name[:115] + "（副本）"
            try:
                return await self.store.create(document, identifier.removeprefix("skill_"))
            except RevisionConflict:
                raise HTTPException(409, "案例加载时已有新版本，请重新打开技能；未覆盖。") from None
