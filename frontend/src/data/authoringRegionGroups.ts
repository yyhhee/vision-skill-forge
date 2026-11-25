import {
  authoringDependents,
  authoringKey,
  type AuthoringDraft,
} from "./authoringApi";

export const resourceRuleNames = (document: AuthoringDraft, key: string) => [
  ...new Set(
    authoringDependents(
      {
        ...document,
        branches: document.branches ?? [],
        results: document.results ?? [],
        patterns: document.patterns ?? [],
        resources: document.resources ?? [],
        scene_profiles: document.scene_profiles ?? [],
      },
      `resource:${key}`,
    ),
  ),
];

type RegionMove = {
  sceneId: string;
  sourceKey: string;
  targetKey: string;
  itemId: string;
};

/** Explicitly move one unused shape; never retarget a condition or copy geometry. */
export function moveRegionToGroup(
  document: AuthoringDraft,
  choice: RegionMove,
) {
  const source = document.resources.find(
    (entry) => entry.key === choice.sourceKey,
  );
  const target = document.resources.find(
    (entry) => entry.key === choice.targetKey,
  );
  if (
    !source ||
    !target ||
    source === target ||
    source.resource_type !== "region" ||
    target.resource_type !== "region"
  )
    throw Error("请选择两个不同的区域组。");
  if (!source.media_types.some((media) => target.media_types.includes(media)))
    throw Error("这两个区域组适用的媒体不同，不能合并标注。");
  const dependencies = resourceRuleNames(document, source.key);
  if (dependencies.length)
    throw Error(
      `原区域组仍用于：${dependencies.join("、")}。请先编辑关联规则，不能直接移走标注。`,
    );
  const scene = document.scene_profiles.find(
    (entry) => entry.scene_profile_id === choice.sceneId,
  );
  const from = scene?.collections.find(
    (entry) => entry.requirement_id === source.key,
  );
  const item = from?.items.find((entry) => entry.resource_id === choice.itemId);
  if (!scene || !from || !item || item.resource_type !== "region")
    throw Error("当前区域已不存在，请重新选择。");
  const points = item.geometry.points;
  if (
    !Array.isArray(points) ||
    points.length < 3 ||
    points.some(
      (point) =>
        !Array.isArray(point) ||
        point.length !== 2 ||
        point.some(
          (value) =>
            typeof value !== "number" ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > 1,
        ),
    )
  )
    throw Error("请先完成当前区域的绘制，再加入已有区域组。");
  if (
    document.resources.some(
      (entry) => entry.paired_region_key === source.key,
    ) ||
    scene.collections.some((entry) =>
      entry.items.some(
        (candidate) => candidate.paired_resource_id === item.resource_id,
      ),
    )
  )
    throw Error("原区域组已有配对方向，请先修改方向配对，不能直接移走标注。");
  const into = scene.collections.find(
    (entry) => entry.requirement_id === target.key,
  );
  if (into?.items.some((entry) => entry.resource_id === item.resource_id))
    throw Error("目标区域组已有同一标注，请检查重复标识。");
  const next = structuredClone(document);
  const nextScene = next.scene_profiles.find(
    (entry) => entry.scene_profile_id === scene.scene_profile_id,
  )!;
  const nextSource = nextScene.collections.find(
    (entry) => entry.requirement_id === source.key,
  )!;
  let nextTarget = nextScene.collections.find(
    (entry) => entry.requirement_id === target.key,
  );
  if (!nextTarget) {
    nextTarget = {
      requirement_id: target.key,
      completed: from.completed,
      items: [],
    };
    nextScene.collections.push(nextTarget);
  }
  nextTarget.items.push(
    nextSource.items.splice(
      nextSource.items.findIndex(
        (entry) => entry.resource_id === item.resource_id,
      ),
      1,
    )[0],
  );
  nextTarget.completed = nextTarget.completed && from.completed;
  if (!nextSource.items.length) nextSource.completed = false;
  return next;
}

export function directionGroupsForRegion(
  document: AuthoringDraft,
  regionKey: string,
) {
  const region = document.resources.find(
    (entry) => entry.key === regionKey && entry.resource_type === "region",
  );
  return document.resources.filter(
    (entry) =>
      entry.resource_type === "direction" &&
      entry.paired_region_key === regionKey &&
      !!region?.media_types.some((media) => entry.media_types.includes(media)),
  );
}

