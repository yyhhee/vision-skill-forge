"""Fail-closed image lowering to the existing atomic graph, without a planner.

This is a compile check, not publication or runtime integration. The artifact
contains the exact draft and registry fingerprints; no semantic repair occurs.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import Field

from core.business_capabilities import BusinessCapabilityRegistry
from core.editor_schema import TriggerPolicy
from core.registry import OperatorRegistry
from core.schema import SkillInput, SkillNode, StrictModel, VisualSkillSpec
from core.validator import validate_skill

from .capability_lowering import (
    EXPANDED_CAPABILITIES,
    as_condition,
    lower_capability,
    lower_timing,
)
from .resource_dependencies import collect_resource_dependencies
from .scene_binding import BoundScene, SceneBindingError, bind_scene
from .schema import (
    AuthoringCondition,
    AuthoringDraft,
    AuthoringTime,
    AuthoringValidity,
    DraftIssue,
)
from .validation import validate_draft

COMPILER_VERSION = "authoring-media.14"
SUPPORTED_CAPABILITIES = (
    "target.detect",
    "target.filter_class",
    "spatial.membership",
    "measure.count",
) + EXPANDED_CAPABILITIES


def fingerprint(value: Any) -> str:
    """Hash canonical JSON without clocks, database revisions or machine paths."""
    encoded = json.dumps(
        value,
        sort_keys=True,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def direct_event_count(node_id: str, nodes: dict[str, SkillNode]) -> SkillNode | None:
    """A narrow causal proof, not an ancestor/source-metadata heuristic.

    Until logic/join/statistic nodes provide explicit per-result contribution
    proofs, their upstream counts cannot be painted as alarm objects. The
    independent count result remains renderable regardless of this proof.
    """
    seen = set()
    transparent = {"event.relabel@1.0": "events", "temporal.qualify@1.1": "condition"}
    while node_id not in seen and node_id in nodes:
        seen.add(node_id)
        node = nodes[node_id]
        port = transparent.get(node.op)
        if port is not None:
            ref = node.inputs.get(port)
            if not isinstance(ref, str) or not ref.startswith("$"):
                return None
            node_id = ref[1:]
            continue
        if node.op != "logic.compare@1.0" or "right" in node.inputs:
            return None
        ref = node.inputs.get("left")
        count = nodes.get(ref[1:]) if isinstance(ref, str) and ref.startswith("$") else None
        return count if count is not None and count.op in {"measure.region_count@1.2", "measure.count@1.1"} else None
    return None


class CompilationArtifact(StrictModel):
    compiler_version: str = COMPILER_VERSION
    document_hash: str
    registry_hash: str
    plan_hash: str
    spec: VisualSkillSpec
    source_nodes: dict[str, str]
    node_sources: dict[str, list[str]]
    output_bindings: list[dict[str, Any]]
    draft_snapshot: AuthoringDraft
    process_bindings: list[dict[str, Any]] = Field(default_factory=list)


class CompilationReport(StrictModel):
    status: Literal["compiled", "blocked"]
    document_hash: str
    compiler_version: str = COMPILER_VERSION
    can_run: Literal[False] = False
    models_called: Literal[False] = False
    supported_features: list[str] = Field(default_factory=list)
    issues: list[DraftIssue] = Field(default_factory=list)
    artifact: CompilationArtifact | None = None
    boundary: str = "仅完成原子计划编译检查；未保存、发布或调用视觉模型。真实图片或视频验证须单独开始。"


@dataclass(frozen=True)
class Value:
    """Typed graph result, optionally accompanied by an explicit comparison."""

    node_id: str
    output_type: str
    predicate: str | None = None
    labels: tuple[str, ...] = ()


class LoweringBlocked(ValueError):
    """Expected, user-locatable lowering failure; no partial plan is returned."""

    def __init__(self, target: str, path: str, message: str) -> None:
        super().__init__(message)
        self.issue = DraftIssue(
            code="lowering_unsupported",
            target=target,
            path=path,
            message=message,
            action="保留草稿；当前编译接入尚不支持此配置，不会忽略它或自动改写。",
            scope="integration",
        )


class ImageLowerer:
    """Small explicit adapters for registered capabilities, sharing one detector."""

    def __init__(
        self,
        draft: AuthoringDraft,
        registry: OperatorRegistry,
        catalog: BusinessCapabilityRegistry,
        scene: BoundScene | None = None,
        media_kind: str = "image",
    ) -> None:
        self.draft, self.registry, self.catalog = draft, registry, catalog
        self.scene = scene
        self.media_kind = media_kind
        self.region_sources: dict[str, Value] = {}
        self.nodes: list[SkillNode] = []
        self.node_sources: dict[str, list[str]] = {}
        self.sources: dict[str, Value] = {}
        self.event_subjects: dict[str, list[Value]] = {}
        self.active: set[str] = set()
        self.conditions = {
            f"condition:{c.key}": c
            for b in draft.branches
            for c in self.walk(b.conditions)
        }
        self.branches = {f"branch:{b.key}": b for b in draft.branches}
        self.patterns = {f"pattern:{p.key}": p for p in draft.patterns}
        self.ground: SkillNode | None = None
        self.frames: Value | None = None
        self.dedup: Value | None = None
        self.ground_targets: list[dict[str, Any]] = []

    @staticmethod
    def walk(conditions: list[AuthoringCondition]) -> list[AuthoringCondition]:
        """Visit every node, including evidence and nested logic."""
        return [
            c for node in conditions for c in [node, *ImageLowerer.walk(node.children)]
        ]

    def add(
        self,
        op: str,
        owner: str,
        inputs: dict[str, str | list[str]] | None = None,
        params: dict[str, Any] | None = None,
    ) -> Value:
        """Materialize registry defaults and maintain exact source provenance."""
        definition = self.registry.require(op)
        node = SkillNode(
            id=f"step_{len(self.nodes) + 1}",
            op=op,
            inputs=inputs or {},
            params={**definition.defaults, **(params or {})},
        )
        self.nodes.append(node)
        self.node_sources[node.id] = [owner]
        return Value(node.id, definition.output_type)

    def predicate(self, value: Value, owner: str) -> str:
        """Never interpret a scalar as truthiness or equate absence with an attribute."""
        if value.predicate:
            return value.predicate
        if value.output_type == "ConditionSet":
            return value.node_id
        if value.output_type == "EventSet":
            return as_condition(self, value, owner).node_id
        if value.output_type in {"ObjectSet", "EntitySet", "TrackSet", "PairSet", "ScopedSet"}:
            return self.add(
                "reduce.exists@1.0",
                owner,
                (
                    {"sets": f"${value.node_id}", "frames": f"${self.frames.node_id}"}
                    if self.frames
                    else {"sets": f"${value.node_id}"}
                ),
                {"scope": "global"},
            ).node_id
        raise LoweringBlocked(
            owner.split(":")[-1],
            "source_ref",
            "这个来源必须先配置显式比较，不能自动转换为是否满足。",
        )

    def combine(
        self, op: str, children: list[Value], owner: str, count: int | None, by_key: bool = False
    ) -> Value:
        """Frame-level logical composition; no inferred same-subject binding."""
        if not children:
            raise LoweringBlocked(owner.split(":")[-1], "conditions", "尚未选择参与判断的条件；准备步骤只提供输入。")
        if len(children) == 1 and op not in {"NOT", "N_OF_M"}:
            return children[0]
        refs = [f"${as_condition(self, v, owner, 'entity').node_id if by_key else self.predicate(v, owner)}" for v in children]
        if op == "NOT":
            return self.add("logic.not@1.0", owner, {"condition": refs[0]})
        operator = {
            "AND": "logic.all@1.0",
            "OR": "logic.any@1.0",
            "N_OF_M": "reduce.quantify@1.0",
        }[op]
        params: dict[str, Any] = {"combine_scope": "by_key" if by_key else "frame_any"}
        if op == "N_OF_M":
            params.update(mode="n_of_m", required_count=count)
        return self.add(operator, owner, {"conditions": refs}, params)

    def source(self, ref: str) -> Value:
        """Resolve forward references without recursion cycles or display-name guessing."""
        if ref in self.sources:
            return self.sources[ref]
        if ref in self.active:
            raise LoweringBlocked(ref.split(":")[-1], "source_ref", "来源存在循环。")
        self.active.add(ref)
        try:
            if ref in self.conditions:
                c = self.conditions[ref]
                if c.operator == "ATOM":
                    value = self.atom(c, ref)
                else:
                    value = self.combine(
                        c.operator,
                        [self.source(f"condition:{child.key}") for child in c.children if child.role == "predicate"],
                        ref,
                        c.required_count,
                    )
                if c.negated:
                    value = self.combine("NOT", [value], ref, None)
                value = self.timed(value, ref, c.time, c.validity, c.name)
            elif ref in self.branches:
                b = self.branches[ref]
                value = self.combine(
                    b.logic,
                    [self.source(f"condition:{c.key}") for c in b.conditions if c.role == "predicate"],
                    ref,
                    b.required_count,
                    by_key=b.time.identity_scope != "global",
                )
                value = self.timed(value, ref, b.time, b.validity, b.name)
            elif ref in self.patterns:
                value = self.pattern(self.patterns[ref], ref)
            elif ref == "final:primary" and self.draft.final_decision:
                final = self.draft.final_decision
                members = [self.source(r) for r in final.source_refs]
                if final.decision_type == 'event_decision' and all(v.output_type == 'EventSet' for v in members):
                    if len(members) == 1:
                        value = self.add('event.relabel@1.0', ref, {'events': f'${members[0].node_id}'}, {'label': final.name})
                        if members[0].node_id in self.event_subjects:
                            self.event_subjects[value.node_id] = self.event_subjects[members[0].node_id]
                    else:
                        value = self.add('temporal.join@1.0', ref, {'events': [f'${v.node_id}' for v in members]}, {'mode': {'AND':'all_active','OR':'any','N_OF_M':'n_of_m'}[final.combination], 'required_count': final.required_count, 'correlation_scope':'global', 'label': final.name})
                    self.sources[ref] = value
                    return value
                value = self.combine(
                    final.combination,
                    [
                        Value(self.predicate(self.source(r), ref), "ConditionSet")
                        for r in final.source_refs
                    ],
                    ref,
                    final.required_count,
                )
                if final.decision_type == "event_decision":
                    value = self.add("event.from_condition@1.0", ref, {"condition": f"${self.predicate(value, ref)}"}, {"seconds": 0.0, "scope": "global", "gap_tolerance_seconds": 0.0, "label": final.name})
            else:
                raise LoweringBlocked(
                    ref.split(":")[-1], "source_ref", "这个来源尚未接入原子编译。"
                )
            self.sources[ref] = value
            return value
        finally:
            self.active.remove(ref)

    def timed(self, source: Value, owner: str, time, validity, label: str) -> Value:
        value = lower_timing(self, source, owner, time, validity)
        if value.output_type == 'EventSet' and time and time.mode != 'immediate':
            # This is a compile-time provenance link. The actual filtering and
            # drawing remain explicit registered nodes in the effective plan.
            subject = source if source.output_type == 'TrackSet' else None
            if subject is None and time.identity_source_ref and time.identity_scope in {'track', 'object'}:
                identity = self.source(time.identity_source_ref)
                if identity.output_type == 'TrackSet':
                    subject = identity  # lower_timing already checked exact key lineage.
            value = self.add('event.relabel@1.0', owner, {'events': f'${value.node_id}'}, {'label': label})
            if subject is not None:
                self.event_subjects[value.node_id] = [subject]
        return value

    def atom(self, c: AuthoringCondition, ref: str) -> Value:
        """Lower only explicitly implemented business semantics."""
        definition = self.catalog.require(c.capability_id or "")
        p = {
            parameter.parameter_id: parameter.default
            for parameter in definition.parameters
        }
        p.update(c.parameters)
        if c.capability_id == "target.detect":
            if self.ground is None:
                frames = self.add(
                    ("media.video_bound@1.0" if self.scene else "media.video@1.0") if self.media_kind == "video" else "media.image_bound@1.0" if self.scene else "media.image@1.0",
                    ref,
                    {"media": "$input"},
                    self.scene.media_params() if self.scene else None,
                )
                if self.media_kind == "video":
                    frames = self.add("video.sample@1.1", ref, {"video": f"${frames.node_id}"}, self.draft.execution_settings.sample_params())
                self.frames = frames
                prepared = self.add("image.resize@1.1", ref, {"frames": f"${frames.node_id}"}, self.draft.execution_settings.resize_params())
                if self.draft.execution_settings.tile_enabled:
                    prepared = self.add("image.tile@1.1", ref, {"frames": f"${prepared.node_id}"}, self.draft.execution_settings.tile_params())
                raw = self.add(
                    "rex.ground@1.1",
                    ref,
                    {"frames": f"${prepared.node_id}"},
                    {"targets": [], "repetition_penalty": self.draft.execution_settings.repetition_penalty},
                )
                self.ground = self.nodes[-1]
                self.dedup = self.add(
                    "objects.deduplicate@1.0",
                    ref,
                    {"objects": f"${raw.node_id}"},
                    self.draft.execution_settings.dedup_params(),
                )
            targets = p["targets"]
            if p.get("phrases") and len(targets) != 1:
                raise LoweringBlocked(
                    c.key,
                    "parameters.phrases",
                    "多个类别共用一条检测描述会产生歧义，请拆为各自检测条件；执行仍合并为一次多类别请求。",
                )
            for label in targets:
                entry = {"label": label, "phrases": [p.get("phrases") or label]}
                if any(t["label"] != label and t["phrases"] == entry["phrases"] for t in self.ground_targets):
                    raise LoweringBlocked(c.key, "parameters.phrases", "相同检测短语配置了不同类别键，模型响应无法唯一归属。请复用同一个检测来源，或明确不同视觉短语。")
                existing = next(
                    (t for t in self.ground_targets if t["label"] == label), None
                )
                if existing and existing != entry:
                    raise LoweringBlocked(
                        c.key,
                        "parameters.targets",
                        "同一个模型类别配置了不同描述，无法无歧义共享结果；请使用不同类别名称。",
                    )
                if not existing:
                    self.ground_targets.append(entry)
            self.ground.params["targets"] = self.ground_targets
            self.node_sources[self.ground.id] = list(
                dict.fromkeys([*self.node_sources[self.ground.id], ref])
            )
            assert self.dedup is not None
            for shared in (self.frames, self.dedup):
                assert shared is not None
                self.node_sources[shared.node_id] = list(
                    dict.fromkeys([*self.node_sources[shared.node_id], ref])
                )
            value = self.add(
                "objects.filter_by_label@1.0",
                ref,
                {"objects": f"${self.dedup.node_id}"},
                {"labels": targets, "mode": "include"},
            )
            if p.get("business_label"):
                if len(targets) != 1:
                    raise LoweringBlocked(
                        c.key,
                        "parameters.business_label",
                        "多个类别不能统一覆盖为一个框标签。请保留类别，或分别配置检测条件。",
                    )
                value = self.add(
                    "objects.relabel@1.0",
                    ref,
                    {"objects": f"${value.node_id}"},
                    {"label": p["business_label"]},
                )
            return Value(
                value.node_id,
                value.output_type,
                labels=tuple(
                    [p["business_label"]] if p.get("business_label") else targets
                ),
            )
        extended = lower_capability(self, c, ref, p)
        if extended is not None:
            return extended
        upstream = self.source(p["source"])
        if upstream.output_type == "EntitySet":
            # Materialize a declared generic entity result through a registered
            # adapter. This preserves subject/sample IDs and avoids weakening
            # the ObjectSet contracts of exact polygon and frame-count atoms.
            concrete = self.add("objects.from_entities@1.0", ref, {"entities": f"${upstream.node_id}"})
            upstream = Value(concrete.node_id, concrete.output_type, labels=upstream.labels)
        elif upstream.output_type != "ObjectSet":
            raise LoweringBlocked(
                c.key,
                "parameters.source",
                "此适配器需要明确的目标实体集；不会把数值、条件或轨迹当成检测框。",
            )
        if c.capability_id == "target.filter_class":
            value = self.add(
                "objects.filter_by_label@1.0",
                ref,
                {"objects": f"${upstream.node_id}"},
                {"labels": p["labels"], "mode": p["mode"]},
            )
            labels = tuple(
                label
                for label in upstream.labels
                if (label in p["labels"]) == (p["mode"] == "include")
            )
            return Value(value.node_id, value.output_type, labels=labels)
        if c.capability_id == "spatial.membership":
            if (
                not isinstance(p["inside"], bool)
                or not 0 <= p["minimum_overlap"] <= 100
            ):
                raise LoweringBlocked(
                    c.key, "parameters", "区域内外须为是或否，重叠比例须在0–100%之间。"
                )
            regions = self.regions(p["scope"], ref)
            value = self.add(
                "objects.filter_by_regions@1.1",
                ref,
                {"objects": f"${upstream.node_id}", "regions": f"${regions.node_id}"},
                {
                    "membership_mode": p["membership"],
                    "overlap_threshold": p["minimum_overlap"] / 100,
                    "keep": "inside" if p["inside"] else "outside",
                },
            )
            return Value(value.node_id, value.output_type, labels=upstream.labels)
        objects = upstream
        if p["scope"] != "full_frame" and p["group_by"] != "region":
            regions = self.regions(p["scope"], ref)
            objects = self.add(
                "objects.filter_by_regions@1.1",
                ref,
                {"objects": f"${upstream.node_id}", "regions": f"${regions.node_id}"},
            )
        if p["group_by"] == "region":
            if p["scope"] == "full_frame":
                raise LoweringBlocked(
                    c.key,
                    "parameters.scope",
                    "逐区域统计须选择明确的区域集合，不能猜测使用哪些区域。",
                )
            regions = self.regions(p["scope"], ref)
            assert self.frames is not None
            count = self.add(
                "measure.region_count@1.2",
                ref,
                {
                    "objects": f"${upstream.node_id}",
                    "regions": f"${regions.node_id}",
                    "frames": f"${self.frames.node_id}",
                },
            )
        else:
            count = self.add(
                "measure.count@1.1",
                ref,
                (
                    {
                        "objects": f"${objects.node_id}",
                        "frames": f"${self.frames.node_id}",
                    }
                    if self.frames
                    else {"objects": f"${upstream.node_id}"}
                ),
                {
                    "scope": "frame",
                    "group_by": {"total": "none", "category": "label"}[p["group_by"]],
                    **(
                        {"labels": list(upstream.labels)}
                        if p["group_by"] == "category" and upstream.labels
                        else {}
                    ),
                },
            )
        comparison = self.add(
            "logic.compare@1.0",
            ref,
            {"left": f"${count.node_id}"},
            {"operator": p["operator"], "value": p["threshold"]},
        )
        return Value(count.node_id, count.output_type, comparison.node_id)

    def regions(self, scope: str, owner: str) -> Value:
        """Share the explicitly selected region collection, never merge all scenes."""
        if scope in self.region_sources:
            value = self.region_sources[scope]
            self.node_sources[value.node_id] = list(
                dict.fromkeys([*self.node_sources[value.node_id], owner])
            )
            return value
        if scope == "full_frame" and self.frames:
            value = self.add(
                "region.full_frame@1.0", owner, {"frames": f"${self.frames.node_id}"}
            )
        elif self.scene and scope.removeprefix("resource:") in self.scene.regions:
            value = self.add(
                "region.manual_set@1.0",
                owner,
                params={"regions": self.scene.regions[scope.removeprefix("resource:")]},
            )
        else:
            raise LoweringBlocked(
                owner.split(":")[-1],
                "parameters.scope",
                "所选运行场景没有此区域，不能回退为全图。",
            )
        self.region_sources[scope] = value
        return value

    def directions(self, scope: str, owner: str) -> Value:
        key = scope.removeprefix("resource:")
        if not self.scene or key not in self.scene.directions:
            raise LoweringBlocked(owner.split(':')[-1], 'parameters.reference', '请在当前视频首帧标注并保存对应方向，不能猜测方向。')
        return self.add('direction.manual_set@1.0', owner, params={'directions': self.scene.directions[key]})

    def event_value(self, value: Value, owner: str, scope: str = 'global') -> Value:
        if value.output_type == 'EventSet':
            return value
        condition = as_condition(self, value, owner, 'global' if scope == 'global' else 'entity')
        return self.add('temporal.qualify@1.1', owner, {'condition': f'${condition.node_id}'}, {'mode': 'immediate', 'identity_scope': scope})

    def pattern(self, pattern, ref: str) -> Value:
        if pattern.mode == 'absence':
            raise LoweringBlocked(pattern.key, 'mode', '“锚点后未发生”尚未接入完整观察窗口与结束时间校验；不能把尚未观察到当作确定未发生。请保留草稿，不能运行此编排。')
        events = []
        for key in pattern.branch_keys:
            member = f'branch:{key}' if f'branch:{key}' in self.branches else f'pattern:{key}'
            events.append(self.event_value(self.source(member), ref, pattern.correlation_scope))
        inputs = {'events': [f'${value.node_id}' for value in events]}
        params = {'correlation_scope': pattern.correlation_scope, 'label': pattern.name}
        if pattern.correlation_source_ref:
            raise LoweringBlocked(pattern.key, 'correlation_source_ref', '此独立关联来源尚未完成身份绑定，不能忽略后进行跨分支关联。')
        if pattern.mode == 'sequence':
            transition = pattern.transition
            params['transitions'] = [{'source_anchor': transition.from_anchor.split('.')[-1] if transition else 'qualified', 'target_anchor': 'start', 'minimum_delay_seconds': transition.minimum_seconds if transition else 0, 'maximum_delay_seconds': transition.maximum_seconds if transition else None} for _ in events[1:]]
            value = self.add('temporal.sequence@2.0', ref, inputs, params)
        elif pattern.mode == 'repeat':
            if len(events) != 1:
                raise LoweringBlocked(pattern.key, 'branch_keys', '重复编排需要一个明确来源；多个来源请先组合。')
            value = self.add('temporal.repeat@1.0', ref, {'events': f'${events[0].node_id}'}, {'window_seconds': pattern.window_seconds, 'minimum_count': pattern.required_count or 2, 'same_key': pattern.correlation_scope != 'global', 'label': pattern.name})
        elif pattern.mode == 'any':
            value = self.add('event.union@1.0', ref, inputs, {'label': pattern.name})
            self.event_subjects[value.node_id] = list({subject.node_id: subject for event in events for subject in self.event_subjects.get(event.node_id, [])}.values())
        else:
            value = self.add('temporal.join@1.0', ref, inputs, {**params, 'mode': pattern.mode, 'required_count': pattern.required_count, 'window_seconds': pattern.window_seconds})
        return lower_timing(self, value, ref, None, pattern.validity)


def compile_draft(
    draft: AuthoringDraft,
    registry: OperatorRegistry,
    catalog: BusinessCapabilityRegistry,
    *, media_kind: Literal['image','video'] | None = None,
) -> CompilationReport:
    """Return a complete checked graph or issues, never a runnable partial artifact."""
    media_kind = media_kind or ('video' if draft.media_requirement == 'video' else 'image')
    document_hash = fingerprint(draft.model_dump(mode="json"))
    report = CompilationReport(
        status="blocked",
        document_hash=document_hash,
        supported_features=[
            catalog.require(key).display_name for key in SUPPORTED_CAPABILITIES
        ],
    )
    # Old basic type guesses cannot overrule the actual graph output types.
    report.issues = [
        i
        for i in validate_draft(draft, catalog).issues
        if i.code
        not in {
            "pattern_compile_pending",
            "output_type_pending",
            "output_type",
            "source_type",
            "final_output_pending",
        }
    ]

    def block(target: str, path: str, message: str) -> None:
        report.issues.append(LoweringBlocked(target, path, message).issue)

    def timing(
        target: str, time: AuthoringTime | None, validity: AuthoringValidity | None
    ) -> None:
        if media_kind == 'image' and time is not None and time != AuthoringTime():
            block(
                target, "time", "此时间配置尚未接入编译；不会丢弃持续、身份或窗口设置。"
            )
        if media_kind == 'image' and validity is not None and validity != AuthoringValidity():
            block(target, "validity", "成立后有效期尚未接入编译。")

    if draft.media_requirement not in {media_kind, 'both'}:
        block(
            "document",
            "media_requirement",
            "当前验证媒体与技能声明不一致，请明确选择图片或视频。",
        )
    if any(branch.media_type != media_kind for branch in draft.branches):
        block('document', 'branches', '本次验证只能运行一种媒体的完整流程；当前草稿含其它媒体分支，不能静默遗漏分支。请分别保存图片、视频技能。')
    if len(draft.results) > 32:
        block(
            "document", "results", "单个技能最多支持32个业务输出；不会遗漏其它输出。"
        )
    for result in draft.results:
        if result.save_policy != "always":
            block(
                result.key,
                "save_policy",
                "当前图片验证仅支持“始终保存”。可在业务输出中明确修改，或保留原草稿等待其它保存策略接入；不会自动替换。",
            )
        if result.evidence_policy == "none":
            block(
                result.key,
                "evidence_policy",
                "当前图片验证会留存输入、原始响应和结果证据。请明确允许证据留存，或保留草稿不运行；不会忽略“不留存”。",
            )
    for b in draft.branches:
        timing(b.key, b.time, b.validity)
        if b.logic != "N_OF_M" and b.required_count is not None:
            block(
                b.key, "required_count", "非至少N项模式下仍保留项数，须显式清理后编译。"
            )
        for c in ImageLowerer.walk(b.conditions):
            timing(c.key, c.time, c.validity)
            if c.operator != "N_OF_M" and c.required_count is not None:
                block(
                    c.key,
                    "required_count",
                    "非至少N项模式下仍保留项数，须显式清理后编译。",
                )
            if c.operator == "ATOM" and c.capability_id not in SUPPORTED_CAPABILITIES:
                block(
                    c.key,
                    "capability_id",
                    f"条件“{c.name}”使用的已注册能力尚未接入当前手工草稿编译器。",
                )
            elif c.operator == "ATOM":
                definition = catalog.require(c.capability_id or "")
                if media_kind not in definition.media_requirements:
                    block(c.key, 'media_type', '该能力不支持当前验证媒体，请选择兼容能力或媒体。')
                for parameter in definition.parameters:
                    value = c.parameters.get(parameter.parameter_id, parameter.default)
                    if c.capability_id in {'target.filter_class','spatial.membership','measure.count'} and parameter.editor == "source_select" and not isinstance(
                        value, str
                    ):
                        block(
                            c.key,
                            f"parameters.{parameter.parameter_id}",
                            "当前适配器需要单个明确来源，尚不支持来源列表。",
                        )
                    if value is None and parameter.default is not None:
                        block(
                            c.key,
                            f"parameters.{parameter.parameter_id}",
                            "这个参数显式设为空，不能在编译时擅自替换为默认值。",
                        )
                if c.capability_id == "target.detect" and any(
                    isinstance(v, str) and v != v.strip()
                    for v in c.parameters.get("targets", [])
                ):
                    block(
                        c.key,
                        "parameters.targets",
                        "类别名称带有首尾空白，请明确修改后编译，防止检测与筛选标签不一致。",
                    )
                if c.capability_id == "target.detect":
                    phrase = c.parameters.get("phrases")
                    field = "phrases" if phrase else "targets"
                    requested = [phrase] if phrase else c.parameters.get("targets", [])
                    if any(
                        isinstance(v, str) and any(mark in v for mark in ",;，；\n\r")
                        for v in requested
                    ):
                        block(
                            c.key,
                            f"parameters.{field}",
                            "单条模型短语不能含逗号、分号或换行枚举；模型可能拆成其它类别。请显式改为一个完整视觉概念，或拆成多个检测条件（执行仍合并为一次请求），不会自动拆分或模糊匹配。",
                        )
    if media_kind == 'image' and draft.patterns:
        block('document', 'patterns', '视频编排不能用于图片验证，请选择视频。')
    for pattern in draft.patterns:
        if pattern.mode == 'absence':
            block(pattern.key, 'mode', '“锚点后未发生”尚未接入完整观察窗口与结束时间校验；不能把尚未观察到当作确定未发生。请保留草稿，不能运行此编排。')
    scene: BoundScene | None = None
    try:
        scene = bind_scene(draft, media_kind, required_resource_keys=collect_resource_dependencies(draft, catalog, media_kind))
    except SceneBindingError as exc:
        report.issues.append(exc.issue)
    if draft.trigger_policy != TriggerPolicy():
        block('document', 'trigger_policy', '独立通知、冷却和事件留存策略尚未接入；请保留草稿或明确修改，不会静默忽略。视频条件和编排仍按各自明确的时间配置运行。')
    if report.issues:
        return report
    lowerer = ImageLowerer(draft, registry, catalog, scene, media_kind)
    try:
        for ref in [*lowerer.conditions, *lowerer.branches, *lowerer.patterns]:
            lowerer.source(ref)
        if lowerer.ground is not None and draft.execution_settings.prompt_override:
            lowerer.ground.params['query_prompt'] = draft.execution_settings.prompt_override
        if draft.final_decision:
            if draft.final_decision.decision_type not in {
                "event_decision",
                "detection_summary",
            }:
                raise LoweringBlocked(
                    "final", "decision_type", "此最终判定类型尚未接入。"
                )
            if (
                draft.final_decision.combination != "N_OF_M"
                and draft.final_decision.required_count is not None
            ):
                raise LoweringBlocked(
                    "final", "required_count", "非至少N项模式下仍保留项数。"
                )
            lowerer.source("final:primary")
        bindings = []
        for result in draft.results:
            source = lowerer.source(result.source_ref)
            if result.result_kind in {"boolean", "decision"}:
                node_id = lowerer.predicate(source, f"result:{result.key}")
            elif (
                result.result_kind == "entities"
                and source.output_type
                in {
                    "ObjectSet",
                    "EntitySet",
                }
                or (
                    result.result_kind in {"count", "value"}
                    and source.output_type == "ScalarSet"
                )
                or (result.result_kind == 'tracks' and source.output_type == 'TrackSet')
                or (result.result_kind == 'events' and source.output_type == 'EventSet')
            ):
                node_id = source.node_id
            else:
                raise LoweringBlocked(
                    result.key,
                    "result_kind",
                    "实际组合结果与所选输出类型不兼容；不会回退到最后一个基础检测结果。",
                )
            bindings.append({**result.model_dump(mode="json"), "node_id": node_id})
        # Publish source/predicate nodes for traceability, not as extra business results.
        outputs = {
            f"trace_{i}": f"${v.node_id}"
            for i, v in enumerate(lowerer.sources.values())
        }
        outputs.update(
            {
                f"predicate_{i}": f"${v.predicate}"
                for i, v in enumerate(lowerer.sources.values())
                if v.predicate
            }
        )
        outputs.update({f"result_{r['key']}": f"${r['node_id']}" for r in bindings})
        # Annotation is an explicit registered plan step, not a hidden UI overlay
        # of raw detections that may not be the final business result.
        for binding in bindings:
            if binding["result_kind"] in {'entities','tracks','events','count'} and lowerer.frames is not None:
                if binding['result_kind'] == 'count' and not any(node.id == binding['node_id'] and node.op in {
                    'measure.region_count@1.2', 'measure.count@1.1'} for node in lowerer.nodes):
                    # A statistical transformation is not the original count;
                    # do not silently render ancestor values as its result.
                    continue
                draw_inputs = {'frames': f'${lowerer.frames.node_id}'}
                if binding['result_kind'] == 'events':
                    draw_inputs['events'] = f"${binding['node_id']}"
                    objects_to_draw = []
                    for subject in lowerer.event_subjects.get(binding['node_id'], []):
                        qualified = lowerer.add('tracks.filter_by_events@1.0', f"result:{binding['key']}", {'tracks': f'${subject.node_id}', 'events': f"${binding['node_id']}"}, {'time_window': 'event'})
                        objects = lowerer.add('objects.from_tracks@1.0', f"result:{binding['key']}", {'tracks': f'${qualified.node_id}'}, {'selection': 'all'})
                        objects_to_draw.append(objects)
                    if objects_to_draw:
                        merged = objects_to_draw[0] if len(objects_to_draw) == 1 else lowerer.add('objects.merge@1.0', f"result:{binding['key']}", {'objects': [f'${objects.node_id}' for objects in objects_to_draw]})
                        draw_inputs['objects'] = f'${merged.node_id}'
                elif binding['result_kind'] == 'tracks':
                    objects = lowerer.add('objects.from_tracks@1.0', f"result:{binding['key']}", {'tracks': f"${binding['node_id']}"}, {'selection':'all'})
                    draw_inputs['objects'] = f'${objects.node_id}'
                elif binding['result_kind'] != 'count':
                    draw_inputs['objects'] = f"${binding['node_id']}"
                # Show only manual regions actually used by this result's
                # dependency graph. Other scene annotations are not evidence
                # for an unrelated result.
                by_id = {node.id: node for node in lowerer.nodes}
                ancestors, pending = set(), [binding['node_id']]
                while pending:
                    current = pending.pop()
                    if current in ancestors or current not in by_id:
                        continue
                    ancestors.add(current)
                    for port in by_id[current].inputs.values():
                        pending.extend(value.removeprefix('$') for value in (port if isinstance(port, list) else [port]) if value.startswith('$'))
                counts = [node for node in lowerer.nodes if node.id == binding['node_id'] and node.op in {'measure.region_count@1.2', 'measure.count@1.1'}]
                if binding['result_kind'] == 'events':
                    proven_count = direct_event_count(binding['node_id'], by_id)
                    counts = [proven_count] if proven_count is not None else []
                    if proven_count is None and any(node.id in ancestors and node.op in {
                        'measure.region_count@1.2', 'measure.count@1.1'} for node in lowerer.nodes):
                        binding['annotation_note'] = '该组合尚不能确认逐目标的告警归属；视频仅显示已确认的事件或区域。可查看单独的数量结果核对目标。'
                if counts and binding['result_kind'] in {'count', 'events'}:
                    object_refs = list(dict.fromkeys(node.inputs['objects'] for node in counts))
                    evidence_inputs = {'objects': object_refs, 'measurements': [f'${node.id}' for node in counts]}
                    if binding['result_kind'] == 'events':
                        evidence_inputs['events'] = f"${binding['node_id']}"
                    evidence = lowerer.add('evidence.from_count@1.0', f"result:{binding['key']}", evidence_inputs,
                                           {'mode': 'event' if binding['result_kind'] == 'events' else 'count'})
                    draw_inputs['evidence'] = f'${evidence.node_id}'
                regions = [node.id for node in lowerer.nodes if node.id in ancestors and node.op.startswith('region.manual_set@')]
                if regions:
                    region = regions[0] if len(regions) == 1 else lowerer.add('regions.merge@1.0', f"result:{binding['key']}", {'regions': [f'${node}' for node in regions]}).node_id
                    draw_inputs['regions'] = f'${region}'
                directions = [node.id for node in lowerer.nodes if node.id in ancestors and node.op in {
                    'direction.manual_set@1.0', 'direction.manual@1.0', 'direction.image_axis@1.0'}]
                if directions:
                    draw_inputs['directions'] = [f'${node}' for node in directions]
                rendered = lowerer.add(
                    "output.draw@1.1" if 'evidence' in draw_inputs or directions or binding['result_kind'] == 'events' else "output.draw@1.0",
                    f"result:{binding['key']}",
                    draw_inputs,
                    {"show_track_id": False, "show_labels": binding['result_kind'] != 'events' or 'evidence' in draw_inputs or bool(directions), "show_event_labels": True},
                )
                binding["render_node_id"] = rendered.node_id
                outputs[f"image_{binding['key']}"] = f"${rendered.node_id}"
        spec = VisualSkillSpec(
            version="0.1",
            name=("manual_" if draft.source_type == "manual" else "generated_")
            + document_hash[:16],
            display_name=draft.display_name,
            source_type=draft.source_type,
            original_instruction=(
                draft.generation.original_instruction if draft.generation else None
            ),
            input=SkillInput(accept=[media_kind]),
            nodes=lowerer.nodes,
            outputs=outputs,
        )
        errors = validate_skill(spec, registry)
        if errors:
            block("document", "atomic_plan", "原子计划校验未通过：" + "；".join(errors))
            return report
    except LoweringBlocked as exc:
        report.issues.append(exc.issue)
        return report
    registry_hash = fingerprint(
        {
            "atoms": registry.planner_catalog(),
            "capabilities": [d.model_dump(mode="json") for d in catalog.definitions()],
        }
    )
    # Diagnostic views name the actual configured sources. They are separate
    # from business outputs and do not add model or rendering plan nodes.
    condition_branches = {
        f"condition:{condition.key}": f"branch:{branch.key}"
        for branch in draft.branches for condition in lowerer.walk(branch.conditions)
    }
    process_bindings = []
    for ref, value in lowerer.sources.items():
        source = lowerer.conditions.get(ref) or lowerer.branches.get(ref) or lowerer.patterns.get(ref)
        if ref == "final:primary":
            source = draft.final_decision
        if source is None:
            continue
        kind = ref.split(":", 1)[0]
        binding = {
            "stage_id": f"stage_{len(process_bindings)}", "source_ref": ref,
            "name": source.name, "stage_type": kind, "node_id": value.node_id,
            "value_type": value.output_type, "role": getattr(source, "role", None),
            "branch_ref": condition_branches.get(ref),
            "time": source.time.model_dump(mode="json") if getattr(source, "time", None) else None,
            "branch_time": lowerer.branches[condition_branches[ref]].time.model_dump(mode="json") if ref in condition_branches else None,
        }
        process_bindings.append(binding)
        if value.predicate and value.predicate != value.node_id:
            process_bindings.append({
                **binding, "stage_id": f"stage_{len(process_bindings)}",
                "name": f"{source.name}：是否满足", "stage_type": "predicate",
                "role": "predicate", "node_id": value.predicate, "value_type": "ConditionSet",
            })
    content: dict[str, Any] = {
        "compiler_version": COMPILER_VERSION,
        "document_hash": document_hash,
        "registry_hash": registry_hash,
        "spec": spec.model_dump(mode="json"),
        "source_nodes": {ref: v.node_id for ref, v in lowerer.sources.items()},
        "node_sources": lowerer.node_sources,
        "output_bindings": bindings,
        "process_bindings": process_bindings,
        "draft_snapshot": draft.model_dump(mode="json"),
    }
    report.artifact = CompilationArtifact(**content, plan_hash=fingerprint(content))
    report.status = "compiled"
    return report
