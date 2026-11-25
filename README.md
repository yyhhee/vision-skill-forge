# Vision Skill Forge

The `next` branch provides the React workbench and authoring API, with 13 editable examples and their reference media. See [Project acceptance](docs/PROJECT_ACCEPTANCE.md) for verified workflows and known detection limits. The original Gradio checkpoint is on `main` and `checkpoint-original-20261020`.

Build inspectable, editable, and executable visual skills from one sentence.

[English](README.md) | [中文](README_zh.md)

---

## Overview

Vision Skill Forge is a visual-skill builder for images and videos. Describe targets, attributes, relationships, regions, counts, temporal behavior, or business events in natural language. The system turns that intent into a typed workflow that can be reviewed, edited, validated, and executed with visible evidence.

The planner composes registered business capabilities into a draft. Manual editing uses the same draft format. A deterministic compiler checks references and lowers the draft to registered execution operators.

## Why Vision Skill Forge?

| Conventional visual demo | Vision Skill Forge |
| --- | --- |
| Detection logic is hidden in code | The generated workflow is visible and editable |
| One prompt maps to one opaque result | Results retain boxes, evidence, decisions, and execution traces |
| Complex tasks require custom coding | Targets, attributes, regions, relations, counts, logic, and events can be composed |
| Similar model queries run repeatedly | Compatible categories for the same inference image/frame are grouped into one grounding request |
| Model output is treated as the business answer | Visual evidence and business decisions are separated |

## Core capabilities

- **One-sentence skill creation** — turn a natural-language request into a complete visual skill.
- **Typed visual workflows** — compile only registered, versioned operators with explicit inputs, outputs, and parameters.
- **Editable business logic** — review and adjust branches, AND / OR / NOT groups, thresholds, regions, relations, events, and trigger policies.
- **Shared multi-category inference** — detect compatible categories together, then perform evidence binding and instance deduplication downstream.
- **Image and video support** — reuse semantic intent while compiling media-specific execution graphs.
- **Explainable results** — inspect annotations, intermediate evidence, node traces, and final business outputs.
- **P01–P13 demonstrations** — ready-made examples for traffic, safety, facility, and infrastructure scenarios.

## How it works

```text
Natural language / blank canvas / saved example
        ↓
Editable skill draft → saved scene and source media
        ↓
Deterministic compilation → typed execution plan
        ↓
Visual inference → evidence binding → logic/events
        ↓
Annotated and explainable result
```

The LLM performs constrained planning. It does not generate runtime code or invent unregistered operators.

## Example requests

```text
Detect people without safety helmets.
Detect yellow sofas and white chairs.
Detect whether multiple lane regions are congested; more than three vehicles in one lane is congestion.
Raise a regional alert when Region 1 contains a person in a red top and gray trousers,
and Region 2 contains at least two people.
Detect bridge defects: exposed reinforcement, cracks, corrosion, seepage, and concrete spalling.
```

## Quick start

Use Python and Node.js with npm. Start the API from the repository root:

```powershell
git clone --branch next https://github.com/yyhhee/vision-skill-forge.git
cd vision-skill-forge
python -m pip install -r requirements-api.txt
$env:VSF_VISION_URL = "http://127.0.0.1:8000/v1"
$env:VSF_VISION_MODEL = "rex-omni-awq"
python -m uvicorn backend.app:create_app --factory --host 127.0.0.1 --port 6176
```

In a second terminal, from the repository root:

```powershell
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 6175 --strictPort
```

Open [the workbench](http://127.0.0.1:6175/skills). Manual editing and example reuse work without model credentials. To generate a draft from a sentence, set `VSF_PLANNER_URL`, `VSF_PLANNER_MODEL` and `VSF_PLANNER_API_KEY` in the API process environment. Real image and video validation require the configured Rex service. Supply `VSF_VISION_API_KEY` only if that service requires authentication. Keep credentials local. Saved drafts and run records default to `data/authoring/`, or set `VSF_AUTHORING_DATA` to use a separate directory.

## Workflow in the UI

1. Start on a blank canvas, describe the task in a sentence, or open a saved example.
2. Edit the targets, conditions, branches, and outputs on the canvas.
3. Add only the scene resources the task needs, such as regions or direction references.
4. Save the skill and check its configuration.
5. Run it on an image or video and inspect the evidence and result.

## Preset demonstrations

| ID | Skill |
| --- | --- |
| P01 | Fire and smoke detection |
| P02 | Traffic accident detection |
| P03 | Special vehicle detection |
| P04 | Highway congestion |
| P05 | Wrong-way driving |
| P06 | Person dwelling in a lane |
| P07 | Illegal parking |
| P08 | Road debris |
| P09 | Person without a safety helmet |
| P10 | Work at height without a safety rope |
| P11 | Service-area garbage |
| P12 | Person fall detection |
| P13 | Bridge damage |

The workbench loads full editable examples and media from `examples/authoring/`. `presets_v2/` retains the original reference packages.

## Repository layout

```text
vision-skill-forge/
├── backend/           # Authoring API, saved skills, and validation runs
├── frontend/          # React workbench and browser tests
├── examples/authoring/ # Saved examples and their reference media
├── app_v2.py          # Original Gradio entry point
├── clients/           # Planner and Rex clients
├── core/              # Semantic IR, compiler, editor, validation, and runtime
├── operators/         # Registered typed execution operators
├── presets_v2/        # P01–P13 preset skill packages
├── scripts/           # Acceptance and maintenance scripts
├── tests/             # Automated tests and reproduction fixtures
├── data/              # Demo media and local runtime artifacts
└── .env.example       # Environment configuration template
```

## Testing and reproduction

```powershell
python -m pytest tests -q
cd frontend
npm test
npm run typecheck
npm run build
```

Execution results must come from actual runs. Expected outputs must never be presented as successful runtime results.
Real-model acceptance is recorded separately in the project report. Compatible categories share each inference request. A video submits requests for its sampled frames, and enabling tiling adds requests for the selected tiles.

## Checkpoints and restoration

The `next` branch contains the connected workbench. See [Version history and restoration](docs/VERSION_HISTORY.md) for the original Gradio checkpoint and safe restoration instructions.

## Design principles

- Generated skills must remain inspectable and editable.
- Visual evidence must remain separate from business decisions.
- Operators must have explicit versions, parameters, and input/output types.
- Media preprocessing, grounding, tracking, logic, and temporal behavior must remain explicit in the effective workflow.
- Scene resources such as ROIs are required only when the task semantics require them.
- Existing skills remain compatible unless an explicit migration is performed.

## What this project does not do

- It does not let the LLM generate arbitrary executable code.
- It does not hide missing configuration behind fabricated defaults.
- It does not use expected answers as model outputs.
- It does not replace scenario-specific acceptance testing or human review for high-risk deployments.

## Project status

The workbench supports file-based image and video validation. Camera ingestion and deployment management are planned. See the [acceptance report](docs/PROJECT_ACCEPTANCE.md) for current limitations.
