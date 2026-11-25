"""Select one explicit image scene; never borrow geometry across scenes/images."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, cast

from core.region_geometry import polygon
from core.schema import VisualSkillSpec

from .schema import AuthoringDraft, DraftIssue


class SceneBindingError(ValueError):
    """A locatable configuration error that preserves the full source draft."""

    def __init__(self, target: str, path: str, message: str) -> None:
        super().__init__(message)
        self.issue = DraftIssue(
            code="scene_binding",
            target=target,
            path=path,
            message=message,
            action="到场景标注中选择本次运行场景，使用同一测试媒体完成并保存标注；不修改其它场景。",
        )


@dataclass(frozen=True)
class BoundScene:
    scene_id: str
    sha256: str
    width: int
    height: int
    regions: dict[str, list[dict[str, Any]]]
    directions: dict[str, list[dict[str, Any]]] = field(default_factory=dict)

    def media_params(self) -> dict[str, Any]:
        """Everything needed to bind the original input lives in the atomic plan."""
        return {"sha256": self.sha256, "width": self.width, "height": self.height}


def bind_scene(draft: AuthoringDraft, media_kind: str = "image", *, required_resource_keys: set[str]) -> BoundScene | None:
    """A single scene is unambiguous; multiple scenes require a stored user choice."""
    if not required_resource_keys:
        if draft.active_scene_profile_id and not any(
            scene.scene_profile_id == draft.active_scene_profile_id
            for scene in draft.scene_profiles
        ):
            raise SceneBindingError(
                "document", "active_scene_profile_id", "选中的运行场景不存在。"
            )
        return None
    resources = {resource.key: resource for resource in draft.resources}
    missing = sorted(required_resource_keys - resources.keys())
    if missing:
        raise SceneBindingError(missing[0], "resources", "规则引用的区域或方向资源不存在。")
    profiles = draft.scene_profiles
    scene = (
        next(
            (
                s
                for s in profiles
                if s.scene_profile_id == draft.active_scene_profile_id
            ),
            None,
        )
        if draft.active_scene_profile_id
        else profiles[0] if len(profiles) == 1 else None
    )
    if scene is None:
        raise SceneBindingError(
            "document",
            "active_scene_profile_id",
            "尚未明确本次运行场景，请选择实际测试媒体并完成所需标注。",
        )
    if not scene.media_fingerprint or not re.fullmatch(
        r"[0-9a-f]{64}", scene.media_fingerprint
    ):
        raise SceneBindingError(
            scene.scene_profile_id,
            "media_fingerprint",
            "当前场景缺少有效原图指纹，请选择实际图片并重新标注。",
        )
    result: dict[str, list[dict[str, Any]]] = {}
    directions: dict[str, list[dict[str, Any]]] = {}
    size: tuple[int, int] | None = None
    for resource in draft.resources:
        if resource.key not in required_resource_keys:
            continue
        if resource.resource_type != "direction" and resource.paired_region_key:
            raise SceneBindingError(resource.key, "paired_region_key", "只有方向资源可以关联区域；区域本身不能配置方向配对。")
        if resource.resource_type == "direction" and resource.paired_region_key:
            paired = resources.get(resource.paired_region_key)
            if paired is None or paired.resource_type != "region":
                raise SceneBindingError(resource.key, "paired_region_key", "方向只能配对到明确的区域集合，不能配对其它方向。")
        if media_kind not in resource.media_types:
            raise SceneBindingError(
                resource.key,
                "resources",
                "所选资源未声明支持当前验证媒体，请明确修改媒体要求。",
            )
        collection = next(
            (c for c in scene.collections if c.requirement_id == resource.key), None
        )
        if (
            not collection
            or not collection.completed
            or len(collection.items) < resource.minimum_items
        ):
            raise SceneBindingError(
                resource.key,
                "resources",
                f"所选运行场景中的“{resource.name}”尚未完成标注；不能借用另一场景。",
            )
        result[resource.key] = []
        paired_ids = {
            item.resource_id for c in scene.collections if c.requirement_id == resource.paired_region_key
            for item in c.items
        }
        seen_pairs: set[str] = set()
        for index, item in enumerate(collection.items):
            label = f"“{resource.name}”的第{index + 1}{'条方向' if resource.resource_type == 'direction' else '块区域'}"
            if item.resource_type != resource.resource_type:
                raise SceneBindingError(resource.key, "resource_type", f"{label}与规则声明的资源类型不一致。")
            g = item.geometry
            if (
                set(g) - {"coordinate_space", "points", "source_width", "source_height"}
                or g.get("coordinate_space") != "normalized"
            ):
                raise SceneBindingError(
                    resource.key,
                    "geometry",
                    f"{label}包含未接入的几何或配对设置，不会丢弃这些设置。",
                )
            try:
                if resource.resource_type == "direction":
                    points = g.get("points")
                    if not isinstance(points, list) or len(points) != 2 or any(not isinstance(p, (list, tuple)) or len(p) != 2 or any(isinstance(v, bool) or not isinstance(v, (int,float)) or not 0 <= v <= 1 for v in p) for p in points) or points[0] == points[1]:
                        raise ValueError("方向需要两个不同的归一化端点。")
                else:
                    points = polygon(g.get("points"))
            except ValueError as exc:
                raise SceneBindingError(resource.key, "geometry", f"{label}无效：{exc}") from None
            width, height = g.get("source_width"), g.get("source_height")
            if any(
                isinstance(v, bool) or not isinstance(v, int) or v <= 0
                for v in (width, height)
            ):
                raise SceneBindingError(
                    resource.key,
                    "geometry",
                    f"{label}缺少有效的原图宽高，请在实际图片上重新标注。",
                )
            current_size = (cast(int, width), cast(int, height))
            source = scene.source_video if media_kind == "video" else scene.source_image
            if source and current_size != (source.width, source.height):
                raise SceneBindingError(resource.key, "geometry", f"{label}的尺寸与当前场景的原始媒体不一致，不能混用坐标。")
            if size and size != current_size:
                raise SceneBindingError(
                    resource.key,
                    "geometry",
                    f"{label}与同场景其它标注的原图尺寸不一致，不能混用坐标。",
                )
            size = current_size
            if resource.resource_type == "direction":
                if item.paired_resource_id and not resource.paired_region_key:
                    raise SceneBindingError(resource.key, "paired_region_key", f"{label}已保留区域实例引用，请先选择它所属的区域集合，或明确取消配对。")
                if resource.paired_region_key and not item.paired_resource_id:
                    raise SceneBindingError(resource.key, "paired_resource_id", f"请把{label}绑定到明确的标注区域。")
                if resource.paired_region_key and (item.paired_resource_id not in paired_ids or item.paired_resource_id in seen_pairs):
                    raise SceneBindingError(resource.key, "paired_resource_id", f"{label}须与当前场景的关联区域实例一一配对，不能引用其它区域或重复配对。")
                if item.paired_resource_id:
                    seen_pairs.add(item.paired_resource_id)
                directions.setdefault(resource.key, []).append({"key": item.paired_resource_id or item.resource_id, "start": list(points[0]), "end": list(points[1]), "vector": [(points[1][0]-points[0][0])*width, (points[1][1]-points[0][1])*height]})
                continue
            result[resource.key].append(
                {
                    "id": item.resource_id,
                    "label": item.display_name,
                    "shape": "polygon",
                    "points": [list(p) for p in points],
                }
            )
        if resource.resource_type == "direction" and resource.paired_region_key and seen_pairs != paired_ids:
            raise SceneBindingError(resource.key, "paired_resource_id", "关联区域中的每个实例都需要对应的方向标注。")
    if not size:
        raise SceneBindingError(
            scene.scene_profile_id, "resources", "当前场景没有可执行区域标注。"
        )
    if media_kind == "video" and not scene.source_video:
        raise SceneBindingError(scene.scene_profile_id, "source_video", "视频场景需要从本次测试视频首帧进行标注，请先上传视频并选择“为此视频标注场景”。")
    return BoundScene(scene.scene_profile_id, scene.source_video.sha256 if media_kind == "video" else scene.media_fingerprint, size[0], size[1], result, directions)


def input_binding_error(spec: VisualSkillSpec, media: dict[str, Any]) -> str | None:
    """Preflight the explicit bound-input atom, also enforced by that atom at runtime."""
    for node in spec.nodes:
        if node.op == "media.image_bound@1.0" and node.enabled:
            p = node.params
            if (p["sha256"], p["width"], p["height"]) != (
                media.get("sha256"),
                media.get("width"),
                media.get("height"),
            ):
                return "验证图片与运行场景的标注原图不一致。请上传同一原文件，或为新图片重新标注并保存、编译；未调用模型。"
    return None
