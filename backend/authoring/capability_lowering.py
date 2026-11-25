"""Explicit adapters for registered business capabilities.

This module consumes the same business AST as the editor. It never repairs the
AST, invents missing objects, inspects case names, or calls a language model.
"""
from __future__ import annotations

import hashlib
import math
import re
from typing import Any

from core.region_geometry import positive_area_overlap

from .schema import AuthoringCondition


EXPANDED_CAPABILITIES = (
    "target.merge", "attribute.color", "attribute.geometry", "subject.same_attributes",
    "subject.missing_equipment", "spatial.association", "measure.statistic",
    "motion.track", "motion.direction", "motion.wrong_way", "motion.speed",
    "state.current", "state.transition", "event.detect_or_compose", "temporal.persist",
)


def _value(node: Any, *, labels: tuple[str, ...] = (), predicate: str | None = None):
    from .compilation import Value
    return Value(node.node_id, node.output_type, predicate, labels)


def _block(owner: str, field: str, message: str):
    from .compilation import LoweringBlocked
    raise LoweringBlocked(owner.removeprefix("condition:").removeprefix("branch:"), field, message)


def _source(lowerer, params: dict[str, Any], name: str, ref: str, allowed: set[str] | None = None):
    source = params.get(name)
    if not isinstance(source, str) or not source:
        _block(ref, f"parameters.{name}", "请选择一个明确的已有来源；不会根据名称猜测。")
    value = lowerer.source(source)
    if allowed and value.output_type not in allowed:
        _block(ref, f"parameters.{name}", "实际来源类型不兼容，请选择所需的目标、轨迹或数值来源。")
    return value


def _objects(lowerer, value, ref: str):
    if value.output_type == "TrackSet":
        node = lowerer.add("objects.from_tracks@1.0", ref, {"tracks": f"${value.node_id}"}, {"selection": "all"})
        return _value(node, labels=value.labels)
    if value.output_type not in {"ObjectSet", "EntitySet"}:
        _block(ref, "source_ref", "这个条件需要目标实体；数值、状态和事件不能自动当作检测框。")
    return value


def as_condition(lowerer, value, owner: str, scope: str = "global"):
    """Keep explicit comparisons; countable existence uses declared identity."""
    if value.predicate:
        from .compilation import Value
        return Value(value.predicate, "ConditionSet")
    if value.output_type == "ConditionSet":
        return value
    if value.output_type == "EventSet":
        if lowerer.frames is None:
            _block(owner, "source_ref", "事件的真假状态需要实际输入画面时间，不能当作第0秒的检测框。")
        return lowerer.add("event.to_condition@1.0", owner, {"events": f"${value.node_id}", "frames": f"${lowerer.frames.node_id}"}, {"scope": scope})
    if value.output_type in {"ObjectSet", "EntitySet", "TrackSet", "PairSet", "ScopedSet"}:
        inputs = {"sets": f"${value.node_id}"}
        if scope == "global" and lowerer.frames:
            inputs["frames"] = f"${lowerer.frames.node_id}"
        return lowerer.add("reduce.exists@1.0", owner, inputs, {"scope": scope})
    _block(owner, "source_ref", "来源必须先配置显式比较；不能把数值或未知状态当作真值。")


def _apply(lowerer, objects, condition, ref: str):
    value = lowerer.add("filter.apply@1.0", ref, {"objects": f"${objects.node_id}", "condition": f"${condition.node_id}"}, {"output_label": None})
    return _value(value, labels=objects.labels)


