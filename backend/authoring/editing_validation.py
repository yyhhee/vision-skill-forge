"""Editable constraints only; never lower them or invent runtime semantics."""
from __future__ import annotations

from collections.abc import Callable

from .schema import AuthoringDraft


def check_editing(document: AuthoringDraft, sources: dict[str, tuple[str, str]], add: Callable, *, required_resource_keys: set[str]) -> None:
    resources = {r.key: r for r in document.resources}
    selected_scene_id = document.active_scene_profile_id or (
        document.scene_profiles[0].scene_profile_id if len(document.scene_profiles) == 1 else None
    )
    for resource in document.resources:
        if resource.paired_region_key:
            paired = resources.get(resource.paired_region_key)
            if resource.resource_type != "direction" or not paired or paired.resource_type != "region" or not set(resource.media_types).issubset(paired.media_types):
                add("resource_pair", resource.key, "paired_region_key", "方向须关联已声明、媒体兼容的区域资源。")
    profile_ids: set[str] = set()
    instance_ids: set[str] = set()
    completed: set[str] = set()
    for profile in document.scene_profiles:
        if profile.scene_profile_id in profile_ids:
            add("duplicate_scene", profile.scene_profile_id, "scene_profiles", "场景标识重复。")
        profile_ids.add(profile.scene_profile_id)
        collection_ids: set[str] = set()
        scene_instances = {item.resource_id: collection.requirement_id for collection in profile.collections for item in collection.items}
        for collection in profile.collections:
            requirement = resources.get(collection.requirement_id)
            if not requirement or collection.requirement_id in collection_ids:
                add("scene_requirement", profile.scene_profile_id, "collections", "标注引用的资源不存在或同场景重复。")
            collection_ids.add(collection.requirement_id)
            used = profile.scene_profile_id == selected_scene_id and collection.requirement_id in required_resource_keys
            good = True
            for index, item in enumerate(collection.items):
                if item.paired_resource_id and (
                    not requirement or requirement.resource_type != "direction" or not requirement.paired_region_key
                    or scene_instances.get(item.paired_resource_id) != requirement.paired_region_key
                ):
                    add("scene_pairing", profile.scene_profile_id, "collections.items.paired_resource_id", "方向配对引用的区域实例不存在或不属于关联区域集合。")
                if item.resource_id in instance_ids:
                    add("duplicate_scene_instance", profile.scene_profile_id, "collections.items", "标注实例标识重复，无法安全编辑。")
                instance_ids.add(item.resource_id)
                if not used:
                    continue  # Keep unfinished/unusable inventory outside the execution dependency set.
                points = item.geometry.get("points", [])
                expected = 2 if item.resource_type == "direction" else 3
                valid = isinstance(points, list) and len(points) >= expected
                valid = valid and all(isinstance(p, list) and len(p) == 2 and all(isinstance(v, (float, int)) and not isinstance(v, bool) and 0 <= v <= 1 for v in p) for p in points)
                if valid and item.resource_type == "direction":
                    valid = len(points) == 2 and points[0] != points[1]
                elif valid:
                    area = sum(p[0] * points[(i + 1) % len(points)][1] - points[(i + 1) % len(points)][0] * p[1] for i, p in enumerate(points))
                    valid = abs(area) > 0.000001
                valid = valid and item.geometry.get("coordinate_space") == "normalized"
                valid = valid and bool(requirement) and item.resource_type == requirement.resource_type
                if not valid:
                    good = False
                    position = f"第{index + 1}{'条方向' if requirement and requirement.resource_type == 'direction' else '块区域'}"
                    problem = "尚未绘制" if points == [] else "标注坐标或类型无效"
                    add("scene_geometry", requirement.key if requirement else profile.scene_profile_id, f"collections.items.{index}.geometry", f"“{requirement.name if requirement else collection.requirement_id}”的{position}{problem}；请完成绘制或删除此实例，坐标须来自原画面的0–1范围。")
            if not used:
                continue
            if requirement and good and collection.completed and len(collection.items) >= requirement.minimum_items:
                completed.add(requirement.key)
            elif collection.completed:
                add("scene_incomplete", profile.scene_profile_id, "collections", "标注数量不足或几何无效，不能标为完成。")
    if document.active_scene_profile_id and document.active_scene_profile_id not in profile_ids:
        add("unknown_scene", "document", "active_scene_profile_id", "选中的运行场景不存在，请重新选择运行场景。")

    def time_check(key, media, time, validity):
        if validity:
            if media == "image" and validity.mode != "current_frame":
                add("image_validity", key, "validity", "图片只能当前画面有效，不能跨时间保持。")
            if validity.mode == "hold" and not validity.seconds:
                add("validity_duration", key, "validity.seconds", "请填写成立后的保持时长。")
        if not time:
            return
        if media == "image" and time.mode != "immediate":
            add("image_time", key, "time", "图片条件不能使用持续或窗口时间。")
        if time.mode in {"continuous", "cumulative"} and not time.duration_seconds:
            add("time_duration", key, "time", "请填写大于0的持续或累计时长。")
        if time.mode in {"cumulative", "ratio"} and not time.observation_window_seconds:
            add("time_window", key, "time", "请填写观察窗口。")
        if time.mode == "cumulative" and time.duration_seconds and time.observation_window_seconds and time.duration_seconds > time.observation_window_seconds:
            add("time_window", key, "time", "累计时长不能超过观察窗口。")
        if time.mode != "immediate" and time.identity_scope != "global":
            ref = time.identity_source_ref
            # Same-object timing may name its persistent track. Lowering still
            # proves that the timed value preserves that track's actual identity.
            kinds = {"object": {"entity_set", "track_set"}, "track": {"track_set"}}.get(time.identity_scope)
            if time.identity_scope == "region":
                resource = resources.get((ref or "").removeprefix("resource:"))
                valid = resource and resource.resource_type == "region" and media in resource.media_types
            else:
                valid = kinds and ref in sources and sources[ref][0] in kinds and sources[ref][1] == media
            if not valid:
                add("time_identity", key, "time.identity_source_ref", "计时对象缺失或类型不兼容；请选择明确的目标、轨迹或区域。")

    def conditions(nodes):
        return [c for n in nodes for c in [n, *conditions(n.children)]]

    for branch in document.branches:
        time_check(branch.key, branch.media_type, branch.time, branch.validity)
        for node in conditions(branch.conditions):
            time_check(node.key, branch.media_type, node.time, node.validity)
    pattern_ids = {p.key for p in document.patterns}
    pattern_edges = {p.key: [k for k in p.branch_keys if k in pattern_ids] for p in document.patterns}
    cycle_cache: dict[str, bool] = {}
    def cyclic(key, path):
        if key in path:
            return True
        if key not in cycle_cache:
            cycle_cache[key] = any(cyclic(child, path | {key}) for child in pattern_edges.get(key, []))
        return cycle_cache[key]
    for pattern in document.patterns:
        if not pattern.branch_keys:
            add("pattern_empty", pattern.key, "branch_keys", "请选择至少一个编排成员。")
        if cyclic(pattern.key, set()):
            add("pattern_cycle", pattern.key, "branch_keys", "编排组存在循环或自引用。")
        if len(set(pattern.branch_keys)) != len(pattern.branch_keys):
            add("pattern_duplicate", pattern.key, "branch_keys", "编排成员重复。")
        if pattern.mode == "sequence" and len(pattern.branch_keys) < 2:
            add("pattern_steps", pattern.key, "branch_keys", "顺序编排至少需要两个步骤。")
        if pattern.mode in {"absence", "repeat", "all_completed_within_window"} and not pattern.window_seconds:
            add("pattern_window", pattern.key, "window_seconds", "此编排方式需要大于0的观察窗口。")
        if pattern.mode == "absence" and len(pattern.branch_keys) < 2:
            add("absence_anchor", pattern.key, "branch_keys", "未发生判断需要明确的锚点和待观察成员。")
        if pattern.mode == "n_of_m" and not (1 <= (pattern.required_count or 0) <= len(pattern.branch_keys)):
            add("pattern_cardinality", pattern.key, "required_count", "至少满足项数超出成员数量。")
        if any(b.key in pattern.branch_keys and b.media_type != "video" for b in document.branches):
            add("pattern_media", pattern.key, "branch_keys", "视频编排不能引用图片分支。")
        t = pattern.transition
        if t and t.maximum_seconds is not None and t.maximum_seconds < t.minimum_seconds:
            add("transition_gap", pattern.key, "transition", "最长间隔不能小于最短间隔；留空表示不限制。")
        scope = pattern.correlation_scope
        if scope != "global":
            ref = pattern.correlation_source_ref or ""
            resource = resources.get(ref.removeprefix("resource:"))
            expected = {"object": "entity_set", "track": "track_set"}.get(scope)
            valid = (resource and resource.resource_type == "region" and "video" in resource.media_types) if scope == "region" else expected and sources.get(ref) == (expected, "video")
            if not valid:
                add("pattern_identity", pattern.key, "correlation_source_ref", "请选择同媒体、类型兼容的目标、轨迹或区域作为编排关联对象。")
    for resource in document.resources:
        if resource.key in required_resource_keys and resource.key not in completed:
            add("resource_unfinished", resource.key, "resources", f"“{resource.name}”尚未完成标注。")
