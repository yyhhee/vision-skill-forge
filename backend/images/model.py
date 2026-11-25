"""One selected adapter contract; credentials never cross the HTTP API."""

from __future__ import annotations

import os
import re
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, TypedDict
from urllib.parse import urlsplit

from PIL import Image

from clients.rex_client import RexGateway, rex_decoding_settings
from core.schema import VisualSkillSpec


class ImageDetector(Protocol):
    """Replaceable image detector consumed by the existing grounding operator."""

    def detect(
        self, image: Image.Image, phrases: list[str], *, query_prompt: str | None = None,
        repetition_penalty: float = 1.05,
    ) -> list[dict[str, Any]]: ...


class ModelProtocolError(ValueError):
    """An invalid/truncated model response is not a successful zero detection."""

    def __init__(
        self,
        message: str = "invalid model protocol",
        *,
        diagnostics: ModelProtocolDiagnostics | None = None,
    ) -> None:
        # Caller/provider text is never an error-display contract.
        super().__init__("Invalid model response")
        self.diagnostics = diagnostics


ProtocolFailureReason = Literal[
    "missing_content",
    "oversized_content",
    "truncated_response",
    "unrecognized_protocol",
    "unmapped_phrase",
    "contradictory_category",
    "invalid_box",
    "degenerate_box",
]


class ModelProtocolDiagnostics(TypedDict):
    version: Literal["rex-protocol.1"]
    reason: ProtocolFailureReason
    finish_reason: Literal["stop", "length", "content_filter", "other"] | None
    response_characters: int | None
    requested_phrase_count: int
    requested_phrases: list[str]
    unexpected_phrase_count: int
    unexpected_phrases: list[str]
    complete_box_count: int
    distinct_box_count: int
    max_identical_box_repetitions: int


_MAX_CONTENT = 100_000
_CATEGORY_BLOCK = re.compile(
    r"<\|object_ref_start\|>\s*([^<]+?)\s*<\|object_ref_end\|>\s*<\|box_start\|>(.*?)<\|box_end\|>",
    re.DOTALL,
)
_BOX = re.compile(r"<(\d{1,3})>\s*<(\d{1,3})>\s*<(\d{1,3})>\s*<(\d{1,3})>")
_SENSITIVE_PHRASE = re.compile(
    r"(?i)(?:https?://|file:|[\\/]|\b[A-Za-z]:|\b(?:api[ _-]?key|access[ _-]?token|secret|password|authorization|bearer|sk[-_])|eyJ[A-Za-z0-9_-]{10,}\.)"
)


def _public_phrase(phrase: str) -> str:
    """Bounded non-executable labels, never a provider exception or free-form dump."""
    if not phrase or len(phrase) > 120:
        return "[类别名过长或为空]"
    if any(not char.isprintable() for char in phrase) or _SENSITIVE_PHRASE.search(
        phrase
    ):
        return "[类别名已隐藏]"
    if re.search(r"[A-Za-z0-9_-]{40,}", phrase):
        return "[类别名已隐藏]"
    return phrase


def _diagnostics(
    reason: ProtocolFailureReason,
    raw: str | None,
    finish_reason: str | None,
    requested: Sequence[str],
    unexpected: Sequence[str] = (),
) -> ModelProtocolDiagnostics:
    # Only inspect bounded responses. This is explanation, not partial parsing
    # for execution or recovery of a truncated result.
    counts = (
        Counter(_BOX.findall(raw))
        if raw is not None and len(raw) <= _MAX_CONTENT
        else Counter()
    )
    normalized_finish: Literal["stop", "length", "content_filter", "other"] | None
    if finish_reason == "stop":
        normalized_finish = "stop"
    elif finish_reason == "length":
        normalized_finish = "length"
    elif finish_reason == "content_filter":
        normalized_finish = "content_filter"
    else:
        normalized_finish = None if finish_reason is None else "other"
    return {
        "version": "rex-protocol.1",
        "reason": reason,
        "finish_reason": normalized_finish,
        "response_characters": len(raw) if raw is not None else None,
        "requested_phrase_count": len(requested),
        "requested_phrases": [_public_phrase(value) for value in requested[:8]],
        "unexpected_phrase_count": len(unexpected),
        "unexpected_phrases": [_public_phrase(value) for value in unexpected[:8]],
        "complete_box_count": counts.total(),
        "distinct_box_count": len(counts),
        "max_identical_box_repetitions": max(counts.values(), default=0),
    }


