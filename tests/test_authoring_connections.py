"""Canvas edits stay saveable and never bypass source/type/cycle validation."""
from copy import deepcopy

import pytest
from pydantic import ValidationError

from backend.authoring.schema import AuthoringDraft, AuthoringBusiness
from tests.test_authoring_api import configured, run


def filtered_document():
    document = configured()
    document["branches"].append({
        "key": "selected",
        "name": "筛选结果",
        "media_type": "image",
        "conditions": [{
            "key": "filter",
            "name": "筛选椅子",
            "capability_id": "target.filter_class",
            "parameters": {"source": "branch:b1", "labels": ["chair"], "mode": "include"},
        }],
    })
    document["results"][0]["source_ref"] = "branch:selected"
    return document


def test_manual_connection_compiles_and_retains_selected_output(tmp_path):
    document = filtered_document()

    async def scenario(client):
        validation = await client.post("/api/authoring/validate", json=document)
        assert validation.status_code == 200
        assert validation.json()["draft_valid"] is True
        compilation = await client.post("/api/authoring/compile", json=document)
        assert compilation.status_code == 200, compilation.text
        report = compilation.json()
        assert report["status"] == "compiled", report
        assert report["models_called"] is False
        assert report["artifact"]["output_bindings"][0]["source_ref"] == "branch:selected"
        assert report["artifact"]["draft_snapshot"] == AuthoringDraft.model_validate(document).model_dump(mode="json")

    run(tmp_path, scenario)


@pytest.mark.parametrize("case,code", [
    ("self", "invalid_source"),
    ("branch_alias", "source_cycle"),
    ("pair", "source_cycle"),
    ("nested_group", "source_cycle"),
    ("dangling", "invalid_source"),
    ("wrong_type", "source_type"),
    ("wrong_output_type", "output_type"),
    ("final_duplicate", "final_duplicate"),
])
def test_invalid_connections_save_exactly_but_never_compile(tmp_path, case, code):
    document = filtered_document()
    condition = document["branches"][1]["conditions"][0]
    if case == "self":
        condition["parameters"]["source"] = "condition:filter"
    elif case == "branch_alias":
        condition["parameters"]["source"] = "branch:selected"
    elif case == "pair":
        other = deepcopy(condition)
        other["key"] = "other_filter"
        other["parameters"]["source"] = "condition:filter"
        condition["parameters"]["source"] = "condition:other_filter"
        document["branches"][1]["conditions"].append(other)
        document["results"][0]["result_kind"] = "boolean"
    elif case == "nested_group":
        event = {"key": "event", "name": "组合事件", "capability_id": "event.detect_or_compose", "parameters": {
            "source": "condition:group", "method": "condition_composition", "event_label": "组合事件",
        }}
        document["branches"][1]["conditions"] = [{"key": "group", "name": "嵌套条件", "operator": "AND", "children": [condition, event]}]
        document["results"][0]["result_kind"] = "boolean"
    elif case == "dangling":
        condition["parameters"]["source"] = "condition:deleted"
    elif case == "wrong_type":
        document["branches"][0]["conditions"][0]["negated"] = True
    elif case == "wrong_output_type":
        document["results"][0]["result_kind"] = "count"
    elif case == "final_duplicate":
        document["final_decision"] = {"name": "最终", "source_refs": ["branch:b1", "branch:b1"], "combination": "N_OF_M", "required_count": 2}
    expected = AuthoringDraft.model_validate(document).model_dump(mode="json")

    async def scenario(client):
        row = (await client.post("/api/authoring/skills", json={"display_name": "连线草稿"})).json()
        route = "/api/authoring/skills/" + row["skill_id"]
        saved = await client.put(route, json={"expected_revision": 1, "document": document})
        assert saved.status_code == 200, saved.text
        assert saved.json()["document"] == expected
        assert saved.json()["validation"]["draft_valid"] is False
        assert code in {issue["code"] for issue in saved.json()["validation"]["issues"]}
        assert (await client.get(route)).json()["document"] == expected
        report = (await client.post("/api/authoring/compile", json=document)).json()
        assert report["status"] == "blocked"
        assert report["artifact"] is None
        assert report["models_called"] is False

    run(tmp_path, scenario)


@pytest.mark.parametrize("case,code", [("output", "output_source"), ("final", "final_empty"), ("condition", "required_parameter")])
def test_disconnect_save_load_reconnect_without_semantic_repair(tmp_path, case, code):
    connected = filtered_document()
    if case == "final":
        connected["final_decision"] = {"name": "最终", "source_refs": ["branch:selected"], "combination": "AND"}
        connected["results"][0].update(source_ref="final:primary", result_kind="boolean")
    disconnected = deepcopy(connected)
    if case == "output":
        disconnected["results"][0]["source_ref"] = ""
    elif case == "final":
        disconnected["final_decision"]["source_refs"] = []
    else:
        disconnected["branches"][1]["conditions"][0]["parameters"]["source"] = ""
    expected = AuthoringDraft.model_validate(disconnected).model_dump(mode="json")

    async def scenario(client):
        row = (await client.post("/api/authoring/skills", json={"display_name": "未完成连线"})).json()
        route = "/api/authoring/skills/" + row["skill_id"]
        saved = await client.put(route, json={"expected_revision": 1, "document": disconnected})
        assert saved.status_code == 200, saved.text
        assert saved.json()["document"] == expected
        assert code in {issue["code"] for issue in saved.json()["validation"]["issues"]}
        assert saved.json()["validation"]["draft_valid"] is False
        assert (await client.get(route)).json()["document"] == expected
        blocked = (await client.post("/api/authoring/compile", json=disconnected)).json()
        assert blocked["status"] == "blocked" and blocked["artifact"] is None
        restored = await client.put(route, json={"expected_revision": 2, "document": connected})
        assert restored.status_code == 200, restored.text
        assert restored.json()["validation"]["draft_valid"] is True
        compiled = (await client.post("/api/authoring/compile", json=connected)).json()
        assert compiled["status"] == "compiled", compiled

    run(tmp_path, scenario)


def test_authoring_disconnect_does_not_relax_model_facing_business_schema():
    document = configured()
    document["results"][0]["source_ref"] = ""
    with pytest.raises(ValidationError):
        AuthoringBusiness.model_validate({key: value for key, value in document.items() if key != "display_name"})
    document = configured()
    document["final_decision"] = {"name": "最终", "source_refs": [], "combination": "AND"}
    with pytest.raises(ValidationError):
        AuthoringBusiness.model_validate({key: value for key, value in document.items() if key != "display_name"})


def test_long_source_chain_is_validated_without_python_recursion_failure(tmp_path):
    document = configured()
    document["branches"] = []
    for branch_index in range(3):
        conditions = []
        for offset in range(400):
            index = branch_index * 400 + offset
            conditions.append({
                "key": f"item{index}", "name": "检测" if index == 0 else "筛选",
                "capability_id": "target.detect" if index == 0 else "target.filter_class",
                "parameters": {"targets": ["object"]} if index == 0 else {"source": f"condition:item{index - 1}", "labels": ["object"]},
            })
        document["branches"].append({"key": f"branch{branch_index}", "name": "条件链", "media_type": "image", "conditions": conditions})
    document["results"][0].update(source_ref="condition:item1199", result_kind="entities")

    async def scenario(client):
        response = await client.post("/api/authoring/validate", json=document)
        assert response.status_code == 200, response.text
        assert response.json()["draft_valid"] is True, response.json()

    run(tmp_path, scenario)
