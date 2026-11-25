"""Explicit saved preparation settings, not model-accuracy assertions."""

import pytest
from pydantic import ValidationError

from backend.authoring.execution_settings import ExecutionSettings
from backend.authoring.schema import AuthoringDraft


def test_settings_defaults_and_plan_mappings_are_explicit():
    settings = ExecutionSettings()
    assert settings.sample_params() == {
        "mode": "fps",
        "fps": 1,
        "start_seconds": 0,
        "end_seconds": 30,
        "max_frames": 60,
    }
    assert settings.resize_params() == {"mode": "long_side", "long_side": 1280}
    assert settings.tile_params()["include_full_frame"] is True
    assert settings.dedup_params() == {
        "metric": "instance",
        "threshold": 0.45,
        "keep": "best_localization",
    }
    draft = AuthoringDraft(
        display_name="设置闭环",
        execution_settings={
            "sample_fps": 2,
            "tile_enabled": True,
            "prompt_override": "Detect small object, large object",
        },
    )
    assert AuthoringDraft.model_validate_json(draft.model_dump_json()) == draft
    assert draft.execution_settings.sample_fps == 2


@pytest.mark.parametrize(
    "value",
    [
        {"sample_fps": 0},
        {"sample_fps": 11},
        {"sample_fps": float("inf")},
        {"max_video_seconds": 121},
        {"max_frames": 301},
        {"max_frames": True},
        {"max_side": 8192},
        {"tile_width": 0},
        {"overlap_x": 0.9},
        {"dedup_metric": "auto"},
        {"dedup_keep": "largest"},
        {"prompt_override": " "},
        {"prompt_override": "bad\x00prompt"},
        {"prompt_override": "a" * 2001},
        {"repetition_penalty": True},
        {"repetition_penalty": "1.15"},
        {"repetition_penalty": 0.99},
        {"repetition_penalty": 2.01},
        {"repetition_penalty": float("nan")},
        {"repetition_penalty": float("inf")},
        {"auto_route": True},
    ],
)
def test_invalid_or_invented_settings_are_not_silently_repaired(value):
    with pytest.raises(ValidationError):
        ExecutionSettings.model_validate(value)


def test_prompt_override_keeps_exact_human_content_until_cleared():
    text = "  Detect crack, exposed rebar\nUse the requested exact categories.  "
    settings = ExecutionSettings(prompt_override=text)
    assert settings.prompt_override == text
    assert ExecutionSettings(prompt_override=None).prompt_override is None