def _model_evidence(lowerer, phrase: str, ref: str):
    if not isinstance(phrase, str) or not phrase.strip() or any(mark in phrase for mark in ",;，；\r\n"):
        _block(ref, "parameters", "语义证据需要一条完整可见短语，不接受枚举或空描述。")
    # An independently declared detector may already own this exact phrase.
    # Reuse that source; mapping the same model phrase to a second internal
    # category would steal the first category's boxes in phrase_to_label.
    for declared_ref, declared in lowerer.conditions.items():
        if declared.operator != "ATOM" or declared.capability_id != "target.detect":
            continue
        target_names = declared.parameters.get("targets") or []
        descriptions = [declared.parameters["phrases"]] if declared.parameters.get("phrases") else target_names
        if phrase not in descriptions:
            continue
        existing = lowerer.source(declared_ref)
        if len(descriptions) == 1:
            return existing
        return lowerer.add("objects.filter_by_phrase@1.0", ref, {"objects": f"${existing.node_id}"}, {"phrases": [phrase], "mode": "include"})
    label = "evidence_" + hashlib.sha256(phrase.encode("utf-8")).hexdigest()[:16]
    synthetic = AuthoringCondition(key=label, name=phrase, capability_id="target.detect", parameters={"targets": [label], "phrases": phrase})
    # It joins the same shared grounding node, so independent semantic evidence
    # remains one batched request per frame when tiling is disabled.
    return lowerer.atom(synthetic, ref)


def _base_phrases(lowerer, reference: str, seen: set[str] | None = None) -> list[str]:
    seen = set() if seen is None else seen
    if reference in seen:
        return []
    seen.add(reference)
    condition = lowerer.conditions.get(reference)
    if condition is None:
        branch = lowerer.branches.get(reference)
        if branch and len(branch.conditions) == 1:
            return _base_phrases(lowerer, f"condition:{branch.conditions[0].key}", seen)
        return []
    if condition.operator != "ATOM":
        return []
    if condition.capability_id == "target.detect":
        p = condition.parameters
        if isinstance(p.get("phrases"), str) and p["phrases"]:
            return [p["phrases"]]
        return list(p.get("targets") or [])
    for field in ("source", "subject"):
        if isinstance(condition.parameters.get(field), str):
            return _base_phrases(lowerer, condition.parameters[field], seen)
    return []


def _merge(lowerer, values: list[Any], ref: str):
    if len(values) == 1:
        return values[0]
    return lowerer.add("objects.merge@1.0", ref, {"objects": [f"${value.node_id}" for value in values]})


def _tracks(lowerer, objects, ref: str, params: dict[str, Any]):
    # Tracking assigns track IDs. An explicit copy node prevents another branch
    # from inheriting this branch's mutations through shared detections.
    copied = lowerer.add("objects.copy@1.0", ref, {"objects": f"${objects.node_id}"})
    return lowerer.add("track.iou@1.1", ref, {"objects": f"${copied.node_id}"}, params)


def _scoped_tracks(lowerer, tracks, scope: str, ref: str):
    if scope == "full_frame":
        return tracks
    regions = lowerer.regions(scope, ref)
    condition = lowerer.add("spatial.inside@1.0", ref, {"objects": f"${tracks.node_id}", "region": f"${regions.node_id}"}, {"mode": "center"})
    return lowerer.add("tracks.filter@1.0", ref, {"tracks": f"${tracks.node_id}", "condition": f"${condition.node_id}"}, {"history_mode": "matching_samples"})


