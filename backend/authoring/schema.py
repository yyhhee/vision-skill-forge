from __future__ import annotations

import math
import re
from typing import Any, Literal

from pydantic import Field, field_validator, model_validator

from core.business_rule_draft import (
    DraftBranch,
    DraftBranchTime,
    DraftCondition,
    DraftFinalDecision,
    DraftPattern,
    DraftPendingDecision,
    DraftResource,
    DraftResult,
)
from core.editor_schema import SceneProfile, TriggerPolicy
from core.schema import StrictModel

from ..images.storage import MAX_PIXELS
from .execution_settings import ExecutionSettings

_SECRET_KEY = re.compile(
    r"^(api[_-]?key|access[_-]?token|token|secret|password|authorization|credentials?|__proto__|constructor|prototype)$",
    re.IGNORECASE,
)


def check_payload(value: Any, depth: int = 0) -> None:
    """Finite, bounded authoring data, never a credential/executable envelope."""
    if depth > 24:
        raise ValueError("条件嵌套过深，请拆分为可复用分支。")
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("参数必须是有限数值。")
    if isinstance(value, dict):
        for key, item in value.items():
            if _SECRET_KEY.fullmatch(str(key)):
                raise ValueError("技能草稿不能保存访问凭证。")
            check_payload(item, depth + 1)
    elif isinstance(value, list):
        if len(value) > 500:
            raise ValueError("单个列表最多500项。")
        for item in value:
            check_payload(item, depth + 1)
    elif isinstance(value, str) and len(value) > 16000:
        raise ValueError("单项文本过长。")


class AuthoringTime(DraftBranchTime):
    identity_source_ref: str | None = None


class AuthoringValidity(StrictModel):
    mode: Literal["current_frame", "hold", "until_end"] = "current_frame"
    seconds: float | None = Field(default=None, gt=0)


class AuthoringCondition(DraftCondition):
    role: Literal["predicate", "support"] = "predicate"
    children: list[AuthoringCondition] = Field(default_factory=list)  # type: ignore[assignment]  # Pydantic validates the narrower recursive subtype.
    time: AuthoringTime | None = None
    validity: AuthoringValidity | None = None


class AuthoringBranch(DraftBranch):
    conditions: list[AuthoringCondition] = Field(min_length=1)  # type: ignore[assignment]  # Pydantic validates every authoring node.
    time: AuthoringTime = Field(default_factory=AuthoringTime)
    validity: AuthoringValidity | None = None


class AuthoringTransition(StrictModel):
    from_anchor: Literal["previous.start", "previous.qualified", "previous.end"] = (
        "previous.qualified"
    )
    to_anchor: Literal["next.start"] = "next.start"
    minimum_seconds: float = Field(default=0, ge=0)
    maximum_seconds: float | None = Field(default=None, ge=0)


class AuthoringPattern(DraftPattern):
    branch_keys: list[str] = Field(default_factory=list)
    transition: AuthoringTransition | None = None
    correlation_source_ref: str | None = None
    validity: AuthoringValidity | None = None


class AuthoringBusiness(StrictModel):
    """One editable business AST, shared by manual creation and LLM output."""

    media_requirement: Literal["image", "video", "both"] = "image"
    branches: list[AuthoringBranch] = Field(default_factory=list, max_length=100)
    resources: list[DraftResource] = Field(default_factory=list, max_length=100)
    scene_profiles: list[SceneProfile] = Field(default_factory=list, max_length=100)
    patterns: list[AuthoringPattern] = Field(default_factory=list, max_length=100)
    final_decision: DraftFinalDecision | None = None
    results: list[DraftResult] = Field(default_factory=list, max_length=100)
    trigger_policy: TriggerPolicy = Field(default_factory=TriggerPolicy)
    pending_decisions: list[DraftPendingDecision] = Field(
        default_factory=list, max_length=100
    )

    @model_validator(mode="before")
    @classmethod
    def safe_payload(cls, value: Any) -> Any:
        check_payload(value)
        return value


class GenerationOrigin(StrictModel):
    generation_id: str = Field(pattern=r"^generation_[0-9a-f]{32}$")
    original_instruction: str = Field(min_length=1, max_length=4000)
    model: str = Field(min_length=1, max_length=120)
    prompt_version: str = Field(min_length=1, max_length=80)
    registry_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    response_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    generated_document_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    generated_at: str = Field(min_length=1, max_length=80)


class ExampleReference(StrictModel):
    """Reference lineage only, never executable semantics or proof of validation."""

    id: str = Field(min_length=1, max_length=120)
    name: str = Field(min_length=1, max_length=120)
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    creation_mode: Literal["regenerate_from_description"] = (
        "regenerate_from_description"
    )


