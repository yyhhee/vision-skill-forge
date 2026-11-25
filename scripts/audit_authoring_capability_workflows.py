"""Reproducible QA-only capability coverage; never calls planning or vision models.

The two manual documents exercise business configuration, not image-specific
execution rules. Media is explicitly borrowed from a supplied isolated case
matrix. Output labels describe test intent and never imply effect acceptance.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
from pathlib import Path
import sys
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.authoring.compilation import SUPPORTED_CAPABILITIES, compile_draft
from backend.authoring.schema import AuthoringDraft
from core.business_capabilities import build_business_capability_registry
from core.registry import build_default_registry


def atom(key, capability, params, *, name=None, role="support"):
    return {"key": key, "name": name or key, "capability_id": capability, "parameters": params, "role": role}


def result(key, source, kind="entities", name=None):
    return {"key": key, "name": name or key, "source_ref": f"condition:{source}", "result_kind": kind}


def image_workflow():
    nodes = [
        atom("all_objects", "target.detect", {"targets": ["garbage container", "garbage"]}, name="识别容器与散落物"),
        atom("containers", "target.filter_class", {"source": "condition:all_objects", "labels": ["garbage container"], "mode": "include"}, name="保留容器"),
        atom("debris", "target.filter_class", {"source": "condition:all_objects", "labels": ["garbage"], "mode": "include"}, name="保留散落物"),
        atom("gray", "attribute.color", {"source": "condition:containers", "color": "gray", "part": "whole", "verification_logic": "FRACTION_ONLY", "minimum_fraction": 10}, name="灰色占比复核"),
        atom("upright", "attribute.geometry", {"source": "condition:containers", "dimension": "aspect_ratio", "value": "vertical", "operator": ">=", "threshold": 1}, name="竖向容器"),
        atom("closed", "target.detect", {"targets": ["closed garbage container"]}, name="闭合外观证据"),
        atom("same", "subject.same_attributes", {"subject": "condition:containers", "attributes": ["condition:closed"], "minimum_overlap": 30}, name="证据属于同一容器"),
        atom("missing", "subject.missing_equipment", {"subject": "condition:containers", "equipment": "condition:closed", "semantic_evidence": "condition:closed", "verification_mode": "仅模型语义"}, name="缺少闭合证据的容器"),
        atom("near", "spatial.association", {"subject": "condition:debris", "object": "condition:containers", "relation": "near", "threshold": 100}, name="容器附近散落物"),
        atom("within", "spatial.membership", {"source": "condition:near", "scope": "full_frame", "membership": "center", "inside": True}, name="全画面内散落物"),
        atom("merged", "target.merge", {"sources": ["condition:gray", "condition:upright"]}, name="合并复核目标"),
        atom("count", "measure.count", {"source": "condition:within", "scope": "full_frame", "group_by": "total", "operator": ">=", "threshold": 0}, name="散落物数量"),
        atom("statistic", "measure.statistic", {"source": "condition:count", "statistic": "latest", "operator": ">=", "threshold": 0, "unit": "个"}, name="数量比较", role="predicate"),
        atom("event", "event.detect_or_compose", {"source": "condition:within", "scope": "full_frame", "method": "visible_detection", "event_label": "散落物观察事件"}, name="生成观察事件"),
        {"key": "alternatives", "name": "两种证据任选其一", "operator": "OR", "children": [
            atom("positive", "spatial.membership", {"source": "condition:merged", "scope": "full_frame"}, name="存在复核目标", role="predicate"),
            {"key": "negated", "name": "未发现散落物", "operator": "NOT", "children": [
                atom("not_debris", "spatial.membership", {"source": "condition:debris", "scope": "full_frame"}, name="散落物存在", role="predicate"),
            ]},
        ]},
    ]
    return {
        "display_name": "通用能力案例 · 物品复核与统计", "description": "手工能力验收：分类、颜色、尺寸、同主体证据、缺少关联证据、空间关系、计数、统计和事件；AND / OR / NOT 是可编辑业务规则。不是效果合格承诺。",
        "media_requirement": "image", "source_type": "manual",
        "branches": [{"key": "inspection", "name": "物品复核与统计", "media_type": "image", "logic": "AND", "conditions": nodes}],
        "results": [result("gray_results", "gray", name="灰色复核目标"), result("geometry_results", "upright", name="竖向目标"), result("same_results", "same", name="同主体证据目标"), result("missing_results", "missing", name="缺少闭合证据目标"), result("merged_results", "merged", name="合并目标"), result("near_results", "within", name="附近散落物"), result("count_results", "count", "count", "散落物数量"), result("statistic_results", "statistic", "boolean", "数量比较结果"), result("event_results", "event", "events", "观察事件")],
    }


def video_workflow(source_document):
    scene = next(s for s in source_document["scene_profiles"] if s["scene_profile_id"] == source_document.get("active_scene_profile_id"))
    scene = deepcopy(scene)
    video = scene["source_video"]
    scene.update(scene_profile_id="capability_scene", display_name="本次运动样例", collections=[{
        "requirement_id": "reference", "completed": True,
        "items": [{"resource_id": "reference_1", "resource_type": "direction", "display_name": "向右参考方向", "semantic_role": "user_defined", "geometry": {"coordinate_space": "normalized", "points": [[0.2, 0.5], [0.8, 0.5]], "source_width": video["width"], "source_height": video["height"]}}],
    }])
    nodes = [
        atom("vehicle", "target.detect", {"targets": ["car"]}, name="识别车辆"),
        atom("parked", "target.detect", {"targets": ["parked car"]}, name="静止外观证据"),
        atom("tracks", "motion.track", {"source": "condition:vehicle", "match_requirement": 40, "minimum_hits": 1, "missing_frames": 1, "motion_prediction": False}, name="连接同一车辆轨迹"),
        atom("heading", "motion.direction", {"source": "condition:tracks", "scope": "full_frame", "reference": "resource:reference", "relation": "same", "angle": 60, "minimum_displacement": 2}, name="沿参考方向运动"),
        atom("reverse", "motion.wrong_way", {"source": "condition:tracks", "scope": "full_frame", "reference": "resource:reference", "minimum_reverse_angle": 120, "minimum_displacement": 2}, name="相对参考方向逆向"),
        atom("speed", "motion.speed", {"source": "condition:tracks", "scope": "full_frame", "motion_state": "speed", "operator": ">=", "threshold": 0}, name="测量像素速度"),
        atom("state", "state.current", {"source": "condition:tracks", "evidence": "condition:parked", "positive_state": "parked"}, name="逐车辆当前状态"),
        atom("transition", "state.transition", {"source": "condition:state", "from_state": "unknown", "to_state": "parked", "maximum_seconds": 3}, name="观察状态转变"),
        atom("continuous", "motion.speed", {"source": "condition:tracks", "scope": "full_frame", "motion_state": "speed", "operator": ">=", "threshold": 0}, name="同一车辆持续出现", role="predicate"),
        atom("cumulative", "motion.speed", {"source": "condition:tracks", "scope": "full_frame", "motion_state": "speed", "operator": ">=", "threshold": 0}, name="窗口内累计出现"),
        atom("ratio", "motion.speed", {"source": "condition:tracks", "scope": "full_frame", "motion_state": "speed", "operator": ">=", "threshold": 0}, name="窗口内出现占比"),
    ]
    for node in nodes:
        if node["key"] in {"continuous", "cumulative", "ratio"}:
            mode = node["key"]
            node["time"] = {"mode": mode, "duration_seconds": None if mode == "ratio" else 1, "observation_window_seconds": None if mode == "continuous" else 3, "required_ratio": 0.5 if mode == "ratio" else 1, "allowed_gap_seconds": 0, "identity_scope": "track", "identity_source_ref": "condition:tracks"}
    return {
        "display_name": "通用能力案例 · 轨迹状态与时间", "description": "手工能力验收：跟踪、方向、逆向、速度、当前状态、状态转变、持续／累计／窗口占比；参考方向是显式可编辑标注，速度不作为其它条件的隐含门槛。",
        "media_requirement": "video", "source_type": "manual", "active_scene_profile_id": scene["scene_profile_id"],
        "scene_profiles": [scene], "resources": [{"key": "reference", "name": "参考方向", "resource_type": "direction", "semantic_role": "user_defined", "media_types": ["video"], "minimum_items": 1}],
        "execution_settings": {"sample_fps": 1, "max_video_seconds": 3, "max_frames": 3, "max_side": 1024},
        "branches": [{"key": "motion", "name": "轨迹状态与时间", "media_type": "video", "logic": "AND", "conditions": nodes}],
        "results": [result("tracks_output", "tracks", "tracks", "车辆轨迹"), result("heading_output", "heading", "boolean", "同向条件"), result("reverse_output", "reverse", "boolean", "逆向条件"), result("speed_output", "speed", "value", "像素速度"), result("transition_output", "transition", "events", "状态转变事件"), result("continuous_output", "continuous", "events", "持续事件"), result("cumulative_output", "cumulative", "events", "累计事件"), result("ratio_output", "ratio", "events", "窗口占比事件")],
    }


def walk(document):
    def nodes(items):
        for item in items:
            yield item
            yield from nodes(item.get("children", []))
    for branch in document["branches"]:
        yield from nodes(branch["conditions"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default="http://127.0.0.1:6177/api/authoring")
    parser.add_argument("--matrix", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--create-workflows", action="store_true", help="Explicitly create the two manual QA skills; no model calls")
    args = parser.parse_args()
    parsed = urlparse(args.api)
    if parsed.hostname != "127.0.0.1" or parsed.port != 6177 or parsed.path != "/api/authoring":
        parser.error("Only the isolated loopback QA6177 authoring API is allowed.")
    def api(path, body=None):
        req = Request(args.api + path, None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        with urlopen(req, timeout=30) as response:
            return json.load(response)
    ui_catalog = api("/capabilities")["items"]
    registry = build_default_registry()
    catalog = build_business_capability_registry(registry)
    entries, documents, case_rows = json.loads(args.matrix.read_text(encoding="utf-8")), {}, []
    for entry in entries:
        saved = api("/skills/" + entry["skill_id"])
        documents[entry["case_id"]] = saved["document"]
        doc = AuthoringDraft.model_validate(saved["document"])
        report = compile_draft(doc, registry, catalog, media_kind=entry["media_kind"])
        case_rows.append({"case_id": entry["case_id"], "skill_id": saved["skill_id"], "revision": saved["revision"], "media_kind": entry["media_kind"], "explicit_capabilities": sorted({item["capability_id"] for item in walk(saved["document"]) if item.get("capability_id")}), "compile_status": report.status, "issues": [issue.model_dump(mode="json") for issue in report.issues], "atomic_ops": sorted({node.op for node in report.artifact.spec.nodes}) if report.artifact else []})
    workflows = [{"id": "capabilities_image", "media_kind": "image", "media_source_case": "P11_service_area_garbage", "document": image_workflow()}, {"id": "capabilities_video", "media_kind": "video", "media_source_case": "P07_illegal_parking", "document": video_workflow(documents["P07_illegal_parking"])}]
    for entry in workflows:
        doc = AuthoringDraft.model_validate(entry["document"])
        report = compile_draft(doc, registry, catalog, media_kind=entry["media_kind"])
        entry.update(document=doc.model_dump(mode="json"), compile_status=report.status, issues=[i.model_dump(mode="json") for i in report.issues], explicit_capabilities=sorted({n["capability_id"] for n in walk(doc.model_dump(mode="json")) if n.get("capability_id")}))
        if report.status != "compiled":
            raise RuntimeError(f"Manual QA workflow {entry['id']} did not compile: {entry['issues']}")
        if args.create_workflows:
            saved = api("/skills/from-draft", {"creation_id": uuid4().hex, "document": entry["document"]})
            entry.update(skill_id=saved["skill_id"], revision=saved["revision"])
    coverage = [{"capability_id": cid, "display_name": catalog.require(cid).display_name, "preset_cases": [entry["case_id"] for entry in case_rows if cid in entry["explicit_capabilities"]], "manual_workflows": [entry["id"] for entry in workflows if cid in entry["explicit_capabilities"] or (cid == "temporal.persist" and any((n.get("time") or {}).get("mode", "immediate") != "immediate" for n in walk(entry["document"])))], "ui_entry": "条件/分支时间设置" if cid == "temporal.persist" else "条件能力选择", "ui_parameter_editors": sorted({p.editor for p in catalog.require(cid).parameters}), "ui_operated": False, "effect_accepted": False} for cid in SUPPORTED_CAPABILITIES]
    args.output_dir.mkdir(parents=True, exist_ok=True)
    for name, value in [("capability-coverage.json", {"compiler_supported_business_capabilities": len(SUPPORTED_CAPABILITIES), "ui_condition_catalog_count": len(ui_catalog), "ui_condition_catalog_ids": [entry["capability_id"] for entry in ui_catalog], "registered_atomic_count": len(registry.definitions()), "preset_explicitly_covered": sum(bool(row["preset_cases"]) for row in coverage), "manual_explicitly_covered": sum(bool(row["manual_workflows"]) for row in coverage), "cases": case_rows, "capabilities": coverage, "models_called": 0, "boundary": "Compilation and explicit AST coverage only; UI operations and real effects need separate evidence."}), ("manual-workflow-matrix.json", workflows)]:
        (args.output_dir / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"cases": len(case_rows), "preset_explicitly_covered": sum(bool(row["preset_cases"]) for row in coverage), "supported": len(coverage), "manual_explicitly_covered": sum(bool(row["manual_workflows"]) for row in coverage), "workflows": [{"id": entry["id"], "status": entry["compile_status"], "skill_id": entry.get("skill_id")} for entry in workflows]}, ensure_ascii=True))


if __name__ == "__main__":
    main()