def lower_capability(lowerer, condition: AuthoringCondition, ref: str, params: dict[str, Any]):
    """Return a compiled Value, or None for a capability handled elsewhere."""
    cap, p = condition.capability_id, params
    if cap not in EXPANDED_CAPABILITIES:
        return None
    if cap == "target.merge":
        references = p.get("sources")
        if not isinstance(references, list) or not references or any(
            not isinstance(source, str) or not source.strip() for source in references
        ):
            _block(ref, "parameters.sources", "请选择至少一个明确的目标或轨迹来源列表；真假逻辑结果不能充当实体集合。")
        sources = [_objects(lowerer, lowerer.source(source), ref) for source in references]
        merged = lowerer.add("objects.merge@1.0", ref, {"objects": [f"${source.node_id}" for source in sources]})
        deduplicated = lowerer.add("objects.deduplicate@1.0", ref, {"objects": f"${merged.node_id}"}, lowerer.draft.execution_settings.dedup_params())
        labels = tuple(dict.fromkeys(label for source in sources for label in source.labels))
        return _value(deduplicated, labels=labels)
    if cap == "attribute.color":
        upstream = _objects(lowerer, _source(lowerer, p, "source", ref), ref)
        if lowerer.frames is None:
            _block(ref, "source_ref", "颜色复核缺少实际输入画面。")
        part = p["part"]
        regions = {"whole": [0, 0, 1, 1], "upper_clothing": [0, 0.15, 1, 0.7], "lower_clothing": [0, 0.45, 1, 1]}
        if part not in regions:
            _block(ref, "parameters.part", "所选判断部位尚未定义。")
        mode = p["verification_logic"]
        if mode not in {"AND", "OR", "FRACTION_ONLY", "SEMANTIC_ONLY"}:
            _block(ref, "parameters.verification_logic", "请选择明确的证据组合方式。")
        proofs = []
        if mode != "SEMANTIC_ONLY":
            proofs.append(lowerer.add("visual.color_fraction@1.0", ref, {"frames": f"${lowerer.frames.node_id}", "objects": f"${upstream.node_id}"}, {"color": p["color"], "subject_region": regions[part], "min_fraction": float(p["minimum_fraction"]) / 100, "selection_mode": "fraction", "color_tolerance": "strict"}))
        if mode != "FRACTION_ONLY":
            phrases = _base_phrases(lowerer, p["source"])
            if part == "whole":
                if not phrases:
                    _block(ref, "parameters.source", "整体颜色的模型证据需要明确的基础检测短语，请连接检测目标来源。")
                evidence_phrases = [f"{p['color']} {phrase}" for phrase in phrases]
            else:
                evidence_phrases = [f"{p['color']} {'upper' if part == 'upper_clothing' else 'lower'} clothing"]
            evidence = _merge(lowerer, [_model_evidence(lowerer, phrase, ref) for phrase in evidence_phrases], ref)
            proofs.append(lowerer.add("spatial.associate@1.0", ref, {"subjects": f"${upstream.node_id}", "objects": f"${evidence.node_id}"}, {"relation": "best_owner", "threshold": 0.1}))
        proof = proofs[0] if len(proofs) == 1 else lowerer.add("logic.all@1.0" if mode == "AND" else "logic.any@1.0", ref, {"conditions": [f"${value.node_id}" for value in proofs]}, {"combine_scope": "by_key"})
        return _apply(lowerer, upstream, proof, ref)
    if cap == "attribute.geometry":
        upstream = _objects(lowerer, _source(lowerer, p, "source", ref), ref)
        allowed = {"size": {"small", "medium", "large"}, "position": {"left", "center", "right", "top", "middle", "bottom"}, "aspect_ratio": {"horizontal", "vertical"}}
        dimension, value = p["dimension"], p.get("value")
        if value not in allowed.get(dimension, set()):
            _block(ref, "parameters.value", "请明确选择期望的尺寸、位置或宽高比特征。")
        if p.get("operator", ">=") != ">=":
            _block(ref, "parameters.operator", "这个定性几何能力使用所选特征定义；不支持额外改变数值比较方向。")
        if dimension != "aspect_ratio" and p.get("threshold", 1) != 1:
            _block(ref, "parameters.threshold", "尺寸或位置特征没有对应的数值阈值，不能忽略所填写数值。")
        options = {"dimension": dimension, "value": value}
        if dimension == "aspect_ratio":
            options["aspect_ratio_threshold"] = float(p["threshold"])
        proof = lowerer.add("visual.geometry@1.0", ref, {"objects": f"${upstream.node_id}"}, options)
        return _apply(lowerer, upstream, proof, ref)
    if cap == "subject.same_attributes":
        subject = _objects(lowerer, _source(lowerer, p, "subject", ref), ref)
        if not isinstance(p["attributes"], list) or not p["attributes"]:
            _block(ref, "parameters.attributes", "请明确选择至少一项属性证据。")
        current = subject
        for source_ref in p["attributes"]:
            evidence = _objects(lowerer, lowerer.source(source_ref), ref)
            proof = lowerer.add("spatial.associate@1.0", ref, {"subjects": f"${subject.node_id}", "objects": f"${evidence.node_id}"}, {"relation": "best_owner", "threshold": float(p["minimum_overlap"]) / 100})
            current = _apply(lowerer, current, proof, ref)
        return current
    if cap == "subject.missing_equipment":
        subject = _objects(lowerer, _source(lowerer, p, "subject", ref), ref)
        mode = p["verification_mode"]
        semantic = None
        if p.get("semantic_evidence"):
            semantic = _objects(lowerer, _source(lowerer, p, "semantic_evidence", ref), ref)
        elif p.get("positive_semantic_phrase"):
            phrase = p["positive_semantic_phrase"]
            if re.search(r"\b(?:not|without|no)\b", phrase, re.IGNORECASE):
                _block(ref, "parameters.positive_semantic_phrase", "这里需要正向可见语义，缺失判断在外层执行。")
            semantic = _model_evidence(lowerer, phrase, ref)
        semantic_proof = lowerer.add("spatial.associate@1.0", ref, {"subjects": f"${subject.node_id}", "objects": f"${semantic.node_id}"}, {"relation": "mutual_match", "threshold": 0.5}) if semantic else None
        if mode not in {"模型语义优先", "仅模型语义", "仅关系复核", "模型语义且关系复核", "模型语义或关系复核"}:
            _block(ref, "parameters.verification_mode", "证据采用方式未注册。")
        proofs = []
        if mode != "仅关系复核":
            if semantic_proof is None:
                _block(ref, "parameters.semantic_evidence", "请提供正向模型证据或明确的正向短语；不会从关联物名称猜测连接、佩戴或装载语义。")
            proofs.append(semantic_proof)
        if mode in {"仅关系复核", "模型语义且关系复核", "模型语义或关系复核"}:
            locations = {"head": [0, 0, 1, 0.35], "upper_body": [0, 0.15, 1, 0.75], "lower_body": [0, 0.45, 1, 1], "hands": [0, 0.25, 1, 0.85], "feet": [0, 0.7, 1, 1], "whole": [0, 0, 1, 1]}
            location = p["wear_location"]
            if location == "auto":
                _block(ref, "parameters.wear_location", "关系复核需要明确关联位置；不能根据案例或关联物名称自动猜测。")
            equipment = _objects(lowerer, _source(lowerer, p, "equipment", ref), ref)
            if location not in locations:
                _block(ref, "parameters.wear_location", "关联位置尚未定义。")
            relation = {"relation": "contains", "threshold": float(p["association"]) / 100} if location == "whole" else {"relation": "center_in_subject_region", "subject_region": locations[location]}
            relation_proof = lowerer.add("spatial.associate@1.0", ref, {"subjects": f"${subject.node_id}", "objects": f"${equipment.node_id}"}, relation)
            if location != "whole":
                coverage_proof = lowerer.add("spatial.associate@1.0", ref, {"subjects": f"${subject.node_id}", "objects": f"${equipment.node_id}"}, {"relation": "contains", "threshold": float(p["association"]) / 100})
                relation_proof = lowerer.add("logic.all@1.0", ref, {"conditions": [f"${relation_proof.node_id}", f"${coverage_proof.node_id}"]}, {"combine_scope": "by_key"})
            proofs.append(relation_proof)
        present = proofs[0] if len(proofs) == 1 else lowerer.add("logic.any@1.0" if mode == "模型语义或关系复核" else "logic.all@1.0", ref, {"conditions": [f"${value.node_id}" for value in proofs]}, {"combine_scope": "by_key"})
        missing = lowerer.add("logic.not@1.0", ref, {"condition": f"${present.node_id}"})
        return _apply(lowerer, subject, missing, ref)
    if cap == "spatial.association":
        subject = _objects(lowerer, _source(lowerer, p, "subject", ref), ref)
        other = _objects(lowerer, _source(lowerer, p, "object", ref), ref)
        metric = {"overlap": "iou", "contains": "object_coverage", "inside": "subject_coverage", "near": "center_distance", "bidirectional": "subject_coverage"}[p["relation"]]
        pairs = lowerer.add("pairs.build@1.0", ref, {"subjects": f"${subject.node_id}", "objects": f"${other.node_id}"})
        measured = lowerer.add("pairs.measure@1.0", ref, {"pairs": f"${pairs.node_id}"})
        matched = lowerer.add("pairs.filter@1.0", ref, {"pairs": f"${measured.node_id}"}, {"metric": metric, "operator": "<=" if p["relation"] == "near" else ">=", "threshold": float(p["threshold"]) / 100})
        if p["relation"] == "bidirectional":
            matched = lowerer.add("pairs.filter@1.0", ref, {"pairs": f"${matched.node_id}"}, {"metric": "object_coverage", "operator": ">=", "threshold": float(p["threshold"]) / 100})
        result = lowerer.add("set.semi_join@1.0", ref, {"subjects": f"${subject.node_id}", "pairs": f"${matched.node_id}"})
        return _value(result, labels=subject.labels)
    if cap == "measure.statistic":
        upstream = _source(lowerer, p, "source", ref, {"ScalarSet"})
        statistic = upstream if p["statistic"] == "latest" else lowerer.add("reduce.statistic@1.0", ref, {"values": f"${upstream.node_id}"}, {"statistic": p["statistic"]})
        proof = lowerer.add("logic.compare@1.0", ref, {"left": f"${statistic.node_id}"}, {"operator": p["operator"], "value": p["threshold"]})
        return _value(proof)
    if cap == "motion.track":
        upstream = _objects(lowerer, _source(lowerer, p, "source", ref), ref)
        tracks = _tracks(lowerer, upstream, ref, {"iou_threshold": float(p["match_requirement"]) / 100, "max_missing_frames": int(p["missing_frames"]), "motion_prediction": p["motion_prediction"]})
        confirmed = lowerer.add("track.confirm@1.0", ref, {"tracks": f"${tracks.node_id}"}, {"min_hits": int(p["minimum_hits"]), "min_span_seconds": 0})
        return _value(confirmed, labels=upstream.labels)
    if cap in {"motion.direction", "motion.wrong_way"}:
        source = _source(lowerer, p, "source", ref)
        if cap == "motion.wrong_way" and source.output_type != "TrackSet":
            source = _tracks(lowerer, _objects(lowerer, source, ref), ref, {"motion_prediction": p["motion_prediction"]})
        if source.output_type != "TrackSet":
            _block(ref, "parameters.source", "运动方向需要明确的轨迹来源。")
        tracks = _scoped_tracks(lowerer, source, p["scope"], ref)
        headings = lowerer.add("measure.heading@1.1", ref, {"tracks": f"${tracks.node_id}"}, {"min_displacement_ratio": float(p["minimum_displacement"]) / 100, "min_displacement_box_ratio": float(p["small_target_displacement_ratio"]) / 100})
        if not hasattr(lowerer, "directions"):
            _block(ref, "parameters.reference", "方向资源尚未接入此编译器。")
        directions = lowerer.directions(p["reference"], ref)
        reference_key = p["reference"].removeprefix("resource:")
        direction_resource = next((resource for resource in lowerer.draft.resources if resource.key == reference_key), None)
        if p["scope"] != "full_frame":
            region_key = p["scope"].removeprefix("resource:")
            if direction_resource is None or direction_resource.paired_region_key != region_key:
                _block(ref, "parameters.reference", "所选方向必须与当前判断的区域集合配对；请逐区域选择对应箭头，不能借用其它区域的方向。")
            if lowerer.scene:
                region_items = lowerer.scene.regions.get(region_key, [])
                for index, region in enumerate(region_items):
                    for other in region_items[index + 1:]:
                        try:
                            overlaps = positive_area_overlap(region["points"], other["points"])
                        except ValueError as exc:
                            _block(ref, "parameters.scope", str(exc))
                        if overlaps:
                            _block(ref, "parameters.scope", f"方向判断的区域“{region['label']}”与“{other['label']}”存在面积重叠，同一目标可能对应多条方向。请调整边界；区域可以共边或接触，但不能以顺序猜测归属。")
        elif lowerer.scene and len(lowerer.scene.directions.get(reference_key, [])) != 1:
            _block(ref, "parameters.reference", "全画面方向判断只能选择一个明确的参考方向。多个方向须选择对应区域集合，不能按顺序取最后一条。")
        opposite = cap == "motion.wrong_way" or p.get("relation") == "opposite"
        angle = p["minimum_reverse_angle"] if cap == "motion.wrong_way" else p["angle"]
        threshold = math.cos(math.radians(float(angle)))
        if p["scope"] != "full_frame":
            regions = lowerer.regions(p["scope"], ref)
            return lowerer.add("logic.heading_by_lane@1.0", ref, {"tracks": f"${tracks.node_id}", "headings": f"${headings.node_id}", "lanes": f"${regions.node_id}", "references": f"${directions.node_id}"}, {"threshold": threshold, "membership_mode": "sample_center", "relation": "opposite" if opposite else "aligned"})
        return lowerer.add("logic.compare@1.0", ref, {"left": f"${headings.node_id}", "right": f"${directions.node_id}"}, {"operator": "opposite_direction" if opposite else "aligned_direction", "threshold": threshold})
    if cap == "motion.speed":
        source = _source(lowerer, p, "source", ref, {"TrackSet"})
        if p["motion_state"] == "dwell":
            _block(ref, "parameters.motion_state", "停留需要明确的区域与持续时间；请用区域条件和分支时间表达，不会擅自增加速度门槛。")
        if p["motion_state"] == "stationary" and p["operator"] not in {"<", "<=", "=="}:
            _block(ref, "parameters.operator", "静止需要明确的不超过速度门槛，不能使用大于或至少速度比较。")
        tracks = _scoped_tracks(lowerer, source, p["scope"], ref)
        speed = lowerer.add("measure.speed@1.0", ref, {"tracks": f"${tracks.node_id}"})
        proof = lowerer.add("logic.compare@1.0", ref, {"left": f"${speed.node_id}"}, {"operator": p["operator"], "value": p["threshold"]})
        return _value(speed, predicate=proof.node_id)
    if cap == "state.current":
        subject = _objects(lowerer, _source(lowerer, p, "source", ref), ref)
        evidence = _objects(lowerer, _source(lowerer, p, "evidence", ref), ref)
        proof = lowerer.add("spatial.associate@1.0", ref, {"subjects": f"${subject.node_id}", "objects": f"${evidence.node_id}"}, {"relation": "best_owner", "threshold": 0.3})
        positive = _apply(lowerer, subject, proof, ref)
        positive = lowerer.add("objects.relabel@1.0", ref, {"objects": f"${positive.node_id}"}, {"label": p["positive_state"]})
        absent = lowerer.add("logic.not@1.0", ref, {"condition": f"${proof.node_id}"})
        unknown = _apply(lowerer, subject, absent, ref)
        unknown = lowerer.add("objects.relabel@1.0", ref, {"objects": f"${unknown.node_id}"}, {"label": "__unconfirmed_state__"})
        all_subjects = _merge(lowerer, [positive, unknown], ref)
        return lowerer.add("state.detect@1.0", ref, {"entities": f"${all_subjects.node_id}"}, {"evidence_mode": "label", "state_labels": {p["positive_state"]: p["positive_state"]}, "default_state": "unknown", "positive_state": p["positive_state"]})
    if cap == "state.transition":
        states = _source(lowerer, p, "source", ref, {"StateSet"})
        if p["maximum_seconds"] is None:
            _block(ref, "parameters.maximum_seconds", "请明确最长转变时间，不能用未显示的默认时限替代。")
        changed = lowerer.add("state.transition@1.0", ref, {"states": f"${states.node_id}"}, {"from_state": p["from_state"], "to_state": p["to_state"], "max_seconds": float(p["maximum_seconds"])})
        return lowerer.add("temporal.qualify@1.0", ref, {"condition": f"${changed.node_id}"}, {"mode": "immediate", "identity_scope": "source"})
    if cap == "event.detect_or_compose":
        value = _source(lowerer, p, "source", ref)
        if p["scope"] != "full_frame":
            if value.output_type not in {"ObjectSet", "EntitySet"}:
                _block(ref, "parameters.scope", "事件来源没有可定位目标，不能把所选区域忽略或当成全图。")
            regions = lowerer.regions(p["scope"], ref)
            value = lowerer.add("objects.filter_by_regions@1.1", ref, {"objects": f"${value.node_id}", "regions": f"${regions.node_id}"})
        if value.output_type == "EventSet":
            return lowerer.add("event.relabel@1.0", ref, {"events": f"${value.node_id}"}, {"label": p["event_label"]})
        if p["method"] == "state_transition":
            _block(ref, "parameters.source", "状态转变事件需要连接实际状态转变结果；不能用当前外观替代状态变化。")
        condition_value = as_condition(lowerer, value, ref)
        return lowerer.add("event.from_condition@1.0", ref, {"condition": f"${condition_value.node_id}"}, {"seconds": 0, "scope": "global", "gap_tolerance_seconds": 0, "trigger_mode": "once", "label": p["event_label"]})
    if cap == "temporal.persist":
        value = _source(lowerer, p, "source", ref)
        scope = p["identity_scope"]
        predicate = as_condition(lowerer, value, ref, "global" if scope == "global" else "entity")
        window = p["window"]
        if p["mode"] in {"cumulative", "ratio"} and (window is None or float(window) <= 0):
            _block(ref, "parameters.window", "累计或窗口占比需要明确的大于零的观察窗口。")
        return lowerer.add("temporal.qualify@1.1", ref, {"condition": f"${predicate.node_id}"}, {"mode": p["mode"], "duration_seconds": float(p["duration"]) if p["mode"] != "ratio" else 0, "allowed_gap_seconds": float(p["allowed_gap"]), "window_seconds": window, "required_ratio": float(p["required_ratio"]), "identity_scope": scope})
    return None


