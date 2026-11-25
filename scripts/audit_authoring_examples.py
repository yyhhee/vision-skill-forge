"""Explicit real-planner audit of bundled descriptions in an isolated authoring API.

This saves editable QA drafts only. It never repairs, annotates or executes them,
and never treats generation/HTTP success as semantic or vision acceptance.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

from backend.images.storage import write_json


async def audit(origin: str, output: Path, case_ids: list[str] | None = None, overrides: dict[str, str] | None = None, media_kind: str | None = None) -> None:
    parsed = urlsplit(origin)
    if parsed.hostname not in {"127.0.0.1", "localhost"} or parsed.port != 6177:
        raise ValueError("Use the isolated QA API on loopback6177 only")
    output.mkdir(parents=True, exist_ok=False)
    summaries: list[dict] = []
    async with httpx.AsyncClient(base_url=origin, timeout=145) as client:
        listing = await client.get("/api/authoring/examples")
        listing.raise_for_status()
        examples = listing.json()["items"]
        if case_ids:
            selected = set(case_ids)
            unknown = selected.difference(example["id"] for example in examples)
            if unknown:
                raise ValueError("Unknown example IDs: " + ", ".join(sorted(unknown)))
            examples = [example for example in examples if example["id"] in selected]
        for example in examples:
            media = media_kind or ("image" if "image" in example["media"] else "video")
            if media not in example["media"]:
                raise ValueError("Requested media is outside example contract")
            response = await client.post(
                "/api/authoring/generate",
                json={
                    "display_name": "QA新流程-" + example["id"],
                    "instruction": (overrides or {}).get(example["id"], example["instruction"]),
                    "media_requirement": media,
                    "consent": True,
                },
            )
            preview = response.json()
            item = {
                "case_id": example["id"],
                "selected_media": media,
                "source": example,
                "generation_http": response.status_code,
                "preview": preview,
            }
            summary = {
                "case_id": example["id"],
                "media": media,
                "http": response.status_code,
            }
            if response.status_code == 200:
                document = preview["document"]
                document["reference_example"] = {
                    "id": example["id"],
                    "name": example["name"],
                    "source_sha256": example["source_sha256"],
                    "creation_mode": "regenerate_from_description",
                }
                saved = await client.post(
                    "/api/authoring/skills/from-draft",
                    json={
                        "creation_id": uuid4().hex,
                        "document": document,
                    },
                )
                item["saved_http"] = saved.status_code
                item["saved"] = saved.json()
                summary.update(
                    skill_id=saved.json().get("skill_id"),
                    branches=len(document["branches"]),
                    resources=len(document["resources"]),
                    compile=preview["compilation"]["status"],
                    issues=[
                        {
                            "target": i["target"],
                            "path": i["path"],
                            "message": i["message"],
                        }
                        for i in preview["compilation"]["issues"]
                    ],
                )
            summaries.append(summary)
            write_json(output / (example["id"] + ".json"), item)
            write_json(
                output / "summary.json",
                {
                    "cases": summaries,
                    "boundary": "Real generation and saved QA drafts only; manual semantic review and image/video effect validation remain separate.",
                },
            )
            print(
                json.dumps(
                    {k: v for k, v in summary.items() if k != "issues"},
                    ensure_ascii=True,
                ),
                flush=True,
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", default="http://127.0.0.1:6177")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--confirm-real-planner", action="store_true", required=True)
    parser.add_argument(
        "--case-id",
        action="append",
        help="Audit only selected catalog IDs; repeat as needed",
    )
    parser.add_argument("--instruction-overrides", type=Path, help="Explicit reviewed clarifications, never an automatic repair")
    parser.add_argument("--media", choices=["image", "video"])
    args = parser.parse_args()
    overrides = json.loads(args.instruction_overrides.read_text(encoding="utf-8")) if args.instruction_overrides else None
    asyncio.run(audit(args.origin, args.output, args.case_id, overrides, args.media))
