"""Saved decoding controls must match the single actual native Rex request."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from PIL import Image

from clients.rex_client import RexGateway, rex_decoding_settings


def client_returning_none() -> Mock:
    client = Mock()
    client.chat.completions.create.return_value = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="None"), finish_reason="stop")]
    )
    return client


def test_native_decoding_defaults_are_explicit_and_independently_owned():
    settings = rex_decoding_settings()
    assert settings == {
        "temperature": 0.0,
        "top_p": 0.05,
        "max_tokens": 2048,
        "stop": ["<|im_end|>"],
        "extra_body": {
            "top_k": 1,
            "repetition_penalty": 1.05,
            "skip_special_tokens": False,
            "spaces_between_special_tokens": False,
        },
    }
    settings["stop"].clear()
    settings["extra_body"]["repetition_penalty"] = 2.0
    assert rex_decoding_settings()["stop"] == ["<|im_end|>"]
    assert rex_decoding_settings()["extra_body"]["repetition_penalty"] == 1.05


@pytest.mark.parametrize("penalty", [1, 1.05, 1.15, 2])
def test_saved_repetition_penalty_reaches_one_multicategory_request(penalty):
    client = client_returning_none()
    gateway = RexGateway(client=client)
    gateway.detect(Image.new("RGB", (24, 24)), ["small part", "large object"], repetition_penalty=penalty)
    client.chat.completions.create.assert_called_once()
    request = client.chat.completions.create.call_args.kwargs
    assert {key: request[key] for key in rex_decoding_settings()} == rex_decoding_settings(penalty)
    assert request["messages"][1]["content"][1]["text"] == (
        "Detect small part, large object. Output the bounding box coordinates in [x0, y0, x1, y1] format."
    )


@pytest.mark.parametrize("penalty", [True, False, None, "1.15", float("nan"), float("inf"), float("-inf"), 0.99, 2.01, 10**500])
def test_invalid_decoding_is_rejected_before_any_request(penalty):
    client = client_returning_none()
    with pytest.raises(ValueError, match="repetition_penalty"):
        rex_decoding_settings(penalty)
    with pytest.raises(ValueError, match="repetition_penalty"):
        RexGateway(client=client).detect(Image.new("RGB", (24, 24)), ["object"], repetition_penalty=penalty)
    client.chat.completions.create.assert_not_called()


def test_failed_protocol_observer_prevents_adoption_without_another_request():
    client = client_returning_none()
    observer = Mock(side_effect=ValueError("invalid complete response"))
    with pytest.raises(ValueError, match="invalid complete response"):
        RexGateway(client=client, response_observer=observer).detect(
            Image.new("RGB", (24, 24)), ["object"], repetition_penalty=1.15
        )
    client.chat.completions.create.assert_called_once()
    observer.assert_called_once_with("None", "stop")
