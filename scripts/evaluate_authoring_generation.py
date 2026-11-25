"""Explicit local API evaluation; real LLM calls, no credentials in the client.

Use only with an isolated API database. Stores every HTTP response, including
failures. Passing structural assertions does not prove vision-model accuracy.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from backend.authoring.compilation import fingerprint
from backend.images.storage import write_json

CASES = [
    ("simple", "识别人。", "image"),
    ("independent", "检测沙发和椅子，分别标注。", "image"),
    ("attributes", "检测黄色的沙发和白色椅子。", "image"),
    (
        "regions",
        "区域1有穿红色上衣、灰色裤子的人，区域2有至少2个人，则发出区域告警事件。",
        "image",
    ),
    ("temporal", "同一辆车先进入区域1，再在10秒内进入区域2，则发出事件。", "video"),
    ("ambiguous", "区域内人太多时告警。", "image"),
]


async def evaluate(origin: str, output: Path) -> None:
    if urlsplit(origin).hostname not in {"127.0.0.1", "localhost"}:
        raise ValueError("Only an explicit local isolated API is allowed")
    output.mkdir(parents=True, exist_ok=False)
    summaries = []
    async with httpx.AsyncClient(base_url=origin, timeout=140) as client:
        for key, instruction, media in CASES:
            response = await client.post(
                "/api/authoring/generate",
                json={
                    "display_name": "QA真实编排-" + key,
                    "instruction": instruction,
                    "media_requirement": media,
                    "consent": True,
                },
            )
            data = response.json()
            write_json(
                output / (key + ".json"),
                {"status_code": response.status_code, "response": data},
            )
            summary = {"case": key, "http": response.status_code}
            if response.status_code == 200:
                doc = data["document"]
                summary.update(
                    branches=len(doc["branches"]),
                    resources=len(doc["resources"]),
                    pending=len(doc["pending_decisions"]),
                    compile=data["compilation"]["status"],
                    configuration_issues=[
                        i["code"]
                        for i in data["validation"]["issues"]
                        if i["scope"] == "configuration"
                    ],
                    generation_id=doc["generation"]["generation_id"],
                    document_hash=fingerprint(doc),
                )
            summaries.append(summary)
            print(json.dumps(summary, ensure_ascii=True), flush=True)
    write_json(
        output / "summary.json",
        {
            "cases": summaries,
            "boundary": "Real LLM responses require semantic review; no vision inference or preset migration in this evaluation.",
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    asyncio.run(evaluate(args.origin, args.output))
