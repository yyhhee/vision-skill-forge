from copy import deepcopy
import pytest
from tests.test_authoring_api import configured, run


def full_document():
    doc = configured()
    doc["media_requirement"] = "video"
    branch = doc["branches"][0]
    branch["media_type"] = "video"
    atom = branch["conditions"][0]
    atom["time"] = {"mode":"continuous", "duration_seconds":2, "identity_scope":"object", "identity_source_ref":"condition:detect"}
    atom["validity"] = {"mode":"hold", "seconds":3}
    another = deepcopy(atom)
    another["key"] = "other"
    another["time"] = None
    branch["conditions"] = [{"key":"group", "name":"括号", "operator":"OR", "children":[atom, another]}]
    second = deepcopy(branch)
    second.update(key="b2",name="第二分支",conditions=[{"key":"second", "name":"其它目标", "capability_id":"target.detect", "parameters":{"targets":["object"]}}])
    doc["branches"].append(second)
    doc["patterns"]=[{"key":"order","name":"先后","mode":"sequence","branch_keys":["b1","b2"],"transition":{"from_anchor":"previous.end","minimum_seconds":1,"maximum_seconds":9}}]
    doc["final_decision"]={"name":"最终","source_refs":["pattern:order"],"combination":"AND"}
    doc["results"][0]["source_ref"]="condition:detect"
    doc["resources"]=[{"key":"area","name":"区域","resource_type":"region","semantic_role":"test","media_types":["video"]}]
    doc["scene_profiles"]=[{"scene_profile_id":"scene","display_name":"标注","media_fingerprint":"f"*64,"collections":[{"requirement_id":"area","completed":True,"items":[{"resource_id":"area_instance","resource_type":"region","display_name":"区域","semantic_role":"test","geometry":{"coordinate_space":"normalized","points":[[.1,.1],[.8,.1],[.8,.8],[.1,.8]]}}]}]}]
    return doc


def test_full_editing_roundtrip_and_preview_does_not_write(tmp_path):
    async def scenario(c):
        preview=await c.post("/api/authoring/preview",json=full_document())
        assert preview.status_code==200,preview.text
        expected=preview.json()["document"]
        # Qualification now has an actual EventSet contract. This historical
        # fixture intentionally keeps its former raw-entity output and a self
        # identity reference: preserve/save it, but report those incompatibilities.
        assert preview.json()["validation"]["draft_valid"] is False
        assert {i["code"] for i in preview.json()["validation"]["issues"]} >= {"output_type", "time_identity"}
        assert expected["branches"][0]["conditions"][0]["children"][0]["validity"]["seconds"]==3
        assert (await c.get("/api/authoring/skills")).json()==[]
        row=(await c.post("/api/authoring/skills",json={"display_name":"保存"})).json()
        route="/api/authoring/skills/"+row["skill_id"]
        saved=await c.put(route,json={"expected_revision":1,"document":expected})
        assert saved.status_code==200,saved.text
        assert (await c.get(route)).json()["document"]==expected
        assert not saved.json()["validation"]["can_compile"]
        assert not saved.json()["validation"]["can_run"]
    run(tmp_path,scenario)


@pytest.mark.parametrize("case,code",[("image_time","image_time"),("image_hold","image_validity"),("identity","time_identity"),("gap","transition_gap"),("cycle","pattern_cycle"),("geometry","scene_geometry"),("unfinished","resource_unfinished"),("empty_pattern","pattern_empty"),("mixed_media","pattern_media")])
def test_invalid_editing_is_reported_without_repair(tmp_path,case,code):
    doc=full_document()
    atom=doc["branches"][0]["conditions"][0]["children"][0]
    if case.startswith("image"):
        doc["media_requirement"]="both";doc["branches"][0]["media_type"]="image"
    if case=="identity":atom["time"]["identity_source_ref"]="condition:missing"
    if case in {"geometry", "unfinished"}:
        # Unused annotations are editable inventory. These cases deliberately
        # require the region before testing its geometry/completion guard.
        doc["patterns"][0].update(correlation_scope="region", correlation_source_ref="resource:area")
    if case=="gap":doc["patterns"][0]["transition"]["minimum_seconds"]=10
    if case=="cycle":doc["patterns"][0]["branch_keys"]=["order"]
    if case=="geometry":doc["scene_profiles"][0]["collections"][0]["items"][0]["geometry"]["points"][0]=[2,1]
    if case=="unfinished":doc["scene_profiles"] = []
    if case=="empty_pattern":doc["patterns"][0]["branch_keys"]=[]
    if case=="mixed_media":doc["branches"][1]["media_type"]="image"
    async def scenario(c):
        response=await c.post("/api/authoring/preview",json=doc)
        assert response.status_code==200,response.text
        assert code in {i["code"] for i in response.json()["validation"]["issues"]}
        assert response.json()["document"]["branches"][0]["conditions"][0]["children"][0]["time"]["duration_seconds"]==2
        assert (await c.get("/api/authoring/skills")).json()==[]
    run(tmp_path,scenario)
