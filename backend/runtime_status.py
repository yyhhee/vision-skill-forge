"""Read-only views of real registered capabilities; never enable or simulate them."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, cast

from fastapi import APIRouter

from core.business_capabilities import BusinessCapabilityRegistry
from core.registry import OperatorRegistry
from operators import build_default_implementations

from .authoring.compilation import COMPILER_VERSION, SUPPORTED_CAPABILITIES


def runtime_catalog(
    registry: OperatorRegistry, catalog: BusinessCapabilityRegistry
) -> dict[str, Any]:
    """Separate declared media, handler availability and authoring lowering."""
    implementations = cast(
        Callable[[], dict[str, object]], build_default_implementations
    )()
    return {
        "schema_version": "runtime-catalog.1",
        "compiler_version": COMPILER_VERSION,
        "read_only": True,
        "models_called": False,
        "business": [
            {
                "capability_id": definition.capability_id,
                "version": definition.version,
                "display_name": definition.display_name,
                "category": definition.category,
                "description": definition.description,
                "orchestration_slot": definition.orchestration_slot,
                "editor_entry": {
                    "condition_operator": "条件与画布 · 逻辑组合",
                    "time": "条件或分支 · 时间约束",
                    "pattern": "分支编排",
                    "output": "判定与输出",
                }.get(definition.orchestration_slot),
                "editor_note": (
                    "尚不可新建此模式；原有配置可保留，具体支持范围以检查结果为准。"
                    if definition.capability_id in {"temporal.absence", "temporal.repeat"}
                    else "通过专用编辑区设置，不需要重复添加业务条件。具体组合以配置检查为准。"
                    if definition.orchestration_slot != "condition"
                    else None
                ),
                "media_requirements": definition.media_requirements,
                "accepted_source_types": definition.accepted_source_types,
                "output_value_type": definition.output_value_type,
                "supported_image": "image" in definition.media_requirements
                and definition.capability_id in SUPPORTED_CAPABILITIES
                and all(op in implementations for op in definition.atoms),
                "supported_video": "video" in definition.media_requirements
                and definition.capability_id in SUPPORTED_CAPABILITIES
                and all(op in implementations for op in definition.atoms),
                "atoms": definition.atoms,
            }
            for definition in catalog.definitions()
        ],
        "atoms": [
            {
                "op_id": definition.op,
                "display_name": definition.display_name,
                "description": definition.fixed_rule_text,
                "execution_scope": definition.execution_scope,
                "input_types": definition.input_types,
                "output_type": definition.output_type,
                "implemented": definition.op in implementations,
            }
            for definition in registry.definitions()
        ],
        "boundary": (
            "按注册媒体分别展示图片与视频的编译接入状态；注册或已接入不代表所有参数和组合都支持。"
            "这里只读展示真实目录，不提供启停、安装或删除操作；具体配置以编译检查和真实验证为准。"
        ),
    }


def runtime_routes(
    registry: OperatorRegistry, catalog: BusinessCapabilityRegistry
) -> APIRouter:
    """Expose a local read-only snapshot without constructing a model client."""
    router = APIRouter(prefix="/api/authoring")

    @router.get("/runtime-catalog")
    def read_runtime_catalog() -> dict[str, Any]:
        return runtime_catalog(registry, catalog)

    return router
