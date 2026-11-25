"""Scene dependencies come from typed business fields, never display text.

Declared resources and unfinished annotations are editable inventory. Only a
resource selected by a rule (including time/correlation identity) binds input
media. Direction pairing is a dependency on the corresponding region set.
"""
from __future__ import annotations

from core.business_capabilities import BusinessCapabilityRegistry

from .schema import AuthoringCondition, AuthoringDraft, AuthoringTime


def collect_resource_dependencies(
    document: AuthoringDraft,
    catalog: BusinessCapabilityRegistry,
    media_kind: str | None = None,
) -> set[str]:
    required: set[str] = set()

    def include(reference: object) -> None:
        # Resource selectors also accept the historical unprefixed key. Other
        # malformed values remain the responsibility of parameter validation.
        if isinstance(reference, str) and reference and reference != "full_frame":
            required.add(reference.removeprefix("resource:"))

    def timing(time: AuthoringTime | None) -> None:
        if time and time.identity_scope == "region":
            include(time.identity_source_ref)

    def conditions(nodes: list[AuthoringCondition]) -> None:
        for node in nodes:
            timing(node.time)
            if node.operator == "ATOM":
                try:
                    definition = catalog.require(node.capability_id or "")
                except KeyError:
                    continue  # Unknown capabilities already block validation.
                for parameter in definition.parameters:
                    if parameter.editor in {"scene_resource_select", "direction_resource_select"}:
                        include(node.parameters.get(parameter.parameter_id, parameter.default))
            conditions(node.children)

    for branch in document.branches:
        if media_kind is not None and branch.media_type != media_kind:
            continue
        timing(branch.time)
        conditions(branch.conditions)
    if media_kind in {None, "video"}:
        for pattern in document.patterns:
            if pattern.correlation_scope == "region":
                include(pattern.correlation_source_ref)

    resources = {resource.key: resource for resource in document.resources}
    pending = list(required)
    while pending:
        resource = resources.get(pending.pop())
        if resource and resource.resource_type == "direction" and resource.paired_region_key:
            key = resource.paired_region_key
            if key not in required:
                required.add(key)
                pending.append(key)
    return required