def lower_timing(lowerer, value, owner: str, time=None, validity=None):
    """Attach only explicitly configured qualifications; no repeated hidden timer."""
    if time is not None and time.mode == "immediate" and (
        time.duration_seconds not in {None, 0} or time.observation_window_seconds is not None
        or time.allowed_gap_seconds != 0 or time.required_ratio != 1
        or time.identity_scope != "global" or time.identity_source_ref
    ):
        _block(owner, "time", "立即判断还保留了持续、窗口或身份配置；请明确清理无效字段或切换时间方式，不能忽略它们。")
    if time is not None and time.mode != "immediate":
        if time.mode == "continuous" and (time.observation_window_seconds is not None or time.required_ratio != 1):
            _block(owner, "time", "连续持续不使用观察窗口或窗口占比；请明确清理这些配置。")
        if time.mode in {"cumulative", "ratio"} and time.allowed_gap_seconds:
            _block(owner, "time.allowed_gap_seconds", "累计与窗口占比的间断由窗口计算，不支持额外中断容忍；请设为0，不能忽略所填值。")
        if time.mode == "ratio" and time.duration_seconds not in {None, 0}:
            _block(owner, "time.duration_seconds", "窗口占比不使用额外持续时长；请清空该字段。")
        scope = time.identity_scope
        if time.identity_source_ref and scope == "region":
            regions = lowerer.regions(time.identity_source_ref, owner)
            if not _preserves_region(lowerer, value.predicate or value.node_id, regions.node_id):
                _block(owner, "time.identity_source_ref", "当前结果没有保留所选区域的独立标识；请使用逐区域计数或逐区域方向条件，不能把全图结果分摊到各区域。")
        elif time.identity_source_ref:
            identity = lowerer.source(time.identity_source_ref)
            if scope == "global" or not _preserves_identity(lowerer, value.predicate or value.node_id, identity.node_id):
                _block(owner, "time.identity_source_ref", "当前条件没有保留所选身份来源的逐项标识；请连接对应轨迹或使用同主体条件，不能把全局结果分摊给各目标。")
            if scope == "object" and identity.output_type != "TrackSet" and not any(
                _preserves_identity(lowerer, identity.node_id, node.id) for node in lowerer.nodes
                if lowerer.registry.require(node.op).output_type == "TrackSet"
            ):
                _block(owner, "time.identity_source_ref", "逐帧独立检测框不是持续身份；请先创建轨迹，再按同一目标计时。")
        elif scope in {"object", "track", "pair"}:
            identities = [node.id for node in lowerer.nodes if lowerer.registry.require(node.op).output_type in {"TrackSet", "PairSet"}]
            if not any(_preserves_identity(lowerer, value.predicate or value.node_id, identity) for identity in identities):
                _block(owner, "time.identity_source_ref", "跨帧按同一目标计时需要明确轨迹或目标对来源，不能用各帧独立检测框冒充持续身份。")
        predicate = as_condition(lowerer, value, owner, "global" if scope == "global" else "entity")
        value = lowerer.add("temporal.qualify@1.1", owner, {"condition": f"${predicate.node_id}"}, {"mode": time.mode, "duration_seconds": float(time.duration_seconds or 0), "allowed_gap_seconds": float(time.allowed_gap_seconds), "window_seconds": time.observation_window_seconds, "required_ratio": time.required_ratio, "identity_scope": scope})
    if validity is not None and validity.mode == "current_frame" and validity.seconds is not None:
        _block(owner, "validity.seconds", "仅当前画面有效不使用保持时长；请清空该字段。")
    if validity is not None and validity.mode != "current_frame":
        if validity.mode == "until_end":
            _block(owner, "validity", "有效至媒体结束尚未有带媒体终点的原子表示，不能用任意保持时间替代。")
        if value.output_type != "ConditionSet":
            _block(owner, "validity", "保持设置需要逐帧条件；实际事件已有自身起止时间，不能重复保持。")
        value = lowerer.add("temporal.hold@1.0", owner, {"condition": f"${value.node_id}"}, {"seconds": float(validity.seconds), "value": True})
    return value