class SceneImageReference(StrictModel):
    """Opaque local asset reference, never an input path or model instruction."""

    media_id: str = Field(pattern=r"^media_[0-9a-f]{32}$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    pixel_image_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    width: int = Field(strict=True, ge=1, le=MAX_PIXELS)
    height: int = Field(strict=True, ge=1, le=MAX_PIXELS)
    name: str = Field(min_length=1, max_length=255)

    @field_validator("name")
    @classmethod
    def plain_filename(cls, value: str) -> str:
        if (
            value in {".", ".."}
            or value != value.strip()
            or any(character in value for character in '/\\:<>"|?*')
            or any(ord(character) < 32 or ord(character) == 127 for character in value)
        ):
            raise ValueError("原图名称必须是普通文件名，不能包含路径、URL或控制字符。")
        return value

    @model_validator(mode="after")
    def bounded_dimensions(self) -> SceneImageReference:
        if self.width * self.height > MAX_PIXELS:
            raise ValueError("原图尺寸不能超过800万像素。")
        return self


class SceneVideoReference(StrictModel):
    video_id: str = Field(pattern=r"^video_[0-9a-f]{32}$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    width: int = Field(strict=True, ge=1)
    height: int = Field(strict=True, ge=1)
    fps: float = Field(gt=0, le=240)
    frame_count: int = Field(strict=True, ge=1)
    duration: float = Field(gt=0, le=120)
    bytes: int = Field(strict=True, gt=0, le=100*1024*1024)
    preview_frame_index: int = Field(default=0, strict=True, ge=0)


class AuthoringScene(SceneProfile):
    """Editable scene asset metadata; the business/LLM schema stays unchanged."""

    source_image: SceneImageReference | None = None
    source_video: SceneVideoReference | None = None

    @model_validator(mode="after")
    def consistent_source_image(self) -> AuthoringScene:
        if self.source_image is None:
            return self
        if self.source_video and (self.source_video.width, self.source_video.height) != (self.source_image.width, self.source_image.height):
            raise ValueError("视频预览尺寸与场景原图不一致。")
        if self.media_fingerprint != self.source_image.sha256:
            raise ValueError("场景原图引用与已保存的图片指纹不一致；原标注未修改。")
        for collection in self.collections:
            for item in collection.items:
                for key, expected in (
                    ("source_width", self.source_image.width),
                    ("source_height", self.source_image.height),
                ):
                    actual = item.geometry.get(key)
                    if actual is not None and (
                        isinstance(actual, bool)
                        or not isinstance(actual, int)
                        or actual != expected
                    ):
                        raise ValueError("场景原图尺寸与标注来源不一致；原标注未修改。")
        return self


class AuthoringFinalDecision(DraftFinalDecision):
    """Disconnected final inputs are editable, but semantic validation blocks run."""

    source_refs: list[str] = Field(default_factory=list)


class AuthoringResult(DraftResult):
    """Allow saving a disconnected result without inventing a replacement source."""

    source_ref: str = ""


class ReuseOrigin(StrictModel):
    """Provenance only; never a source of execution or model-routing rules."""

    kind: Literal["bundled_example", "saved_skill"]
    source_id: str = Field(min_length=1, max_length=120)
    source_revision: int | None = Field(default=None, ge=1, strict=True)
    version: str | None = Field(default=None, min_length=1, max_length=80)
    document_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class AuthoringDraft(AuthoringBusiness):
    """Pre-compilation business AST; not a second executable SkillPackage.

    Core business types are reused. Condition/branch/pattern subclasses add
    explicit editable timing/validity/anchor fields. These are NOT executable
    until a lowering adapter consumes every field; never discard them to cast
    the document to an older planner schema.
    Unlike an LLM completion, an editable draft may be empty/incomplete.
    Nothing fabricates an instruction, Semantic IR, compiled plan or result.
    """

    schema_version: Literal["authoring.1"] = "authoring.1"
    execution_settings: ExecutionSettings = Field(default_factory=ExecutionSettings)
    display_name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=4000)
    source_type: Literal["manual", "natural_language"] = "manual"
    generation: GenerationOrigin | None = None
    reference_example: ExampleReference | None = None
    reuse_origin: ReuseOrigin | None = None
    active_scene_profile_id: str | None = Field(
        default=None, min_length=1, max_length=120
    )
    final_decision: AuthoringFinalDecision | None = None
    results: list[AuthoringResult] = Field(default_factory=list, max_length=100)  # type: ignore[assignment]  # Disconnected authoring inputs do not weaken the LLM/core schema.
    scene_profiles: list[AuthoringScene] = Field(default_factory=list, max_length=100)  # type: ignore[assignment]  # Keep media references outside the model-facing business schema.

    @model_validator(mode="after")
    def nonblank_name(self) -> AuthoringDraft:
        if not self.display_name.strip():
            raise ValueError("技能名称不能为空。")
        if (self.source_type == "natural_language") != (self.generation is not None):
            raise ValueError("模型生成草稿必须保留生成来源；手工草稿不能伪造模型来源。")
        return self


class CreateFromDraft(StrictModel):
    creation_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    document: AuthoringDraft


class CreateDraft(StrictModel):
    display_name: str = Field(min_length=1, max_length=120)
    media_requirement: Literal["image", "video", "both"] = "image"

    @model_validator(mode="after")
    def nonblank_name(self) -> CreateDraft:
        if not self.display_name.strip():
            raise ValueError("技能名称不能为空。")
        return self


class SaveDraft(StrictModel):
    expected_revision: int = Field(ge=1, strict=True)
    document: AuthoringDraft


class DraftIssue(StrictModel):
    code: str
    target: str
    path: str
    message: str
    action: str
    scope: Literal["configuration", "integration"] = "configuration"


class DraftValidation(StrictModel):
    draft_valid: bool
    can_compile: bool = False
    can_run: bool = False
    issues: list[DraftIssue]
    boundary: str = (
        "这是草稿基础检查，不代表编译或效果通过；请单独检查运行计划，再用真实图片或视频验证。发布部署尚未接入。"
    )


class SavedDraft(StrictModel):
    skill_id: str
    revision: int
    updated_at: str
    document: AuthoringDraft
    validation: DraftValidation