/** Adopt a manually drawn, unused arrow into the exact rule-bound direction group. */
export function useExistingDirection(
  document: AuthoringDraft,
  choice: {
    sceneId: string;
    sourceKey: string;
    itemId: string;
    targetKey: string;
    regionId: string;
  },
) {
  const source = document.resources.find(
    (entry) =>
      entry.key === choice.sourceKey && entry.resource_type === "direction",
  );
  const target = document.resources.find(
    (entry) =>
      entry.key === choice.targetKey && entry.resource_type === "direction",
  );
  const scene = document.scene_profiles.find(
    (entry) => entry.scene_profile_id === choice.sceneId,
  );
  const from = scene?.collections.find(
    (entry) => entry.requirement_id === choice.sourceKey,
  );
  const arrow = from?.items.find(
    (entry) => entry.resource_id === choice.itemId,
  );
  const area = scene?.collections
    .find((entry) => entry.requirement_id === target?.paired_region_key)
    ?.items.find((entry) => entry.resource_id === choice.regionId);
  if (
    !source ||
    !target ||
    source === target ||
    !scene ||
    !from ||
    !arrow ||
    !area ||
    area.resource_type !== "region" ||
    arrow.resource_type !== "direction"
  )
    throw Error("请选择未使用的方向和当前区域对应的参考方向规则。");
  const dependencies = resourceRuleNames(document, source.key);
  if (dependencies.length)
    throw Error(`原方向仍用于：${dependencies.join("、")}，不能直接移走。`);
  if (arrow.paired_resource_id)
    throw Error("这条方向已有对应区域，请先取消原配对再选择。");
  const points = arrow.geometry.points;
  if (
    !Array.isArray(points) ||
    points.length !== 2 ||
    points.some(
      (point) =>
        !Array.isArray(point) ||
        point.length !== 2 ||
        point.some(
          (value) =>
            typeof value !== "number" ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > 1,
        ),
    )
  )
    throw Error("请先完整绘制方向的两个端点。");
  if (!source.media_types.some((media) => target.media_types.includes(media)))
    throw Error("方向适用的媒体不同，不能关联。");
  const into = scene.collections.find(
    (entry) => entry.requirement_id === target.key,
  );
  if (
    into?.items.some(
      (entry) =>
        entry.paired_resource_id === area.resource_id ||
        entry.resource_id === arrow.resource_id,
    )
  )
    throw Error("当前区域已有对应方向，不会覆盖；请先编辑原方向。");
  const next = structuredClone(document);
  const nextScene = next.scene_profiles.find(
    (entry) => entry.scene_profile_id === scene.scene_profile_id,
  )!;
  const nextSource = nextScene.collections.find(
    (entry) => entry.requirement_id === source.key,
  )!;
  let nextTarget = nextScene.collections.find(
    (entry) => entry.requirement_id === target.key,
  );
  if (!nextTarget) {
    nextTarget = { requirement_id: target.key, completed: false, items: [] };
    nextScene.collections.push(nextTarget);
  }
  const moved = nextSource.items.splice(
    nextSource.items.findIndex(
      (entry) => entry.resource_id === arrow.resource_id,
    ),
    1,
  )[0];
  moved.paired_resource_id = area.resource_id;
  nextTarget.items.push(moved);
  nextTarget.completed = false;
  if (!nextSource.items.length) nextSource.completed = false;
  return next;
}

/** A user-selected region determines the arrow's owner, never its drawn direction. */
export function addDirectionForRegion(
  document: AuthoringDraft,
  sceneId: string,
  regionKey: string,
  regionId: string,
  directionKey?: string,
) {
  const region = document.resources.find(
    (entry) => entry.key === regionKey && entry.resource_type === "region",
  );
  const scene = document.scene_profiles.find(
    (entry) => entry.scene_profile_id === sceneId,
  );
  const area = scene?.collections
    .find((entry) => entry.requirement_id === regionKey)
    ?.items.find((entry) => entry.resource_id === regionId);
  if (!region || !scene || !area) throw Error("请先选中一块已绘制的区域。");
  const points = area.geometry.points;
  if (
    !Array.isArray(points) ||
    points.length < 3 ||
    points.some(
      (point) =>
        !Array.isArray(point) ||
        point.length !== 2 ||
        point.some(
          (value) =>
            typeof value !== "number" ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > 1,
        ),
    )
  )
    throw Error("请先完成当前区域的绘制。");
  const groups = directionGroupsForRegion(document, regionKey);
  if (!directionKey && groups.length > 1)
    throw Error("这组区域有多组参考方向，请明确选择要编辑哪一组。");
  const selected = directionKey
    ? groups.find((entry) => entry.key === directionKey)
    : groups[0];
  if (directionKey && !selected)
    throw Error("所选方向组不对应当前区域组，请重新选择。");
  const next = structuredClone(document);
  let direction = next.resources.find((entry) => entry.key === selected?.key);
  if (!direction) {
    direction = {
      key: authoringKey("resource"),
      name: `${region.name}参考方向`,
      resource_type: "direction",
      semantic_role: "user_defined",
      media_types: [...region.media_types],
      minimum_items: 1,
      paired_region_key: regionKey,
    };
    next.resources.push(direction);
  }
  const nextScene = next.scene_profiles.find(
    (entry) => entry.scene_profile_id === sceneId,
  )!;
  let collection = nextScene.collections.find(
    (entry) => entry.requirement_id === direction.key,
  );
  if (!collection) {
    collection = { requirement_id: direction.key, completed: false, items: [] };
    nextScene.collections.push(collection);
  }
  const existing = collection.items.filter(
    (entry) => entry.paired_resource_id === regionId,
  );
  if (existing.length > 1)
    throw Error("当前区域已有多条配对方向，请先处理重复配对。");
  if (existing.length)
    return {
      document: next,
      resourceKey: direction.key,
      itemId: existing[0].resource_id,
      existing: true,
    };
  const itemId = authoringKey("direction");
  collection.items.push({
    resource_id: itemId,
    resource_type: "direction",
    display_name: `${area.display_name}参考方向`,
    semantic_role: direction.semantic_role,
    paired_resource_id: regionId,
    geometry: {
      coordinate_space: "normalized",
      points: [],
      source_width: area.geometry.source_width,
      source_height: area.geometry.source_height,
    },
  });
  collection.completed = false;
  return {
    document: next,
    resourceKey: direction.key,
    itemId,
    existing: false,
  };
}