def _preserves_identity(lowerer, node_id: str, identity_id: str, seen: set[str] | None = None) -> bool:
    if node_id == identity_id:
        return True
    seen = set() if seen is None else seen
    if node_id in seen:
        return False
    seen.add(node_id)
    node = next((item for item in lowerer.nodes if item.id == node_id), None)
    if node is None:
        return False
    port = {
        "objects.from_tracks": "tracks", "objects.relabel": "objects", "objects.filter_by_label": "objects",
        "objects.filter_by_regions": "objects", "filter.apply": "objects", "tracks.filter": "tracks",
        "tracks.filter_by_events": "tracks", "track.confirm": "tracks", "measure.speed": "tracks",
        "measure.heading": "tracks", "visual.geometry": "objects", "visual.color_fraction": "objects",
        "spatial.associate": "subjects", "logic.compare": "left", "logic.not": "condition",
        "logic.heading_by_lane": "tracks",
    }.get(node.op.split("@")[0])
    if node.op.startswith("reduce.exists@") and node.params.get("scope") == "entity":
        port = "sets"
    if port and isinstance(node.inputs.get(port), str):
        return _preserves_identity(lowerer, node.inputs[port].removeprefix("$"), identity_id, seen)
    if node.op.startswith(("logic.all@", "logic.any@", "reduce.quantify@")) and node.params.get("combine_scope", "by_key") == "by_key":
        refs = node.inputs.get("conditions", [])
        refs = refs if isinstance(refs, list) else [refs]
        return bool(refs) and all(_preserves_identity(lowerer, ref.removeprefix("$"), identity_id, set(seen)) for ref in refs)
    return False


