"""Failure explanations do not recover, reinterpret or rerun a model response."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import httpx
import pytest
from PIL import Image

from backend.app import create_app
from backend.images.model import (
    ModelConnection,
    ModelProtocolError,
    RecordingRex,
    diagnose_rex_response,
    protocol_error_message,
)
from tests.test_image_validation import CONNECTION, settle, setup


def block(phrase: str, boxes: str = "None") -> str:
    return (
        f"<|object_ref_start|>{phrase}<|object_ref_end|><|box_start|>{boxes}<|box_end|>"
    )


def test_unknown_category_with_explicit_absence_is_not_a_valid_alias() -> None:
    requested = ["overturned vehicle", "damaged vehicle"]
    raw = block("upturned vehicle") + ", " + block("damaged vehicle")
    diagnostic = diagnose_rex_response(raw, "stop", requested)
    assert diagnostic is not None
    assert diagnostic["reason"] == "unmapped_phrase"
    assert diagnostic["requested_phrases"] == requested
    assert diagnostic["unexpected_phrases"] == ["upturned vehicle"]
    assert diagnostic["complete_box_count"] == 0
    assert "不会自动归并类别" in protocol_error_message(diagnostic)
    # The read-only helper does not mutate either the request or the response.
    assert requested == ["overturned vehicle", "damaged vehicle"]
    assert raw == block("upturned vehicle") + ", " + block("damaged vehicle")
    assert diagnose_rex_response(block("overturned vehicle"), "stop", requested) is None


def test_truncated_repetition_reports_facts_without_adopting_any_complete_boxes() -> (
    None
):
    raw = block("alpha", ",".join(["<1><2><30><40>"] * 7 + ["<3><4><20><25>"]))
    raw += ", <|object_ref_start|>alpha<|object_ref_end|><|box_start|><1><2>"
    diagnostic = diagnose_rex_response(raw, "length", ["alpha"])
    assert diagnostic is not None
    assert diagnostic["reason"] == "truncated_response"
    assert diagnostic["finish_reason"] == "length"
    assert diagnostic["response_characters"] == len(raw)
    assert diagnostic["complete_box_count"] == 8
    assert diagnostic["distinct_box_count"] == 2
    assert diagnostic["max_identical_box_repetitions"] == 7
    message = protocol_error_message(diagnostic)
    assert "高级设置" in message and "防重复强度" in message
    assert "不会采用部分框或自动重试" in message
    # Even apparently valid empty replies are failures when the model says truncated.
    assert (
        diagnose_rex_response("[]", "length", ["alpha"])["reason"]
        == "truncated_response"
    )


@pytest.mark.parametrize(
    "raw,reason",
    [
        (None, "missing_content"),
        ("x" * 100_001, "oversized_content"),
        ("some model prose", "unrecognized_protocol"),
        (block("alpha", "<1><2><30><40>") + "oops", "unrecognized_protocol"),
        (block("alpha", "<1><2><30>"), "invalid_box"),
        (block("alpha", "<30><2><1><40>"), "degenerate_box"),
        (
            block("alpha") + ", " + block("alpha", "<1><2><30><40>"),
            "contradictory_category",
        ),
    ],
    ids=[
        "missing",
        "oversized",
        "prose",
        "trailing",
        "incomplete",
        "reversed",
        "contradictory",
    ],
)
def test_existing_malformed_protocol_remains_fail_closed(
    raw: str | None, reason: str
) -> None:
    adapter = RecordingRex.__new__(RecordingRex)
    adapter.responses = []
    adapter._phrases = ("alpha",)
    with pytest.raises(ModelProtocolError) as caught:
        adapter.observe(raw, "stop")
    diagnostic = caught.value.diagnostics
    assert diagnostic is not None and diagnostic["reason"] == reason
    assert str(caught.value) == "Invalid model response"
    if raw is None or len(raw) > 100_000:
        assert adapter.responses == []
        assert diagnostic["complete_box_count"] == 0


@pytest.mark.parametrize(
    "sensitive",
    [
        "https://host.invalid/v1?key=private-value",
        "C:\\private\\model-key.txt",
        "/private/model-key.txt",
        "sk-do-not-echo-this-secret",
        "Bearer abcdefghijk",
        "api_key private-value",
        "eyJabcdefghijklmnop.abcdef.secret",
        "plain\nprivate-value",
        "a" * 121,
        "a" * 40,
    ],
)
def test_untrusted_phrase_and_finish_reason_are_never_display_contract(
    sensitive: str,
) -> None:
    diagnostic = diagnose_rex_response(
        block(sensitive), sensitive, [sensitive + " requested"]
    )
    assert diagnostic is not None
    encoded = json.dumps(diagnostic)
    assert sensitive not in encoded
    assert diagnostic["finish_reason"] == "other"
    assert diagnostic["requested_phrase_count"] == 1
    assert diagnostic["unexpected_phrase_count"] == 1
    assert diagnostic["requested_phrases"][0].startswith("[类别名")
    assert diagnostic["unexpected_phrases"][0].startswith("[类别名")


def test_phrase_previews_are_bounded_without_hiding_total_mismatch_count() -> None:
    requested = [f"requested {i}" for i in range(11)]
    raw = ", ".join(block(f"unexpected {i}") for i in range(12))
    diagnostic = diagnose_rex_response(raw, "stop", requested)
    assert diagnostic is not None
    assert diagnostic["requested_phrase_count"] == 11
    assert diagnostic["unexpected_phrase_count"] == 12
    assert len(diagnostic["requested_phrases"]) == 8
    assert len(diagnostic["unexpected_phrases"]) == 8


def test_unknown_category_aborts_one_gateway_call_and_keeps_exact_evidence() -> None:
    raw = block("renamed alpha")
    close = Mock()

    class Gateway:
        def __init__(self, **kwargs):
            assert kwargs["max_retries"] == 0
            self.observe = kwargs["response_observer"]
            self.client = SimpleNamespace(close=close)
            self.detect = Mock(side_effect=self.complete)

        def complete(self, image, phrases, **kwargs):
            self.observe(raw, "stop")
            pytest.fail("Protocol failure must stop before permissive parsing")

    with patch("backend.images.model.RexGateway", Gateway):
        adapter = RecordingRex(ModelConnection("http://localhost/v1", "test"))
        with pytest.raises(ModelProtocolError) as caught:
            adapter.detect(Image.new("RGB", (40, 30)), ["alpha"])
        assert caught.value.diagnostics["unexpected_phrases"] == ["renamed alpha"]
        assert adapter.calls == 1
        adapter.gateway.detect.assert_called_once()
        assert adapter.responses == [{"content": raw, "finish_reason": "stop"}]
        adapter.close()
        close.assert_called_once_with()


def test_failed_run_persists_safe_diagnostics_and_never_partial_results(
    tmp_path: Path,
) -> None:
    raw = block("unrequested category", "<1><2><30><40>")

    class FailedDetector:
        def __init__(self, connection):
            self.responses = []

        def detect(self, image, phrases, **kwargs):
            self.responses.append({"content": raw, "finish_reason": "stop"})
            raise ModelProtocolError(
                diagnostics=diagnose_rex_response(raw, "stop", phrases)
            )

        def close(self):
            pass

    async def scenario():
        app = create_app(
            tmp_path, model_connection=CONNECTION, detector_factory=FailedDetector
        )
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://localhost"
        ) as client:
            _, _, payload = await setup(client)
            accepted = await client.post("/api/authoring/image-runs", json=payload)
            assert accepted.status_code == 202
            run_id = accepted.json()["run_id"]
            await settle(app)
            row = (await client.get("/api/authoring/image-runs/" + run_id)).json()
            assert row["status"] == "failed"
            assert row["results"] == [] and row["model_calls"] == 1
            assert row["error"]["code"] == "model_protocol"
            assert row["error"]["diagnostics"]["unexpected_phrases"] == [
                "unrequested category"
            ]
            assert row["model_responses"] == [{"content": raw, "finish_reason": "stop"}]
            assert (
                await client.get("/api/authoring/image-runs/" + run_id)
            ).json() == row
        reopened = create_app(tmp_path, model_connection=ModelConnection())
        async with reopened.router.lifespan_context(reopened), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=reopened), base_url="http://localhost"
        ) as client:
            assert (
                await client.get("/api/authoring/image-runs/" + run_id)
            ).json() == row

    asyncio.run(scenario())


def test_legacy_exception_without_diagnostics_does_not_echo_caller_text() -> None:
    error = ModelProtocolError("Bearer secret C:\\private\\path")
    assert error.diagnostics is None and str(error) == "Invalid model response"
    assert (
        protocol_error_message(error.diagnostics)
        == "模型输出格式无效或被截断，不能当成零目标。"
    )
