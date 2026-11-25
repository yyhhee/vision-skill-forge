import { useEffect, useId, useState } from "react";
import {
  CheckCircleIcon,
  ImageSquareIcon,
  MapPinIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import {
  authoringDependents,
  allAuthoringConditions,
  authoringKey,
  type AuthoringDraft,
  type SceneImageReference,
} from "../../data/authoringApi";
import { Button, Modal } from "../ui";
import { useSceneImage } from "../../hooks/useSceneImage";
import {
  addDirectionForRegion,
  directionGroupsForRegion,
  moveRegionToGroup,
  resourceRuleNames,
  useExistingDirection,
} from "../../data/authoringRegionGroups";
import "./authoring-scenes.css";
import "../../styles/authoring-scenes-workspace.css";

function geometryPoints(value: unknown): number[][] {
  return Array.isArray(value)
    ? value.filter(
        (p): p is number[] =>
          Array.isArray(p) &&
          p.length === 2 &&
          p.every(
            (v) =>
              typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1,
          ),
      )
    : [];
}

export function AuthoringScenes({
  document,
  edit,
  focus,
  onFocus,
  compact = false,
  selectedResource,
  onSelectResource,
  onMediaBusy,
  onMediaPending,
  onImageSelected,
  onBindCondition,
}: {
  document: AuthoringDraft;
  edit: (f: (d: AuthoringDraft) => void) => void;
  focus: string;
  onFocus: (key: string) => void;
  compact?: boolean;
  selectedResource?: string;
  onSelectResource?: (key: string) => void;
  onMediaBusy?: (busy: boolean) => void;
  onMediaPending?: (pending: boolean) => void;
  onImageSelected?: (source: SceneImageReference, sceneId: string) => void;
  onBindCondition?: (resourceKey: string) => void;
}) {
  const arrowId = useId();
  const [sceneId, setScene] = useState("");
  const [resourceId, setResource] = useState("");
  const [itemId, setItem] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isDrawing, setDrawing] = useState(false);
  const [fullDrawing, setFullDrawing] = useState(true);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState("");
  const [groupPicker, setGroupPicker] = useState(false);
  const [groupChoice, setGroupChoice] = useState("");
  const [directionPicker, setDirectionPicker] = useState(false);
  const [directionChoice, setDirectionChoice] = useState("");
  const [existingDirectionOpen, setExistingDirectionOpen] = useState(false);
  const [existingDirection, setExistingDirection] = useState("");
  const [removal, setRemoval] = useState<{
    sceneId: string;
    requirementId: string;
    itemId: string;
  } | null>(null);
  const selectedResourceId = document.resources.find(
    (r) => r.key === selectedResource,
  )?.key;
  const focusedResource = document.resources.find((r) => r.key === focus)?.key;
  const focusedScene = document.scene_profiles.find(
    (s) => s.scene_profile_id === focus,
  )?.scene_profile_id;
  useEffect(() => {
    if (focusedResource) setResource(focusedResource);
    if (focusedScene) setScene(focusedScene);
  }, [focusedResource, focusedScene]);
  useEffect(() => {
    if (selectedResourceId && selectedResourceId !== resourceId) {
      setResource(selectedResourceId);
      setDrawing(false);
    }
  }, [selectedResourceId]);
  const scene =
    document.scene_profiles.find((s) => s.scene_profile_id === sceneId) ??
    document.scene_profiles.find(
      (s) => s.scene_profile_id === document.active_scene_profile_id,
    ) ??
    document.scene_profiles[0];
  const imageSource = useSceneImage({
    scene,
    onBusy: onMediaBusy,
    onPending: onMediaPending,
    attach: (reference, targetId) => {
      const target = document.scene_profiles.find(
        (entry) => entry.scene_profile_id === targetId,
      );
      if (
        target &&
        ((target.source_video &&
          (!target.source_image ||
            target.source_image.sha256 !== reference.sha256 ||
            target.source_image.pixel_image_sha256 !==
              reference.pixel_image_sha256 ||
            target.source_image.width !== reference.width ||
            target.source_image.height !== reference.height)) ||
          (target.media_fingerprint &&
            target.media_fingerprint !== reference.sha256) ||
          (!target.media_fingerprint &&
            target.collections.some((c) =>
              c.items.some((i) => geometryPoints(i.geometry.points).length),
            )) ||
          target.collections.some((c) =>
            c.items.some(
              (i) =>
                (typeof i.geometry.source_width === "number" &&
                  i.geometry.source_width !== reference.width) ||
                (typeof i.geometry.source_height === "number" &&
                  i.geometry.source_height !== reference.height),
            ),
          ))
      )
        return false;
      const key = target?.scene_profile_id ?? authoringKey("scene");
      edit((d) => {
        let destination = d.scene_profiles.find(
          (entry) => entry.scene_profile_id === key,
        );
        if (!destination) {
          destination = {
            scene_profile_id: key,
            display_name: reference.name,
            collections: [],
          };
          d.scene_profiles.push(destination);
        }
        destination.media_fingerprint = reference.sha256;
        destination.source_image = reference;
        d.active_scene_profile_id = key;
      });
      if (!target) {
        setScene(key);
        setItem("");
        onFocus(key);
      }
      setDrawing(false);
      onImageSelected?.(reference, key);
      return true;
    },
  });
  const preview = imageSource.preview;
  const simpleEmpty =
    compact &&
    !preview &&
    !scene?.source_image &&
    !scene?.media_fingerprint &&
    document.resources.length === 0;
  const load = imageSource.load;
  const resource =
    document.resources.find((r) => r.key === resourceId) ??
    document.resources[0];
  const collection = scene?.collections.find(
    (c) => c.requirement_id === resource?.key,
  );
  const sceneResources = document.resources.filter(
    (entry) =>
      entry.key === resource?.key ||
      resourceRuleNames(document, entry.key).length > 0 ||
      scene?.collections.some(
        (current) =>
          current.requirement_id === entry.key && current.items.length > 0,
      ),
  );
  useEffect(() => {
    // Re-entering a saved scene starts in selection mode; incomplete resources
    // are ready to draw. Finishing changes mode explicitly without re-opening it.
    if (!compact) setFullDrawing(!collection?.completed);
  }, [compact, scene?.scene_profile_id, resource?.key]);
  const item =
    collection?.items.find((i) => i.resource_id === itemId) ??
    collection?.items[0];
  const itemPosition = item
    ? (collection?.items.findIndex(
        (entry) => entry.resource_id === item.resource_id,
      ) ?? -1) + 1
    : 1;
  const itemUnit =
    resource?.resource_type === "direction" ? "条方向" : "块区域";
  const itemName = `${resource?.name ?? ""} · 第${itemPosition}${itemUnit}`;
  const rawPoints = item?.geometry.points;
  const points = geometryPoints(rawPoints);
  const pairableResources = document.resources.filter(
    (entry) =>
      entry.resource_type === "region" &&
      entry.media_types.some((media) => resource?.media_types.includes(media)),
  );
  const pairedRegion = pairableResources.find(
    (entry) => entry.key === resource?.paired_region_key,
  );
  const pairableItems =
    scene?.collections.find(
      (entry) => entry.requirement_id === pairedRegion?.key,
    )?.items ?? [];
  const pairingComplete =
    resource?.resource_type !== "direction" ||
    !resource.paired_region_key ||
    (!!pairedRegion &&
      !!collection &&
      collection.items.length === pairableItems.length &&
      collection.items.every(
        (entry) =>
          !!entry.paired_resource_id &&
          pairableItems.some(
            (candidate) => candidate.resource_id === entry.paired_resource_id,
          ),
      ) &&
      new Set(collection.items.map((entry) => entry.paired_resource_id))
        .size === collection.items.length);
  const malformedPoints =
    rawPoints !== undefined &&
    (!Array.isArray(rawPoints) || points.length !== rawPoints.length);
  const mismatch =
    !!preview &&
    !!scene?.media_fingerprint &&
    scene.media_fingerprint !== preview.hash;
  const unboundGeometry =
    !scene?.media_fingerprint &&
    !!scene?.collections.some((c) =>
      c.items.some((i) => geometryPoints(i.geometry.points).length > 0),
    );
  const dimensionMismatch =
    !!preview &&
    !!scene?.collections.some((c) =>
      c.items.some(
        (i) =>
          (typeof i.geometry.source_width === "number" &&
            i.geometry.source_width !== preview.width) ||
          (typeof i.geometry.source_height === "number" &&
            i.geometry.source_height !== preview.height),
      ),
    );
  const videoImageMismatch =
    !!scene?.source_video &&
    !!preview &&
    (!scene.source_image ||
      scene.source_image.sha256 !== preview.hash ||
      scene.source_image.width !== preview.width ||
      scene.source_image.height !== preview.height);
  const imageBlocked =
    mismatch || unboundGeometry || dimensionMismatch || videoImageMismatch;
  const canDraw =
    !!preview &&
    !!scene &&
    !!resource &&
    !imageBlocked &&
    !malformedPoints &&
    !imageSource.uploading &&
    !imageSource.failedFile;
  const drawing = compact ? isDrawing : fullDrawing;
  const selectResource = (key: string, instance = "") => {
    setError("");
    setNotice("");
    setResource(key);
    setItem(instance);
    setDrawing(false);
    if (!compact)
      setFullDrawing(
        !scene?.collections.find((entry) => entry.requirement_id === key)
          ?.completed,
      );
    onFocus(key);
    onSelectResource?.(key);
  };
  const width = preview?.width ?? 1000,
    height = preview?.height ?? 700;
  const updatePoints = (next: number[][]) =>
    edit((d) => {
      const s = d.scene_profiles.find(
        (s) => s.scene_profile_id === scene?.scene_profile_id,
      );
      if (!s || !resource || !preview || imageBlocked) return;
      let c = s.collections.find((c) => c.requirement_id === resource.key);
      if (!c) {
        c = { requirement_id: resource.key, completed: false, items: [] };
        s.collections.push(c);
      }
      let target = c.items.find((i) => i.resource_id === item?.resource_id);
      if (!target) {
        target = {
          resource_id: authoringKey("region"),
          resource_type: resource.resource_type,
          display_name: resource.name,
          semantic_role: resource.semantic_role,
          geometry: {},
        };
        c.items.push(target);
        setItem(target.resource_id);
      }
      target.geometry = {
        ...target.geometry,
        coordinate_space: "normalized",
        points: next,
        source_width: width,
        source_height: height,
      };
      s.media_fingerprint = preview.hash;
      c.completed = false;
    });
  const canFinish =
    canDraw &&
    pairingComplete &&
    !!collection &&
    collection.items.length >= (resource?.minimum_items ?? 1) &&
    collection.items.every((entry) => {
      const valid = geometryPoints(entry.geometry.points);
      return (
        Array.isArray(entry.geometry.points) &&
        valid.length === entry.geometry.points.length &&
        (resource?.resource_type === "direction"
          ? valid.length === 2
          : valid.length >= 3)
      );
    });
  const finish = () => {
    if (!canFinish || !scene || !resource) return;
    edit((d) => {
      const current = d.scene_profiles
        .find((s) => s.scene_profile_id === scene.scene_profile_id)
        ?.collections.find((c) => c.requirement_id === resource.key);
      if (current) current.completed = true;
    });
    setDrawing(false);
    setFullDrawing(false);
  };
  const newScene = () =>
    edit((d) => {
      const key = authoringKey("scene");
      d.scene_profiles.push({
        scene_profile_id: key,
        display_name:
          preview?.name ?? `标注场景 ${d.scene_profiles.length + 1}`,
        media_fingerprint: preview?.source ? preview.hash : null,
        source_image: preview?.source ?? null,
        collections: [],
      });
      if (preview?.source) {
        d.active_scene_profile_id = key;
        onImageSelected?.(preview.source, key);
      }
      setScene(key);
      setItem("");
      setDrawing(!!resource && !!preview?.source);
      setFullDrawing(true);
      onFocus(key);
    });
  const newResource = (type: "region" | "direction") =>
    edit((d) => {
      const key = authoringKey("resource");
      d.resources.push({
        key,
        name: `${type === "region" ? "区域" : "方向"} ${d.resources.length + 1}`,
        resource_type: type,
        semantic_role: "user_defined",
        media_types:
          d.media_requirement === "both"
            ? ["image", "video"]
            : [d.media_requirement],
        minimum_items: 1,
      });
      selectResource(key);
      setDrawing(true);
      setFullDrawing(true);
    });
  const newInstance = (target = resource) => {
    if (!preview || !scene || !target || imageBlocked) return;
    edit((d) => {
      const current = d.scene_profiles.find(
        (s) => s.scene_profile_id === scene.scene_profile_id,
      )!;
      let c = current.collections.find((c) => c.requirement_id === target.key);
      if (!c) {
        c = { requirement_id: target.key, completed: false, items: [] };
        current.collections.push(c);
      }
      const key = authoringKey(target.resource_type);
      c.items.push({
        resource_id: key,
        resource_type: target.resource_type,
        display_name: `${target.name} ${c.items.length + 1}`,
        semantic_role: target.semantic_role,
        geometry: {
          coordinate_space: "normalized",
          points: [],
          source_width: width,
          source_height: height,
        },
      });
      current.media_fingerprint = preview.hash;
      c.completed = false;
      setResource(target.key);
      onSelectResource?.(target.key);
      onFocus(target.key);
      setItem(key);
      setDrawing(true);
      setFullDrawing(true);
    });
  };
  const regionResources = document.resources.filter(
    (entry) => entry.resource_type === "region",
  );
  const addRegionTarget =
    resource?.resource_type === "region"
      ? resource
      : (regionResources.find(
          (entry) => entry.key === resource?.paired_region_key,
        ) ?? (regionResources.length === 1 ? regionResources[0] : undefined));
  const addRegion = () => {
    if (addRegionTarget) newInstance(addRegionTarget);
    else if (!regionResources.length) newResource("region");
    else {
      setGroupChoice("");
      setGroupPicker(true);
    }
  };
  const matchingDirectionGroups =
    resource?.resource_type === "region"
      ? directionGroupsForRegion(document, resource.key)
      : [];
  const drawRegionDirection = (directionKey?: string) => {
    if (!scene || !resource || !item || !canDraw) return;
    if (!directionKey && matchingDirectionGroups.length > 1) {
      setDirectionChoice("");
      setDirectionPicker(true);
      return;
    }
    try {
      const result = addDirectionForRegion(
        document,
        scene.scene_profile_id,
        resource.key,
        item.resource_id,
        directionKey,
      );
      if (!result.existing)
        edit((draft) => Object.assign(draft, result.document));
      selectResource(result.resourceKey, result.itemId);
      setDrawing(!result.existing);
      setFullDrawing(!result.existing);
      setDirectionPicker(false);
      setNotice(
        result.existing
          ? "当前区域已有对应方向，已定位；需要修改时可清空当前方向重画。"
          : "已关联当前区域。请在画面上点击箭头起点、终点，表示正常通行方向。",
      );
    } catch (issue) {
      setError(
        issue instanceof Error
          ? issue.message
          : "无法添加对应方向，请重新选择区域。",
      );
    }
  };
  const removalScene = document.scene_profiles.find(
    (entry) => entry.scene_profile_id === removal?.sceneId,
  );
  const removalResource = document.resources.find(
    (entry) => entry.key === removal?.requirementId,
  );
  const removalCollection = removalScene?.collections.find(
    (entry) => entry.requirement_id === removal?.requirementId,
  );
  const removalPosition =
    removalCollection?.items.findIndex(
      (entry) => entry.resource_id === removal?.itemId,
    ) ?? -1;
  const removalItem = removalCollection?.items[removalPosition];
  const removalDirections =
    removalItem?.resource_type === "region"
      ? (removalScene?.collections.flatMap((current) =>
          current.items.flatMap((candidate, index) =>
            candidate.resource_type === "direction" &&
            candidate.paired_resource_id === removalItem.resource_id
              ? [
                  `${removalScene.display_name} / ${document.resources.find((r) => r.key === current.requirement_id)?.name ?? candidate.display_name} · 第${index + 1}条方向`,
                ]
              : [],
          ),
        ) ?? [])
      : [];
  const removeInstance = () => {
    if (!removal || !removalItem || !removalCollection) {
      setRemoval(null);
      setError("这处标注已不存在，请重新选择。");
      return;
    }
    const remaining = removalCollection.items.filter(
      (_, index) => index !== removalPosition,
    );
    edit((draft) => {
      const current = draft.scene_profiles
        .find((entry) => entry.scene_profile_id === removal.sceneId)
        ?.collections.find(
          (entry) => entry.requirement_id === removal.requirementId,
        );
      const position =
        current?.items.findIndex(
          (entry) => entry.resource_id === removal.itemId,
        ) ?? -1;
      if (!current || position < 0) return;
      current.items.splice(position, 1);
      current.completed = false;
    });
    if (
      scene?.scene_profile_id === removal.sceneId &&
      resource?.key === removal.requirementId
    ) {
      setItem(
        remaining[Math.min(removalPosition, remaining.length - 1)]
          ?.resource_id ?? "",
      );
      setDrawing(canDraw && remaining.length === 0);
      setFullDrawing(canDraw && remaining.length === 0);
    }
    setRemoval(null);
    setError("");
  };
  const removalDialog = removal && (
    <Modal
      title="删除当前标注"
      onClose={() => setRemoval(null)}
      footer={
        <>
          <Button onClick={() => setRemoval(null)}>取消</Button>
          <Button
            variant="danger"
            disabled={!removalItem}
            onClick={removeInstance}
          >
            仅删除这处标注
          </Button>
        </>
      }
    >
      <div className="authoring-scene-removal">
        <p>
          将删除：
          <strong>
            {removalScene?.display_name} / {removalResource?.name} · 第
            {removalPosition + 1}
            {removalItem?.resource_type === "direction" ? "条方向" : "块区域"}
          </strong>
          。
        </p>
        <p>
          只删除这一处图形；同名资源、其他标注、其他场景和检测条件均保留。删除后可用工作台“撤销”恢复。
        </p>
        {removalCollection?.items.length === 1 && (
          <p>
            这是该资源在当前场景的最后一处标注。删除后将回到待标注状态，需要时可在图片上重新绘制。
          </p>
        )}
        {removalDirections.length > 0 && (
          <div role="alert">
            <p>
              以下方向仍与这块区域配对。它们会保留，删除后需重新配对，检查时将提示缺少区域：
            </p>
            <ul>
              {removalDirections.map((name, index) => (
                <li key={index}>{name}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
  const instanceControls = resource && (
    <div className="authoring-scene-instances" aria-label="当前标注编辑">
      {item && (
        <label>
          当前标注名称
          <input
            aria-label="当前标注名称"
            value={item.display_name}
            onChange={(event) =>
              edit((draft) => {
                const current = draft.scene_profiles
                  .find(
                    (entry) =>
                      entry.scene_profile_id === scene?.scene_profile_id,
                  )
                  ?.collections.find(
                    (entry) => entry.requirement_id === resource.key,
                  )
                  ?.items.find(
                    (entry) => entry.resource_id === item.resource_id,
                  );
                if (current) current.display_name = event.target.value;
              })
            }
          />
        </label>
      )}
      {collection && collection.items.length > 1 && (
        <label>
          正在编辑哪一处
          <select
            aria-label="正在编辑哪一处"
            value={item?.resource_id ?? ""}
            onChange={(event) => {
              setItem(event.target.value);
              setDrawing(false);
              setFullDrawing(false);
              setError("");
            }}
          >
            {collection.items.map((entry, index) => {
              const count = geometryPoints(entry.geometry.points).length;
              const ready =
                Array.isArray(entry.geometry.points) &&
                count === entry.geometry.points.length &&
                (resource.resource_type === "direction"
                  ? count === 2
                  : count >= 3);
              return (
                <option key={entry.resource_id} value={entry.resource_id}>
                  {resource.name} · 第{index + 1}
                  {itemUnit}（
                  {ready
                    ? "已绘制"
                    : count
                      ? `${count}个点，未完成`
                      : "尚未绘制"}
                  ）
                </option>
              );
            })}
          </select>
        </label>
      )}
      {resource.resource_type === "direction" && (
        <div className="authoring-scene-direction-pairing">
          <small>
            这是手动画出的参考箭头，不是系统自动估计的目标运动方向。
          </small>
          <label>
            这些方向分别用于哪个区域组
            <select
              aria-label="方向对应的区域组"
              value={resource.paired_region_key ?? ""}
              onChange={(event) =>
                edit((draft) => {
                  draft.resources.find(
                    (entry) => entry.key === resource.key,
                  )!.paired_region_key = event.target.value || null;
                  for (const savedScene of draft.scene_profiles) {
                    const directions = savedScene.collections.find(
                      (entry) => entry.requirement_id === resource.key,
                    );
                    if (directions) directions.completed = false;
                  }
                })
              }
            >
              <option value="">不按区域配对</option>
              {resource.paired_region_key && !pairedRegion && (
                <option value={resource.paired_region_key}>
                  原区域组不可用（保留待修改）
                </option>
              )}
              {pairableResources.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          {(resource.paired_region_key || item?.paired_resource_id) && (
            <label>
              当前这条方向对应哪块区域
              <select
                aria-label="当前方向对应的区域"
                disabled={!item}
                value={item?.paired_resource_id ?? ""}
                onChange={(event) =>
                  edit((draft) => {
                    const directions = draft.scene_profiles
                      .find(
                        (entry) =>
                          entry.scene_profile_id === scene?.scene_profile_id,
                      )
                      ?.collections.find(
                        (entry) => entry.requirement_id === resource.key,
                      );
                    const direction = directions?.items.find(
                      (entry) => entry.resource_id === item?.resource_id,
                    );
                    if (direction && directions) {
                      direction.paired_resource_id = event.target.value || null;
                      directions.completed = false;
                    }
                  })
                }
              >
                <option value="">请选择一块区域</option>
                {item?.paired_resource_id &&
                  !pairableItems.some(
                    (entry) => entry.resource_id === item.paired_resource_id,
                  ) && (
                    <option value={item.paired_resource_id}>
                      原配对区域不可用（保留待修改）
                    </option>
                  )}
                {pairableItems.map((entry, index) => {
                  const usedElsewhere = collection?.items.some(
                    (direction) =>
                      direction.resource_id !== item?.resource_id &&
                      direction.paired_resource_id === entry.resource_id,
                  );
                  return (
                    <option
                      key={entry.resource_id}
                      value={entry.resource_id}
                      disabled={usedElsewhere}
                    >
                      {pairedRegion?.name} · 第{index + 1}块区域
                      {usedElsewhere ? "（已有对应方向）" : ""}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          {resource.paired_region_key && (
            <small role={pairingComplete ? undefined : "status"}>
              每块区域需要一条对应方向，请逐条明确选择。
              {!pairingComplete &&
                "当前仍有缺失、失效或重复配对；补齐后再点标注完成。"}
            </small>
          )}
        </div>
      )}
      <div className="authoring-scene-instance-actions">
        <Button
          disabled={
            !preview ||
            !scene ||
            imageBlocked ||
            imageSource.uploading ||
            !!imageSource.failedFile
          }
          onClick={() => newInstance()}
        >
          {resource.resource_type === "direction"
            ? "再画一条方向"
            : "再画一块区域"}
        </Button>
        <Button
          variant="danger"
          disabled={!scene || !item}
          onClick={() =>
            scene &&
            item &&
            setRemoval({
              sceneId: scene.scene_profile_id,
              requirementId: resource.key,
              itemId: item.resource_id,
            })
          }
        >
          {resource.resource_type === "direction"
            ? "删除当前这条方向"
            : "删除当前这块区域"}
        </Button>
      </div>
      <small>
        继续为“{resource.name}”增加一处标注，共用它已关联的条件。
        {resource.resource_type === "direction"
          ? "需要单独命名或单独判断时，请点上方“添加方向”。"
          : "需要另一套判断规则时，请点上方“新建独立区域”。"}
      </small>
    </div>
  );
  const removeResource = () => {
    if (!resource) return;
    edit((d) => {
      if (authoringDependents(d, `resource:${resource.key}`).length)
        throw Error("该资源仍被条件引用，请先修改来源。");
      d.resources = d.resources.filter((r) => r.key !== resource.key);
      for (const s of d.scene_profiles)
        s.collections = s.collections.filter(
          (c) => c.requirement_id !== resource.key,
        );
      setResource("");
      setItem("");
      setDrawing(false);
      onSelectResource?.("");
    });
  };
  const useForValidation = () => {
    if (!scene) return;
    edit((d) => {
      d.active_scene_profile_id = scene.scene_profile_id;
    });
    if (scene.source_image)
      onImageSelected?.(scene.source_image, scene.scene_profile_id);
  };
  const linkedConditions = resource
    ? allAuthoringConditions(document.branches ?? []).filter((condition) => {
        const contains = (value: unknown): boolean =>
          value === `resource:${resource.key}` ||
          (Array.isArray(value)
            ? value.some(contains)
            : value !== null && typeof value === "object"
              ? Object.values(value).some(contains)
              : false);
        return contains(condition.parameters);
      })
    : [];
  const linkedRuleNames = resource
    ? resourceRuleNames(document, resource.key)
    : [];
  const moveTargets =
    resource?.resource_type === "region"
      ? regionResources.filter(
          (entry) =>
            entry.key !== resource.key &&
            resourceRuleNames(document, entry.key).length > 0 &&
            entry.media_types.some((media) =>
              resource.media_types.includes(media),
            ),
        )
      : [];
  const unusedArrows =
    scene?.collections.flatMap((current) => {
      const entry = document.resources.find(
        (candidate) => candidate.key === current.requirement_id,
      );
      if (
        !entry ||
        entry.resource_type !== "direction" ||
        resourceRuleNames(document, entry.key).length ||
        matchingDirectionGroups.some((candidate) => candidate.key === entry.key)
      )
        return [];
      return current.items
        .filter(
          (arrow) =>
            !arrow.paired_resource_id &&
            geometryPoints(arrow.geometry.points).length === 2,
        )
        .map((arrow, index) => ({
          key: arrow.resource_id,
          sourceKey: entry.key,
          label: `${entry.name} · 第${index + 1}条方向`,
        }));
    }) ?? [];
  const regionDialogs = (
    <>
      {existingDirectionOpen && resource && item && scene && (
        <Modal
          title="使用已画方向"
          onClose={() => setExistingDirectionOpen(false)}
          footer={
            <>
              <Button onClick={() => setExistingDirectionOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={!existingDirection || !directionChoice}
                onClick={() => {
                  const arrow = unusedArrows.find(
                    (entry) => entry.key === existingDirection,
                  );
                  if (!arrow) return;
                  try {
                    edit((draft) =>
                      Object.assign(
                        draft,
                        useExistingDirection(draft, {
                          sceneId: scene.scene_profile_id,
                          sourceKey: arrow.sourceKey,
                          itemId: arrow.key,
                          targetKey: directionChoice,
                          regionId: item.resource_id,
                        }),
                      ),
                    );
                    selectResource(directionChoice, arrow.key);
                    setExistingDirectionOpen(false);
                    setError("");
                  } catch (issue) {
                    setError(
                      issue instanceof Error
                        ? issue.message
                        : "方向未关联，请检查原配对。",
                    );
                  }
                }}
              >
                用于当前区域的方向判断
              </Button>
            </>
          }
        >
          <p>
            为“{item.display_name}
            ”选择已画好的正常通行方向，并加入它实际使用的方向规则。箭头位置不变，不会覆盖已有配对。
          </p>
          <label>
            选择已画方向
            <select
              aria-label="选择已画方向"
              value={existingDirection}
              onChange={(event) => setExistingDirection(event.target.value)}
            >
              <option value="">请选择尚未使用的方向</option>
              {unusedArrows.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            当前区域的方向规则
            <select
              aria-label="当前区域的方向规则"
              value={directionChoice}
              onChange={(event) => setDirectionChoice(event.target.value)}
            >
              <option value="">请选择方向规则</option>
              {matchingDirectionGroups.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <p>加入后点击“标注完成”，保存检查后重新运行。</p>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {groupPicker && (
        <Modal
          title="新增区域使用哪套规则"
          onClose={() => setGroupPicker(false)}
          footer={
            <>
              <Button onClick={() => setGroupPicker(false)}>取消</Button>
              <Button
                variant="primary"
                disabled={!groupChoice}
                onClick={() => {
                  const target = regionResources.find(
                    (entry) => entry.key === groupChoice,
                  );
                  if (target) {
                    newInstance(target);
                    setGroupPicker(false);
                  }
                }}
              >
                开始绘制区域
              </Button>
            </>
          }
        >
          <label>
            复用已有区域的规则
            <select
              aria-label="新增区域复用哪套规则"
              value={groupChoice}
              onChange={(event) => setGroupChoice(event.target.value)}
            >
              <option value="">请选择已有区域</option>
              {regionResources.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}（
                  {resourceRuleNames(document, entry.key).join("、") ||
                    "尚未关联判断规则"}
                  ）
                </option>
              ))}
            </select>
          </label>
          <p>新区域使用相同条件和阈值；保存检查后生效。</p>
        </Modal>
      )}
      {moveOpen && resource && item && scene && (
        <Modal
          title="将当前区域用于已有规则"
          onClose={() => setMoveOpen(false)}
          footer={
            <>
              <Button onClick={() => setMoveOpen(false)}>取消</Button>
              <Button
                variant="primary"
                disabled={!moveTarget}
                onClick={() => {
                  try {
                    edit((draft) =>
                      Object.assign(
                        draft,
                        moveRegionToGroup(draft, {
                          sceneId: scene.scene_profile_id,
                          sourceKey: resource.key,
                          targetKey: moveTarget,
                          itemId: item.resource_id,
                        }),
                      ),
                    );
                    selectResource(moveTarget, item.resource_id);
                    setMoveOpen(false);
                    setError("");
                  } catch (issue) {
                    setError(
                      issue instanceof Error
                        ? issue.message
                        : "区域未加入，请检查关联关系。",
                    );
                  }
                }}
              >
                确认加入
              </Button>
            </>
          }
        >
          <p>
            把“{item.display_name}
            ”加入已有区域，复用同一套判断规则。位置、名称和标注身份保持不变；其它区域不移动。
          </p>
          <label>
            复用哪套规则
            <select
              aria-label="当前区域复用哪套规则"
              value={moveTarget}
              onChange={(event) => setMoveTarget(event.target.value)}
            >
              <option value="">请选择已有区域</option>
              {moveTargets.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          {moveTarget && (
            <p>
              将用于：{resourceRuleNames(document, moveTarget).join("、")}
              。条件、阈值及业务输出不变。
            </p>
          )}
          <p>修改进入草稿，可撤销；仍需保存检查后再运行。</p>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {directionPicker && (
        <Modal
          title="选择当前区域的参考方向"
          onClose={() => setDirectionPicker(false)}
          footer={
            <>
              <Button onClick={() => setDirectionPicker(false)}>取消</Button>
              <Button
                variant="primary"
                disabled={!directionChoice}
                onClick={() => drawRegionDirection(directionChoice)}
              >
                画当前区域的方向
              </Button>
            </>
          }
        >
          <p>这套规则有多组参考方向，请明确选择。</p>
          <label>
            参考方向
            <select
              aria-label="当前区域使用哪组参考方向"
              value={directionChoice}
              onChange={(event) => setDirectionChoice(event.target.value)}
            >
              <option value="">请选择参考方向</option>
              {matchingDirectionGroups.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
        </Modal>
      )}
    </>
  );
  const resourceLinks = resource && (
    <div className="authoring-scene-condition-links">
      <strong>{linkedRuleNames.length ? "已用于判断" : "未用于判断"}</strong>
      {linkedConditions.length ? (
        linkedConditions.map((condition) => (
          <div key={condition.key}>
            <Button onClick={() => onFocus(condition.key)}>
              编辑条件：{condition.name}
            </Button>
            {condition.capability_id === "measure.count" && (
              <small>
                {condition.parameters.group_by === "region"
                  ? "每块区域分别统计、分别比较数量阈值；重叠目标可计入每个命中的区域。"
                  : condition.parameters.group_by === "total"
                    ? "在所有区域的并集内合计，重叠处的同一目标只计一次。"
                    : condition.parameters.group_by === "category"
                      ? "在所有区域的并集内按类别分别统计。"
                      : "统计分组未显式配置，请在条件中确认。"}
              </small>
            )}
          </div>
        ))
      ) : (
        <p>
          这个{resource.resource_type === "direction" ? "方向" : "区域"}
          还没有用于判断。
        </p>
      )}
      {!linkedConditions.length && linkedRuleNames.length > 0 && (
        <p>{linkedRuleNames.join("、")}</p>
      )}
      {resource.resource_type === "region" &&
        linkedRuleNames.length === 0 &&
        moveTargets.length > 0 && (
          <Button
            disabled={!item || points.length < 3 || imageBlocked}
            onClick={() => {
              setMoveTarget("");
              setError("");
              setMoveOpen(true);
            }}
          >
            复用已有区域规则
          </Button>
        )}
      {resource.resource_type === "region" && (
        <>
          {matchingDirectionGroups.length > 0 && (
            <small>
              {matchingDirectionGroups
                .map((entry) => {
                  const arrows =
                    scene?.collections.find(
                      (current) => current.requirement_id === entry.key,
                    )?.items ?? [];
                  const missing =
                    collection?.items.filter(
                      (area) =>
                        !arrows.some(
                          (arrow) =>
                            arrow.paired_resource_id === area.resource_id &&
                            geometryPoints(arrow.geometry.points).length === 2,
                        ),
                    ).length ?? 0;
                  return `${entry.name}：${missing ? `还有${missing}块区域缺少方向` : "每块区域均有对应方向"}`;
                })
                .join("；")}
            </small>
          )}
          <Button
            disabled={!item || points.length < 3 || !canDraw}
            onClick={() => drawRegionDirection()}
          >
            为当前区域画方向
          </Button>
          {matchingDirectionGroups.length > 0 && unusedArrows.length > 0 && (
            <Button
              disabled={!item || points.length < 3 || !canDraw}
              onClick={() => {
                setExistingDirection("");
                setDirectionChoice(
                  matchingDirectionGroups.length === 1
                    ? matchingDirectionGroups[0].key
                    : "",
                );
                setError("");
                setExistingDirectionOpen(true);
              }}
            >
              使用已画方向
            </Button>
          )}
          <small>
            选中区域后绘制，箭头会明确对应这块区域。仅在需要方向判断时使用；不会自动新增逆行规则。
          </small>
        </>
      )}
      {onBindCondition && (
        <Button onClick={() => onBindCondition(resource.key)}>
          {linkedConditions.length ? "关联其它条件" : "用于检测条件"}
        </Button>
      )}
    </div>
  );
  const addTools = (
    <div className="authoring-scene-add-tools" aria-label="在图片上绘制">
      <Button
        disabled={
          !preview ||
          !scene ||
          imageBlocked ||
          imageSource.uploading ||
          !!imageSource.failedFile
        }
        onClick={addRegion}
      >
        添加区域
      </Button>
      {regionResources.length > 0 && (
        <Button disabled={!canDraw} onClick={() => newResource("region")}>
          新建独立区域
        </Button>
      )}
      <Button
        disabled={
          !preview ||
          !scene ||
          imageBlocked ||
          imageSource.uploading ||
          !!imageSource.failedFile
        }
        onClick={() => newResource("direction")}
      >
        添加方向
      </Button>
      {onImageSelected && (
        <Button
          disabled={
            !scene?.source_image ||
            imageBlocked ||
            imageSource.uploading ||
            !!imageSource.failedFile
          }
          onClick={useForValidation}
        >
          用于本次验证
        </Button>
      )}
      <span>
        {!preview
          ? "先选择图片，再画区域或方向。"
          : drawing && canDraw
            ? resource?.resource_type === "direction"
              ? "在图片上点两个端点。"
              : "沿区域边缘点击，至少三个点。"
            : "选择工具后，直接在图片上点击绘制。"}
      </span>
      <small>
        {addRegionTarget
          ? `添加区域将复用“${addRegionTarget.name}”的同一套判断规则。另需不同规则时，再新建独立区域。`
          : "添加区域时选择要复用的规则；第一块区域可先绘制，再关联判断条件。"}
      </small>
    </div>
  );
  const sourceStatus = (
    <div className="authoring-scene-source-status">
      {notice && <p role="status">{notice}</p>}
      {imageSource.uploading && (
        <p aria-live="polite">正在上传原图到本机服务；没有调用模型。</p>
      )}
      {imageSource.restoring && <p aria-live="polite">正在读取已保存原图…</p>}
      {imageSource.notice && <p>{imageSource.notice}</p>}
      {imageSource.error && <p role="alert">{imageSource.error}</p>}
      {imageSource.failedFile ? (
        <div className="authoring-actions">
          <Button
            disabled={imageSource.uploading}
            onClick={() => {
              void imageSource.retry();
            }}
          >
            重新上传原图
          </Button>
          <Button disabled={imageSource.uploading} onClick={imageSource.reload}>
            放弃本次图片选择
          </Button>
        </div>
      ) : imageSource.unassigned ? (
        <div className="authoring-scene-replacement-actions">
          <Button
            variant="primary"
            disabled={!preview?.source}
            onClick={newScene}
          >
            在新图片上重新标注
          </Button>
          <Button onClick={imageSource.reload}>放弃本次图片选择</Button>
          <small>原图片和旧标注保留；新图需要重新绘制。</small>
        </div>
      ) : imageSource.error && scene?.source_image ? (
        <Button onClick={imageSource.reload}>重新读取已保存原图</Button>
      ) : null}
    </div>
  );
  const canvas = (
    <svg
      role="img"
      aria-label="原图归一化标注画布"
      viewBox={`0 0 ${width} ${height}`}
      className="authoring-scene-svg"
      data-drawing={drawing && canDraw}
      style={{
        maxWidth: ((compact ? 480 : 620) * width) / height,
        height: "auto",
      }}
      onClick={(e) => {
        if (!canDraw || !drawing || !resource) return;
        const matrix = e.currentTarget.getScreenCTM();
        if (!matrix) return;
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(
          matrix.inverse(),
        );
        const next = [p.x / width, p.y / height];
        if (next.some((v) => v < 0 || v > 1)) return;
        if (resource.resource_type === "direction" && points.length >= 2) {
          setError(
            "这条方向已有两个端点；请清空后重画，或点击“再画一条方向”。",
          );
          return;
        }
        updatePoints([...points, next]);
      }}
    >
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
        </marker>
      </defs>
      {preview && (
        <image href={preview.url} x="0" y="0" width={width} height={height} />
      )}
      {(!preview || !imageBlocked) &&
        document.resources.flatMap((r, index) => {
          const entries =
            scene?.collections.find((c) => c.requirement_id === r.key)?.items ??
            [];
          const color = ["#3d65e8", "#0d947c", "#a86ce0", "#db8e1b"][index % 4];
          return entries.map((entry, position) => {
            const coords = geometryPoints(entry.geometry.points);
            if (!coords.length) return null;
            const selected =
              r.key === resource?.key &&
              entry.resource_id === item?.resource_id;
            const geometry = coords
              .map((p) => `${p[0] * width},${p[1] * height}`)
              .join(" ");
            const choose = () => selectResource(r.key, entry.resource_id);
            return (
              <g
                key={entry.resource_id}
                role={!drawing ? "button" : undefined}
                tabIndex={!drawing ? 0 : undefined}
                aria-label={`选择${r.name}${entries.length > 1 ? ` 第${position + 1}${r.resource_type === "direction" ? "条方向" : "块区域"}` : ""}`}
                className="authoring-scene-shape"
                data-selected={selected}
                pointerEvents={drawing ? "none" : undefined}
                onClick={
                  !drawing
                    ? (e) => {
                        e.stopPropagation();
                        choose();
                      }
                    : undefined
                }
                onKeyDown={
                  !drawing
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          choose();
                        }
                      }
                    : undefined
                }
              >
                {r.resource_type === "direction" ? (
                  <polyline
                    points={geometry}
                    fill="none"
                    stroke={color}
                    strokeWidth={Math.max(width / (selected ? 180 : 260), 2)}
                    markerEnd={`url(#${arrowId})`}
                  />
                ) : (
                  <polygon
                    points={geometry}
                    fill={`${color}${selected ? "28" : "14"}`}
                    stroke={color}
                    strokeWidth={Math.max(width / (selected ? 180 : 260), 2)}
                  />
                )}
                <text
                  x={coords[0][0] * width + width / 150}
                  y={Math.max(coords[0][1] * height - width / 100, width / 35)}
                  fill={color}
                  fontSize={width / 42}
                  fontWeight="600"
                  paintOrder="stroke"
                  stroke="#fff"
                  strokeWidth={width / 400}
                >
                  {r.name}
                  {entries.length > 1 ? ` ${position + 1}` : ""}
                </text>
                {selected &&
                  coords.map((p, point) => (
                    <circle
                      key={point}
                      cx={p[0] * width}
                      cy={p[1] * height}
                      r={width / 160}
                      fill={color}
                      stroke="#fff"
                      strokeWidth={width / 600}
                    />
                  ))}
              </g>
            );
          });
        })}
    </svg>
  );
  if (compact)
    return (
      <section
        className={`authoring-scenes authoring-scenes--compact${simpleEmpty ? " authoring-scenes--empty" : ""}`}
        aria-label="场景预览与标注"
      >
        {removalDialog}
        {regionDialogs}
        <div className="authoring-scene-toolbar">
          <h2>场景预览</h2>
          <label className="authoring-scene-upload">
            <UploadSimpleIcon size={17} aria-hidden="true" />
            <span>{preview ? "更换图片" : "选择图片"}</span>
            <input
              aria-label="标注图片"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                void load(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <span className="authoring-scene-media-name" title={preview?.name}>
            {preview
              ? `${preview.name} · ${preview.width} × ${preview.height}`
              : "尚未选择图片"}
          </span>
        </div>
        {preview && addTools}
        {error && (
          <p className="authoring-scene-alert" role="alert">
            {error}
          </p>
        )}
        {imageBlocked && preview && (
          <p className="authoring-scene-alert" role="alert">
            {videoImageMismatch
              ? "当前图片不是该视频的标注首帧。请新建图片场景；如需标注其它视频，请到视频验证中选择视频后重新绑定。原视频及坐标不会被覆盖。"
              : mismatch
                ? "当前图片与此场景原图不一致。点击“在新图片上重新标注”，即可保留旧图并在新图上画。"
                : unboundGeometry
                  ? "此场景的标注缺少原图绑定，无法确认对应画面。请新建场景重新标注；原数据已保留。"
                  : "图片尺寸与此场景的标注来源不一致，不能绘制或完成标注。请检查原图和场景。"}
          </p>
        )}
        {imageSource.unassigned && sourceStatus}
        <div className="authoring-scene-stage">
          {preview ? (
            canvas
          ) : (
            <div className="authoring-scene-empty">
              <ImageSquareIcon size={42} weight="light" aria-hidden="true" />
              <strong>
                {scene?.source_image
                  ? "已保存原图暂不可用"
                  : scene?.media_fingerprint
                    ? "重新选择标注原图"
                    : simpleEmpty
                      ? "选择图片后可预览；不需要区域也能检测整张图片。"
                      : "选择一张真实图片开始"}
              </strong>
              <p>
                {scene?.source_image
                  ? "原图记录仍保留，请查看读取状态；不会替换为其它图片。"
                  : scene?.media_fingerprint
                    ? "区域与方向已保留。图片未保存到技能中，需重新选取同一原图才能查看。"
                    : "在自己的图片上查看和标注区域；此处不会加载演示照片或模拟视频。"}
              </p>
              <small>PNG、JPEG、WebP · 最大 10MB</small>
            </div>
          )}
        </div>
        {!imageSource.unassigned && sourceStatus}
        <div className="authoring-scene-resource-bar" aria-label="当前场景资源">
          {sceneResources.map((r) => {
            const current = scene?.collections.find(
              (c) => c.requirement_id === r.key,
            );
            return (
              <button
                type="button"
                key={r.key}
                aria-pressed={r.key === resource?.key}
                onClick={() => selectResource(r.key)}
              >
                <span
                  className={`authoring-scene-dot ${current?.completed ? "is-complete" : ""}`}
                />
                {r.name}
                <small>
                  {resourceRuleNames(document, r.key).length
                    ? "已用于判断"
                    : "未用于判断"}{" "}
                  · {current?.completed ? "已绘制" : "待标注"}
                </small>
              </button>
            );
          })}
          {!document.resources.length && !simpleEmpty && (
            <span>当前技能没有区域或方向要求，可按需添加。</span>
          )}
        </div>
        {preview && !scene && (
          <div className="authoring-scene-drawing-tools">
            <span>要绘制区域或方向，请先创建标注场景。</span>
            <Button onClick={newScene}>新建标注场景</Button>
          </div>
        )}
        {resource && (
          <div className="authoring-scene-drawing-tools">
            <span>
              {itemName} ·{" "}
              {points.length ? `${points.length} 个点` : "尚未绘制"}
              {collection?.completed ? " · 已标记完成" : ""}
            </span>
            {!isDrawing ? (
              <Button disabled={!canDraw} onClick={() => setDrawing(true)}>
                {points.length ? "继续标注" : "开始标注"}
              </Button>
            ) : (
              <Button onClick={() => setDrawing(false)}>停止绘制</Button>
            )}
            <Button
              disabled={!canDraw || !points.length}
              onClick={() => updatePoints(points.slice(0, -1))}
            >
              撤回一点
            </Button>
            <Button disabled={!canFinish} variant="primary" onClick={finish}>
              标注完成
            </Button>
          </div>
        )}
        {instanceControls}
        {resourceLinks}
        {malformedPoints && (
          <p className="authoring-scene-alert" role="alert">
            当前实例包含无效坐标，原数据已保留；请清空重画，不能继续追加。
          </p>
        )}
        <details className="authoring-scene-settings">
          <summary>场景与标注设置</summary>
          <div className="authoring-scene-settings-grid">
            <label>
              当前标注场景
              <select
                value={scene?.scene_profile_id ?? ""}
                onChange={(e) => {
                  setScene(e.target.value);
                  setItem("");
                  setDrawing(false);
                  onFocus(e.target.value);
                }}
              >
                <option value="">请选择场景</option>
                {document.scene_profiles.map((s) => (
                  <option key={s.scene_profile_id} value={s.scene_profile_id}>
                    {s.display_name}
                  </option>
                ))}
              </select>
            </label>
            <Button onClick={newScene}>新建标注场景</Button>
            {scene && (
              <label>
                场景名称
                <input
                  value={scene.display_name}
                  onChange={(e) =>
                    edit((d) => {
                      d.scene_profiles.find(
                        (s) => s.scene_profile_id === scene.scene_profile_id,
                      )!.display_name = e.target.value;
                    })
                  }
                />
              </label>
            )}
            {resource && (
              <label>
                资源名称
                <input
                  value={resource.name}
                  onChange={(e) =>
                    edit((d) => {
                      d.resources.find((r) => r.key === resource.key)!.name =
                        e.target.value;
                    })
                  }
                />
              </label>
            )}
          </div>
          <div className="authoring-scene-drawing-tools">
            {resource && (
              <>
                <Button
                  disabled={!preview || imageBlocked}
                  onClick={() => updatePoints([])}
                >
                  清空当前实例重画
                </Button>
                <Button variant="danger" onClick={removeResource}>
                  删除此资源及其标注
                </Button>
              </>
            )}
          </div>
          <p>
            运行使用：
            {document.active_scene_profile_id
              ? (document.scene_profiles.find(
                  (s) =>
                    s.scene_profile_id === document.active_scene_profile_id,
                )?.display_name ?? "所选场景已不存在，请重新选择")
              : document.scene_profiles.length === 1
                ? scene?.display_name
                : "尚未选择，多个场景不会自动合并"}
            。查看场景不会切换运行场景。
          </p>
          {scene && document.scene_profiles.length > 1 && (
            <Button
              disabled={
                document.active_scene_profile_id === scene.scene_profile_id
              }
              onClick={useForValidation}
            >
              将当前场景用于图片运行
            </Button>
          )}
        </details>
        <p className="authoring-scene-footnote">
          {isDrawing
            ? resource?.resource_type === "direction"
              ? "点击两个端点绘制方向。"
              : "沿区域边缘点击，至少三个点。"
            : "点击区域可定位关联条件；开始标注后点击图片增加点。"}{" "}
          修改只进入当前草稿；完成后仍需保存并重新编译。已关联并保存的原图会在重新打开时自动显示。
        </p>
      </section>
    );
  const runtimeSceneName = document.active_scene_profile_id
    ? (document.scene_profiles.find(
        (entry) => entry.scene_profile_id === document.active_scene_profile_id,
      )?.display_name ?? "所选场景已不存在，请重新选择")
    : document.scene_profiles.length === 1
      ? document.scene_profiles[0].display_name
      : "尚未选择，多个场景不会自动合并";
  const incompleteResources = sceneResources.filter(
    (entry) =>
      !scene?.collections.find(
        (current) => current.requirement_id === entry.key,
      )?.completed,
  );
  return (
    <section
      className="authoring-scenes authoring-scenes--workspace"
      aria-label="服务端场景标注"
    >
      {removalDialog}
      {regionDialogs}
      <header className="scene-workspace-toolbar">
        <div className="scene-workspace-heading">
          <h3>标注画面</h3>
          <span>
            {preview
              ? `${preview.width} × ${preview.height}`
              : "选择原图后开始"}
          </span>
        </div>
        <label className="scene-workspace-upload">
          <UploadSimpleIcon size={18} aria-hidden="true" />
          <span>{preview ? "更换图片" : "选择图片"}</span>
          <input
            aria-label="标注图片"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              void load(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
        <span className="scene-workspace-filename" title={preview?.name}>
          {preview?.name ?? "PNG、JPEG、WebP · 最大10MB"}
        </span>
      </header>
      {addTools}
      {error && (
        <p className="scene-workspace-alert" role="alert">
          {error}
        </p>
      )}
      {imageBlocked && preview && (
        <p className="scene-workspace-alert" role="alert">
          {videoImageMismatch
            ? "当前图片不是该视频的标注首帧。请新建图片场景；如需标注其它视频，请到视频验证中选择视频后重新绑定。原视频及坐标不会被覆盖。"
            : "这张图片与当前标注不匹配。点击“在新图片上重新标注”，旧图片和坐标会保留。"}
        </p>
      )}
      {malformedPoints && (
        <p className="scene-workspace-alert" role="alert">
          原坐标含无效点，原数据已保留；请清空当前实例重画或修正备份，不能继续追加点。
        </p>
      )}
      {imageSource.unassigned && sourceStatus}
      <div className="scene-workspace-grid">
        <div className="scene-workspace-image-column">
          <div className="scene-workspace-stage" data-has-image={!!preview}>
            {preview || (resource && points.length > 0) ? (
              canvas
            ) : (
              <div className="scene-workspace-empty">
                <ImageSquareIcon size={52} weight="light" aria-hidden="true" />
                <strong>
                  {scene?.source_image
                    ? "已保存原图暂不可用"
                    : "选择需要标注的图片"}
                </strong>
                <p>
                  {scene?.source_image
                    ? "原图记录和区域仍保留，请查看读取状态。"
                    : "在画面上绘制区域或方向，作为条件判断的范围。"}
                </p>
                <small>不需要区域的技能，可以直接进入图片验证。</small>
              </div>
            )}
          </div>
          {!imageSource.unassigned && sourceStatus}
          {!preview && resource && (
            <p className="scene-workspace-caption">
              尚未加载原图。下图仅显示归一化坐标示意，不能绘制。
            </p>
          )}
          <div className="scene-workspace-drawing" aria-label="标注操作">
            {resource ? (
              <>
                <div className="scene-workspace-current">
                  <MapPinIcon size={18} aria-hidden="true" />
                  <strong>{itemName}</strong>
                  <span>
                    {points.length ? `${points.length}个点` : "尚未绘制"} ·{" "}
                    {collection?.completed
                      ? "已标记完成"
                      : fullDrawing && canDraw
                        ? "正在绘制"
                        : "待标注"}
                  </span>
                </div>
                <p>
                  {resource.resource_type === "direction"
                    ? "点击两个端点绘制方向。"
                    : "沿区域边缘点击，至少三个点。"}
                </p>
                <div className="scene-workspace-buttons">
                  {fullDrawing ? (
                    <Button
                      disabled={!canDraw}
                      onClick={() => setFullDrawing(false)}
                    >
                      停止绘制
                    </Button>
                  ) : (
                    <Button
                      disabled={!canDraw}
                      onClick={() => setFullDrawing(true)}
                    >
                      {points.length ? "继续标注" : "开始标注"}
                    </Button>
                  )}
                  <Button
                    disabled={!canDraw || !points.length}
                    onClick={() => updatePoints(points.slice(0, -1))}
                  >
                    撤销上一点
                  </Button>
                  <Button
                    disabled={!preview || imageBlocked}
                    onClick={() => {
                      updatePoints([]);
                      setFullDrawing(true);
                    }}
                  >
                    清空当前实例重画
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!canFinish}
                    onClick={finish}
                  >
                    标注完成
                  </Button>
                </div>
                {instanceControls}
              </>
            ) : (
              <div className="scene-workspace-no-requirements">
                <CheckCircleIcon size={19} aria-hidden="true" />
                <span>
                  当前技能没有区域或方向要求。需要限定范围时，可在右侧添加。
                </span>
              </div>
            )}
          </div>
          <p className="scene-workspace-caption">
            标注修改进入当前草稿；保存并重新检查后用于运行。已保存的原图与标注会在重新打开时恢复。
          </p>
        </div>
        <aside className="scene-workspace-sidebar" aria-label="场景与区域设置">
          <section className="scene-workspace-sidebar-section">
            <header>
              <h3>标注场景</h3>
              <Button onClick={newScene}>新建标注场景</Button>
            </header>
            <label>
              当前标注场景
              <select
                value={scene?.scene_profile_id ?? ""}
                onChange={(event) => {
                  setScene(event.target.value);
                  onFocus(event.target.value);
                  setItem("");
                  setFullDrawing(true);
                }}
              >
                <option value="">请选择场景</option>
                {document.scene_profiles.map((entry) => (
                  <option
                    value={entry.scene_profile_id}
                    key={entry.scene_profile_id}
                  >
                    {entry.display_name}
                  </option>
                ))}
              </select>
            </label>
            {document.scene_profiles.length > 0 && (
              <section
                className="scene-workspace-runtime"
                aria-label="图片运行使用的场景"
              >
                <p>
                  运行使用：{runtimeSceneName}
                  。查看或编辑一个场景，不会自动切换运行场景。
                </p>
                {document.scene_profiles.length > 1 && (
                  <Button
                    disabled={
                      !scene ||
                      document.active_scene_profile_id ===
                        scene.scene_profile_id
                    }
                    onClick={useForValidation}
                  >
                    将当前场景用于图片运行
                  </Button>
                )}
              </section>
            )}
            <details className="scene-workspace-advanced">
              <summary>场景设置</summary>
              {scene && (
                <label>
                  场景名称
                  <input
                    value={scene.display_name}
                    onChange={(event) =>
                      edit((draft) => {
                        draft.scene_profiles.find(
                          (entry) =>
                            entry.scene_profile_id === scene.scene_profile_id,
                        )!.display_name = event.target.value;
                      })
                    }
                  />
                </label>
              )}
              <p>
                区域必须对应同一原图。使用另一张图片时，请新建标注场景并重新标注。
              </p>
            </details>
          </section>
          <section className="scene-workspace-sidebar-section">
            <header>
              <h3>区域与方向</h3>
              <small>
                {sceneResources.length
                  ? `已完成 ${sceneResources.length - incompleteResources.length}/${sceneResources.length}`
                  : "按需添加"}
              </small>
            </header>
            <label>
              当前区域或方向
              <select
                value={resource?.key ?? ""}
                onChange={(event) => selectResource(event.target.value)}
              >
                <option value="">请选择资源</option>
                {document.resources.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
            {sceneResources.length > 0 && (
              <div
                className="scene-workspace-resource-list"
                aria-label="区域标注状态"
              >
                {sceneResources.map((entry) => {
                  const current = scene?.collections.find(
                    (item) => item.requirement_id === entry.key,
                  );
                  return (
                    <button
                      key={entry.key}
                      type="button"
                      aria-label={`选择资源：${entry.name}`}
                      aria-pressed={entry.key === resource?.key}
                      onClick={() => selectResource(entry.key)}
                    >
                      <span
                        className={`scene-workspace-resource-dot${current?.completed ? " complete" : ""}`}
                      />
                      <span>{entry.name}</span>
                      <small>
                        {resourceRuleNames(document, entry.key).length
                          ? "已用于判断"
                          : "未用于判断"}{" "}
                        · {current?.completed ? "已绘制" : "待标注"}
                      </small>
                    </button>
                  );
                })}
              </div>
            )}
            {resource && (
              <div className="scene-workspace-resource-editor">
                <p className="scene-workspace-caption">
                  “{resource.name}”至少需要{resource.minimum_items}
                  {resource.resource_type === "direction" ? "条方向" : "块区域"}
                  ，当前有
                  {collection?.items.length ?? 0}
                  {resource.resource_type === "direction" ? "条" : "块"}。
                </p>
                <label>
                  资源名称
                  <input
                    value={resource.name}
                    onChange={(event) =>
                      edit((draft) => {
                        draft.resources.find(
                          (entry) => entry.key === resource.key,
                        )!.name = event.target.value;
                      })
                    }
                  />
                </label>
                <div className="scene-workspace-buttons">
                  <Button variant="danger" onClick={removeResource}>
                    删除此资源及其标注
                  </Button>
                </div>
              </div>
            )}
            {resourceLinks}
          </section>
        </aside>
      </div>
    </section>
  );
}