def _preserves_region(lowerer, node_id: str, region_id: str, seen: set[str] | None = None) -> bool:
    seen = set() if seen is None else seen
    if node_id in seen:
        return False
    seen.add(node_id)
    node = next((item for item in lowerer.nodes if item.id == node_id), None)
    if node is None:
        return False
    if node.op.startswith("measure.region_count@"):
        return node.inputs.get("regions") == f"${region_id}"
    if node.op.startswith("logic.heading_by_lane@"):
        return node.inputs.get("lanes") == f"${region_id}"
    if node.op.startswith(("logic.all@", "logic.any@", "reduce.quantify@")) and node.params.get("combine_scope", "by_key") == "by_key":
        refs = node.inputs.get("conditions", [])
        refs = refs if isinstance(refs, list) else [refs]
        return bool(refs) and all(_preserves_region(lowerer, ref.removeprefix("$"), region_id, set(seen)) for ref in refs)
    port = "left" if node.op.startswith("logic.compare@") else "condition" if node.op.startswith("logic.not@") else None
    if port and isinstance(node.inputs.get(port), str):
        return _preserves_region(lowerer, node.inputs[port].removeprefix("$"), region_id, seen)
    return False


__all__ = ["EXPANDED_CAPABILITIES", "as_condition", "lower_capability", "lower_timing"]