def diagnose_rex_response(
    raw: str | None,
    finish_reason: str | None,
    requested_phrases: Sequence[str] = (),
) -> ModelProtocolDiagnostics | None:
    """Read-only replay of the exact adapter protocol; never accept partial results."""

    def problem(
        reason: ProtocolFailureReason, unexpected: Sequence[str] = ()
    ) -> ModelProtocolDiagnostics:
        return _diagnostics(reason, raw, finish_reason, requested_phrases, unexpected)

    if raw is None:
        return problem("missing_content")
    if len(raw) > _MAX_CONTENT:
        return problem("oversized_content")
    if finish_reason == "length":
        return problem("truncated_response")
    if raw.strip().lower() in {
        "[]",
        "none",
        "null",
        "no objects",
        "no objects detected",
    }:
        return None
    blocks = list(_CATEGORY_BLOCK.finditer(raw))
    if not blocks or _CATEGORY_BLOCK.sub("", raw).strip(" ,\r\n\t"):
        return problem("unrecognized_protocol")
    unknown = list(
        dict.fromkeys(
            match.group(1).strip()
            for match in blocks
            if requested_phrases and match.group(1).strip() not in requested_phrases
        )
    )
    if unknown:
        return problem("unmapped_phrase", unknown)
    states: dict[str, bool] = {}
    for match in blocks:
        phrase, boxes = match.group(1).strip(), match.group(2).strip()
        empty = boxes.lower() in {"none", "null", "[]"}
        if phrase in states and states[phrase] != empty:
            return problem("contradictory_category")
        states[phrase] = empty
        if empty:
            continue
        for group in boxes.split(","):
            coordinates = _BOX.fullmatch(group.strip())
            if not coordinates:
                return problem("invalid_box")
            x0, y0, x1, y1 = (int(value) for value in coordinates.groups())
            if x0 >= x1 or y0 >= y1:
                return problem("degenerate_box")
    return None


def protocol_error_message(diagnostics: ModelProtocolDiagnostics | None) -> str:
    """Human action hints based only on controlled reasons and numeric facts."""
    if not diagnostics:
        return "模型输出格式无效或被截断，不能当成零目标。"
    reason = diagnostics["reason"]
    if reason == "unmapped_phrase":
        return "模型返回了未请求的类别，本次结果未采用。请核对检测描述；不会自动归并类别或当成零目标。"
    if reason == "truncated_response":
        repeats = diagnostics["max_identical_box_repetitions"]
        repeated = f"响应中同一坐标最多重复{repeats}次。" if repeats > 1 else ""
        return (
            "模型输出达到长度上限，本次结果未采用。"
            + repeated
            + "请到检测设置的高级设置核对防重复强度和切片，再保存、检查并手动重试；不会采用部分框或自动重试。"
        )
    if reason == "missing_content":
        return "模型没有返回可用正文，本次结果未采用，不能当成零目标。"
    if reason == "oversized_content":
        return "模型响应超过适配器可检查的长度，本次结果未采用，不能当成零目标。"
    if reason == "contradictory_category":
        return "模型对同一类别同时返回有目标和无目标，本次结果未采用，请核对原始响应。"
    if reason in {"invalid_box", "degenerate_box"}:
        return (
            "模型返回了无效或不完整的目标框，本次结果未采用；不会跳过坏框后宣称成功。"
        )
    return "模型返回格式不符合当前检测协议，本次结果未采用，不能当成零目标。"


