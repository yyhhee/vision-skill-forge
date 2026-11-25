"""Strict per-category empty responses are data, not arbitrary prose or model accuracy."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from PIL import Image

from backend.images.model import ModelConnection, ModelProtocolError, RecordingRex
from clients.rex_client import parse_detection_tokens
from clients.rex_client import RexGateway


def block(phrase: str, boxes: str) -> str:
    return (
        f"<|object_ref_start|>{phrase}<|object_ref_end|><|box_start|>{boxes}<|box_end|>"
    )


def test_rex_uses_its_native_multicategory_query_and_keeps_custom_query_explicit():
    client = Mock()
    client.chat.completions.create.return_value = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=block("small part", "None") + block("large subject", "None")), finish_reason="stop")])
    gateway = RexGateway(client=client)
    gateway.detect(Image.new("RGB", (100, 100)), ["small part", "large subject"])
    sent = client.chat.completions.create.call_args.kwargs["messages"][1]["content"][1]["text"]
    assert sent == "Detect small part, large subject. Output the bounding box coordinates in [x0, y0, x1, y1] format."
    gateway.detect(Image.new("RGB", (100, 100)), ["small part", "large subject"], query_prompt="Detect small part, large subject carefully")
    custom = client.chat.completions.create.call_args.kwargs["messages"][1]["content"][1]["text"]
    assert custom == "Detect small part, large subject carefully. Output the bounding box coordinates in [x0, y0, x1, y1] format."


@pytest.mark.parametrize(
    "raw",
    [
        block("alpha", "None"),
        block("alpha", "None") + ", " + block("beta", "None"),
        block("alpha", "<1><2><30><40>") + ", " + block("beta", "None"),
    ],
)
def test_explicit_tagged_absence_and_mixed_response_are_valid(raw: str) -> None:
    adapter = RecordingRex.__new__(RecordingRex)
    adapter.responses = []
    adapter._phrases = ("alpha", "beta")
    adapter.observe(raw, "stop")
    assert adapter.responses == [{"content": raw, "finish_reason": "stop"}]


@pytest.mark.parametrize(
    "raw",
    [
        block("unknown", "None"),
        block("alpha", ""),
        block("alpha", "<1><2><3>"),
        block("alpha", "<1><2><30><40>,<3><4>"),
        block("alpha", "None,<1><2><30><40>"),
        block("alpha", "<1000><2><30><40>"),
        block("alpha", "<-1><2><30><40>"),
        block("alpha", "<30><2><1><40>"),
        block("alpha", "None") + "not really empty",
        block("alpha", "None") + ", " + block("alpha", "<1><2><30><40>"),
    ],
)
def test_unknown_or_partially_malformed_output_is_not_a_successful_zero(
    raw: str,
) -> None:
    adapter = RecordingRex.__new__(RecordingRex)
    adapter.responses = []
    adapter._phrases = ("alpha", "beta")
    with pytest.raises(ModelProtocolError):
        adapter.observe(raw, "stop")


def test_adapter_validates_requested_categories_in_one_gateway_call_and_closes() -> (
    None
):
    raw = block("alpha", "<1><2><30><40>") + ", " + block("beta", "None")
    closed = Mock()

    class Gateway:
        def __init__(self, **kwargs):
            assert kwargs["max_retries"] == 0
            self.observe = kwargs["response_observer"]
            self.client = SimpleNamespace(close=closed)
            self.detect = Mock(side_effect=self.complete)

        def complete(self, image, phrases, **kwargs):
            assert phrases == ["alpha", "beta"]
            self.observe(raw, "stop")
            return parse_detection_tokens(raw)

    with patch("backend.images.model.RexGateway", Gateway):
        adapter = RecordingRex(ModelConnection("http://localhost/v1", "test"))
        result = adapter.detect(Image.new("RGB", (40, 30)), ["alpha", "beta"])
        assert [r["phrase"] for r in result] == ["alpha"]
        assert adapter.calls == 1 and len(adapter.responses) == 1
        adapter.close()
        closed.assert_called_once_with()
