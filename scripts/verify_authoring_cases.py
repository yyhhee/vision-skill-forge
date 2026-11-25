"""Replay an explicitly reviewed QA matrix against the isolated real API.

The matrix supplies actual skill IDs, files and optional expected count bounds.
This utility never changes business semantics, creates ROI coordinates, retries
inference, substitutes fixtures, or calls the planner. Keep failed journals.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import mimetypes
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

from backend.authoring.compilation import fingerprint
from backend.images.storage import write_json


async def verify(origin: str, matrix: Path, output: Path) -> None:
    address = urlsplit(origin)
    if address.hostname not in {"127.0.0.1", "localhost"} or address.port != 6177:
        raise ValueError("Only isolated QA loopback6177 is allowed")
    tasks = json.loads(matrix.read_text(encoding="utf-8"))
    output.mkdir(parents=True, exist_ok=False)
    summaries = []
    async with httpx.AsyncClient(base_url=origin, timeout=180) as client:
        for task in tasks:
            key = task["test_id"]
            if not key or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in key):
                raise ValueError("Unsafe test_id")
            record = {"test": task, "started_at": time.time(), "status": "not_started"}
            try:
                kind = task["media_kind"]
                if kind not in {"image", "video"}:
                    raise ValueError("Explicit image/video kind required")
                skill = task["skill_id"]
                response = await client.get(f"/api/authoring/skills/{skill}")
                response.raise_for_status()
                saved = response.json()
                document = saved["document"]
                doc_hash = fingerprint(document)
                # Save the whole unmodified authoring tree, then reload. Do not
                # rebuild the editor from an execution package.
                response = await client.put(f"/api/authoring/skills/{skill}", json={"expected_revision": saved["revision"], "document": document})
                response.raise_for_status()
                reloaded = (await client.get(f"/api/authoring/skills/{skill}")).json()
                if fingerprint(reloaded["document"]) != doc_hash:
                    raise AssertionError("Full saved draft changed on reload")
                record["roundtrip"] = {"before_revision": saved["revision"], "after_revision": reloaded["revision"], "document_hash": doc_hash, "unchanged": True}
                url = f"/api/authoring/compile?media_kind={kind}"
                before = await client.post(url, json=document)
                before.raise_for_status()
                after = await client.post(url, json=reloaded["document"])
                after.raise_for_status()
                compiled = after.json()
                record["compilation"] = compiled
                if compiled != before.json():
                    raise AssertionError("Reload changed effective plan or issues")
                if compiled["status"] != "compiled":
                    record["status"] = "configuration_blocked"
                else:
                    source = Path(task["path"])
                    content = source.read_bytes()
                    mime = mimetypes.guess_type(source.name)[0] or "application/octet-stream"
                    media_route = "media" if kind == "image" else "video-media"
                    uploaded = await client.post(f"/api/authoring/{media_route}", content=content, headers={"Content-Type": mime})
                    uploaded.raise_for_status()
                    media = uploaded.json()
                    record["input"] = {"sha256": hashlib.sha256(content).hexdigest(), "metadata": media}
                    payload = {"skill_id": skill, "expected_revision": reloaded["revision"], "document_hash": compiled["document_hash"], "request_id": uuid4().hex, "media_id" if kind == "image" else "video_id": media["media_id" if kind == "image" else "video_id"]}
                    start = await client.post(f"/api/authoring/{kind}-runs", json=payload)
                    record["start_http"] = start.status_code
                    record["start"] = start.json()
                    if start.status_code != 202:
                        record["status"] = "preflight_blocked"
                    else:
                        run_id = start.json()["run_id"]
                        deadline = time.monotonic() + 900
                        while True:
                            run_response = await client.get(f"/api/authoring/{kind}-runs/{run_id}")
                            run_response.raise_for_status()
                            run = run_response.json()
                            if run["status"] not in {"queued", "running"}:
                                break
                            if time.monotonic() > deadline:
                                raise TimeoutError("Wait exceeded; run not resubmitted")
                            await asyncio.sleep(0.7)
                        record["run"] = run
                        # Read/reload/history must not submit another inference.
                        loaded_response = await client.get(f"/api/authoring/skills/{skill}")
                        loaded_response.raise_for_status()
                        loaded_again = loaded_response.json()
                        history_response = await client.get(f"/api/authoring/{kind}-runs", params={"skill_id": skill})
                        history_response.raise_for_status()
                        history = history_response.json()
                        persisted_response = await client.get(f"/api/authoring/{kind}-runs/{run_id}")
                        persisted_response.raise_for_status()
                        persisted = persisted_response.json()
                        if fingerprint(loaded_again["document"]) != doc_hash or persisted != run or not any(row["run_id"] == run_id for row in history):
                            raise AssertionError("Saved skill/history reuse did not preserve immutable run")
                        record["reuse"] = {"same_document": True, "same_run": True, "in_history": True, "additional_inference_posts": 0}
                        counts = {result["key"]: len(result["items"]) for result in run.get("results", [])}
                        record["observed_counts"] = counts
                        checks = []
                        for expectation in task.get("expectations", []):
                            count = counts.get(expectation["result_key"])
                            checks.append({"expected": expectation, "observed": count, "passed": count is not None and expectation.get("min", 0) <= count <= expectation.get("max", float("inf"))})
                        record["count_checks"] = checks
                        record["status"] = ("execution_failed" if run["status"] != "succeeded" else "count_check_failed" if any(not check["passed"] for check in checks) else "executed_requires_visual_review")
            except Exception as error:
                record.update(status="audit_error", error={"type": type(error).__name__, "message": str(error)[:400]})
            write_json(output / f"{key}.json", record)
            summary = {"test_id": key, "case_id": task["case_id"], "media": task["media_kind"], "status": record["status"], "run_id": record.get("run", {}).get("run_id"), "model_calls": record.get("run", {}).get("model_calls", 0), "observed_counts": record.get("observed_counts", {})}
            summaries.append(summary)
            write_json(output / "summary.json", {"cases": summaries, "boundary": "Count bounds are not precision/recall. Inspect visual evidence and preserve failures; no automatic semantic repair or model retry."})
            print(json.dumps(summary, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", default="http://127.0.0.1:6177")
    parser.add_argument("--matrix", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--confirm-real-vision", action="store_true", required=True)
    args = parser.parse_args()
    asyncio.run(verify(args.origin, args.matrix, args.output))