@dataclass(frozen=True)
class ModelConnection:
    endpoint: str = ""
    model: str = ""
    api_key: str = field(default="EMPTY", repr=False)
    timeout: float = 90.0

    @classmethod
    def from_environment(cls) -> ModelConnection:
        """No implicit .env copying, demo binding, model routing or fallback."""
        return cls(
            os.getenv("VSF_VISION_URL", ""),
            os.getenv("VSF_VISION_MODEL", ""),
            os.getenv("VSF_VISION_API_KEY", "EMPTY"),
        )

    @property
    def configured(self) -> bool:
        try:
            parts = urlsplit(self.endpoint)
        except ValueError:
            return False
        return bool(
            parts.scheme in {"http", "https"}
            and parts.hostname
            and not parts.username
            and not parts.password
            and not parts.query
            and not parts.fragment
            and self.model.strip()
        )

    def public(self) -> dict[str, Any]:
        """Configuration is not a connectivity/accuracy check."""
        return {
            "configured": self.configured,
            "adapter": "rex_openai",
            "prompt_protocol": "rex-detection-native.2",
            "model": self.model if self.configured else None,
            "endpoint": self.endpoint if self.configured else None,
            "connection_checked": False,
            "message": (
                "已配置服务端Rex连接；效果须以本次真实验证为准。"
                if self.configured
                else "服务端视觉模型未配置；不会使用模型管理页的演示连接或自动选择其它模型。"
            ),
        }


def request_settings_for_spec(spec: VisualSkillSpec) -> dict[str, Any] | None:
    """Snapshot the actual grounding parameters, including legacy explicit defaults.

    Authoring currently shares one grounding node. Keep heterogeneous profiles
    distinguishable if another accepted plan supplies more than one node.
    """
    by_node = {
        node.id: rex_decoding_settings(node.params.get("repetition_penalty", 1.05))
        for node in spec.nodes if node.enabled and node.op.startswith("rex.ground@")
    }
    if not by_node:
        return None
    profiles = list(by_node.values())
    return profiles[0] if all(value == profiles[0] for value in profiles) else {"by_node": by_node}


class RecordingRex:
    """Reuse RexGateway, disable hidden retries, preserve/validate raw evidence."""

    _phrases: tuple[str, ...] = ()

    def __init__(self, connection: ModelConnection) -> None:
        self.responses: list[dict[str, Any]] = []
        self.calls = 0
        self.gateway = RexGateway(
            base_url=connection.endpoint,
            model=connection.model,
            api_key=connection.api_key,
            timeout=connection.timeout,
            max_retries=0,
            response_observer=self.observe,
        )

    def observe(self, raw: str | None, finish_reason: str | None) -> None:
        """Validate every category block, including explicit None; never drop bad boxes."""
        if raw is not None and len(raw) <= _MAX_CONTENT:
            self.responses.append({"content": raw, "finish_reason": finish_reason})
        diagnostic = diagnose_rex_response(raw, finish_reason, self._phrases)
        if diagnostic is not None:
            raise ModelProtocolError(diagnostics=diagnostic)

    def detect(
        self, image: Image.Image, phrases: list[str], *, query_prompt: str | None = None,
        repetition_penalty: float = 1.05,
    ) -> list[dict[str, Any]]:
        self.calls += 1
        self._phrases = tuple(phrases)
        kwargs: dict[str, Any] = {"query_prompt": query_prompt}
        if repetition_penalty != 1.05:
            kwargs["repetition_penalty"] = repetition_penalty
        detections = self.gateway.detect(image, phrases, **kwargs)
        unexpected = list(
            dict.fromkeys(d["phrase"] for d in detections if d["phrase"] not in phrases)
        )
        if unexpected:
            response = self.responses[-1] if self.responses else {}
            raise ModelProtocolError(
                diagnostics=_diagnostics(
                    "unmapped_phrase",
                    response.get("content"),
                    response.get("finish_reason"),
                    self._phrases,
                    unexpected,
                )
            )
        return detections

    def close(self) -> None:
        self.gateway.client.close()
