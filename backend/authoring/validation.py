from __future__ import annotations

from core.business_capabilities import BusinessCapabilityRegistry
from core.business_rule_draft import DraftCondition

from .schema import AuthoringDraft, DraftIssue, DraftValidation
from .editing_validation import check_editing
from .resource_dependencies import collect_resource_dependencies


def result_kinds_for(source_type: str) -> list[str]:
    # Local authoring subset; execution/projector compatibility is not implied.
    return {
        "entity_set": ["entities", "boolean", "decision"],
        "scalar_set": ["count", "value", "boolean", "decision"],
        "condition_set": ["boolean", "decision"],
        "state_set": ["boolean", "decision"],
        "track_set": ["tracks", "boolean", "decision"],
        "event_set": ["events", "boolean", "decision"],
    }.get(source_type, [])


def validate_draft(document: AuthoringDraft, catalog: BusinessCapabilityRegistry) -> DraftValidation:
    """The same check is used by load, save and the explicit validation action."""
    issues: list[DraftIssue] = []

    def add(code: str, target: str, path: str, message: str, action: str = "选择该项，修改后重新检查；可以先保存草稿。") -> None:
        integration = code in {"pattern_compile_pending", "output_type_pending"}
        if integration:
            action = "可先保存和重载；等待编译器接入后验证。这不是可通过修改参数消除的错误。"
        issues.append(DraftIssue(code=code, target=target, path=path, message=message, action=action, scope="integration" if integration else "configuration"))

    def walk(nodes: list[DraftCondition]) -> list[DraftCondition]:
        return [item for node in nodes for item in [node, *walk(node.children)]]

    nodes = [(branch, node) for branch in document.branches for node in walk(branch.conditions)]
    ids: set[str] = set()
    for branch in document.branches:
        if branch.key in ids:
            add("duplicate_id", branch.key, "branches", "分支标识重复。")
        ids.add(branch.key)
    for _, node in nodes:
        if node.key in ids:
            add("duplicate_id", node.key, "branches.conditions", "条件标识重复。")
        ids.add(node.key)
    for item in [*document.resources, *document.patterns, *document.results]:
        if item.key in ids:
            add("duplicate_id", item.key, "document", "配置标识重复，无法安全建立引用。")
        ids.add(item.key)
    sources: dict[str, tuple[str, str]] = {}
    edges: dict[str, list[str]] = {}
    for branch, node in nodes:
        if node.operator != "ATOM":
            sources[f"condition:{node.key}"] = ("condition_set", branch.media_type)
            # A logical group depends on its actual children. Keeping only the
            # branch alias loses cycles that stay entirely inside a group.
            edges[f"condition:{node.key}"] = [f"condition:{child.key}" for child in node.children]
            continue
        try:
            definition = catalog.require(node.capability_id or "")
        except KeyError:
            add("unknown_capability", node.key, "capability_id", "这个业务能力尚未注册；不能编译。")
            continue
        sources[f"condition:{node.key}"] = ("condition_set" if node.negated else definition.output_value_type or "any", branch.media_type)
        if node.time and node.time.mode != "immediate":
            sources[f"condition:{node.key}"] = ("event_set", branch.media_type)
    for branch in document.branches:
        predicates = [c for c in branch.conditions if c.role == "predicate"]
        sources[f"branch:{branch.key}"] = sources.get(f"condition:{predicates[0].key}", ("any", branch.media_type)) if len(predicates) == 1 and branch.logic != "N_OF_M" else ("condition_set", branch.media_type)
        if not predicates:
            add("missing_predicate", branch.key, "conditions", "此分支只有准备步骤，请选择至少一个参与判断的条件。")
        if branch.time.mode != "immediate":
            sources[f"branch:{branch.key}"] = ("event_set", branch.media_type)
    if not document.branches:
        add("missing_branch", "document", "branches", "尚未添加检测分支。", "点击“添加检测分支”，再选择目标。")
    expected_media = {"image", "video"} if document.media_requirement == "both" else {document.media_requirement}
    actual_media = {branch.media_type for branch in document.branches}
    if actual_media and actual_media != expected_media:
        add("media_flows", "document", "media_requirement", "分支媒体与技能选择不一致。", "补齐所选媒体的分支，或修改媒体能力。")
    for branch in document.branches:
        if branch.logic == "N_OF_M" and not (1 <= (branch.required_count or 0) <= len([c for c in branch.conditions if c.role == "predicate"])):
            add("branch_cardinality", branch.key, "required_count", "分支至少满足项数无效。")
    for branch, node in nodes:
        if node.operator != "ATOM":
            predicates = [c for c in node.children if c.role == "predicate"]
            required = 1 if node.operator == "NOT" else 2
            if len(predicates) < required or (node.operator == "NOT" and len(predicates) != 1):
                add("group_predicates", node.key, "children", "逻辑组参与判断的成员不足；准备步骤不计入逻辑成员。")
            if node.operator == "N_OF_M" and not (1 <= (node.required_count or 0) <= len(predicates)):
                add("group_cardinality", node.key, "required_count", "至少满足项数须按参与判断的条件计算。")
            continue
        try:
            definition = catalog.require(node.capability_id or "")
        except KeyError:
            continue
        if branch.media_type not in definition.media_requirements:
            add("media_capability", node.key, "capability_id", "所选业务能力不支持当前分支媒体。")
        parameters = {p.parameter_id: p for p in definition.parameters}
        for key in node.parameters.keys() - parameters.keys():
            add("unknown_parameter", node.key, f"parameters.{key}", "业务能力不接受这个参数。")
        for key, parameter in parameters.items():
            value = node.parameters.get(key, parameter.default)
            path = f"parameters.{key}"
            empty = value is None or value == "" or value == []
            if empty:
                if parameter.required:
                    add("required_parameter", node.key, path, f"请配置“{parameter.label}”。")
                continue
            if parameter.choices:
                values = value if isinstance(value, list) else [value]
                if any(v not in parameter.choices for v in values):
                    add("parameter_choice", node.key, path, f"“{parameter.label}”包含不支持的选项。")
            if parameter.editor in {"number", "duration", "frames", "percentage", "angle_degrees"}:
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    add("parameter_type", node.key, path, f"“{parameter.label}”须填写数值。")
                elif (parameter.minimum is not None and value < parameter.minimum) or (parameter.maximum is not None and value > parameter.maximum):
                    add("parameter_range", node.key, path, f"“{parameter.label}”超出允许范围。")
            if parameter.editor == "boolean" and not isinstance(value, bool):
                add("parameter_type", node.key, path, f"“{parameter.label}”须选择是或否。")
            if parameter.editor in {"text", "readonly"} and not isinstance(value, str):
                add("parameter_type", node.key, path, f"“{parameter.label}”须填写文本。")
            if parameter.editor == "multi_select" and (not isinstance(value, list) or any(not isinstance(v, str) or not v.strip() for v in value)):
                add("parameter_type", node.key, path, f"“{parameter.label}”须填写非空目标列表。")
            if parameter.editor == "source_select":
                values = value if isinstance(value, list) else [value]
                for reference in values:
                    target = sources.get(str(reference))
                    if not target or reference == f"condition:{node.key}":
                        add("invalid_source", node.key, path, f"“{parameter.label}”引用的来源不存在或引用自身。")
                    elif target[1] != branch.media_type:
                        add("cross_media_source", node.key, path, "来源不能跨图片和视频分支引用。")
                    elif target[0] not in definition.accepted_source_types and "any" not in definition.accepted_source_types:
                        add("source_type", node.key, path, f"“{parameter.label}”与能力要求的输入类型不兼容。")
                    edges.setdefault(f"condition:{node.key}", []).append(str(reference))
            if parameter.editor in {"scene_resource_select", "direction_resource_select"}:
                key_ref = str(value).removeprefix("resource:")
                resource = next((r for r in document.resources if r.key == key_ref), None)
                expected_type = "direction" if parameter.editor == "direction_resource_select" else "region"
                if not (value == "full_frame" and parameter.editor == "scene_resource_select") and (not resource or resource.resource_type != expected_type or branch.media_type not in resource.media_types):
                    add("resource_binding", node.key, path, "请选择当前媒体可用的已声明区域或方向。")
    # Include branch aliases when detecting a condition -> branch -> condition cycle.
    for branch in document.branches:
        edges[f"branch:{branch.key}"] = [f"condition:{n.key}" for n in branch.conditions]
    visiting: set[str] = set()
    done: set[str] = set()
    cycle_members: set[str] = set()

    # Explicit source chains may be longer than the recursive condition-tree
    # depth. Traverse iteratively so a valid long draft cannot exhaust Python's
    # call stack while checking its connections.
    for root in edges:
        if root in done:
            continue
        stack = [root]
        positions = {root: 0}
        visiting.add(root)
        traversal = [(root, iter(edges.get(root, [])))]
        while traversal:
            key, children = traversal[-1]
            child = next(children, None)
            if child is None:
                traversal.pop()
                stack.pop()
                positions.pop(key)
                visiting.remove(key)
                done.add(key)
            elif child in visiting:
                cycle_members.update(stack[positions[child]:])
            elif child not in done:
                positions[child] = len(stack)
                stack.append(child)
                visiting.add(child)
                traversal.append((child, iter(edges.get(child, []))))
    for key in sorted(cycle_members):
        add("source_cycle", key.split(":", 1)[-1], "parameters.source", "条件来源存在循环，不能编译。")
    branches = {f"branch:{b.key}" for b in document.branches}
    patterns = {f"pattern:{p.key}" for p in document.patterns}
    available = set(sources) | patterns
    for pattern in document.patterns:
        if any(f"branch:{key}" not in branches and f"pattern:{key}" not in patterns for key in pattern.branch_keys):
            add("pattern_source", pattern.key, "branch_keys", "编排组引用的分支或组不存在。")
        add("pattern_compile_pending", pattern.key, "patterns", "编排组已配置；请通过编译检查确认此参数组合可运行。")
    if document.final_decision:
        if not document.final_decision.source_refs:
            add("final_empty", "final", "final_decision.source_refs", "最终判定尚未连接来源；请选择参与判断的分支或编排组。")
        if len(set(document.final_decision.source_refs)) != len(document.final_decision.source_refs):
            add("final_duplicate", "final", "final_decision.source_refs", "最终判定成员重复；同一个来源不能作为多个独立条件计数。")
        if any(ref not in branches | patterns for ref in document.final_decision.source_refs):
            add("final_source", "final", "final_decision.source_refs", "最终判定引用的分支或组不存在。")
        if document.final_decision.combination == "N_OF_M" and not (1 <= (document.final_decision.required_count or 0) <= len(document.final_decision.source_refs)):
            add("final_cardinality", "final", "final_decision.required_count", "最终判定的至少满足项数无效。")
        available.add("final:primary")
    if not document.results:
        add("missing_output", "document", "results", "尚未选择业务输出。", "在分支中勾选“输出本分支结果”。")
    for result in document.results:
        if result.source_ref not in available:
            add("output_source", result.key, "source_ref", "业务输出引用的来源不存在。")
        elif result.source_ref in sources:
            source_type = sources[result.source_ref][0]
            if source_type == "any":
                add("output_type_pending", result.key, "result_kind", "此组合的最终结果类型需要编译器推导；尚未声明类型兼容。")
            elif result.result_kind not in result_kinds_for(source_type):
                add("output_type", result.key, "result_kind", "输出类型与来源不兼容，或尚未接入类型推导；不能声明已就绪。")
        elif result.source_ref == "final:primary" and result.result_kind not in ({"events", "boolean", "decision"} if document.final_decision and document.final_decision.decision_type == "event_decision" else {"boolean", "decision"}):
            add("final_output_pending", result.key, "result_kind", "此工作区的最终判定仅支持基础判断输出；其它结果需等待编译器接入。")
    check_editing(document, sources, add, required_resource_keys=collect_resource_dependencies(document, catalog))
    for pending in document.pending_decisions:
        add("pending_decision", pending.key, "pending_decisions", pending.prompt)
    return DraftValidation(draft_valid=not any(i.scope == "configuration" for i in issues), issues=issues)
