import { useState } from "react";
import {
  authoringKey,
  type AuthoringCapability,
  type AuthoringDraft,
  type AuthoringResource,
} from "../../data/authoringApi";
import {
  connectionSources,
  validateConnection,
} from "../../data/authoringConnections";
import { newAuthoringCondition } from "../../data/authoringEditing";
import { Button, Modal } from "../ui";
import "./authoring-resource-binding.css";

const newBranch = "__new_branch__";
const resourceEditor = (resource: AuthoringResource) =>
  resource.resource_type === "direction"
    ? "direction_resource_select"
    : "scene_resource_select";

export function resourceBindingCapabilities(
  catalog: AuthoringCapability[],
  resource: AuthoringResource,
) {
  return catalog.filter(
    (capability) =>
      capability.parameters.some(
        (parameter) => parameter.editor === resourceEditor(resource),
      ) &&
      capability.parameters.some(
        (parameter) => parameter.editor === "source_select",
      ) &&
      capability.media_requirements.some((media) =>
        resource.media_types.includes(media as "image" | "video"),
      ),
  );
}

function compatibleSources(
  document: AuthoringDraft,
  catalog: AuthoringCapability[],
  capability: AuthoringCapability,
  resource: AuthoringResource,
) {
  return connectionSources(document, catalog)
    .filter(
      (source) =>
        (source.ref.startsWith("condition:") ||
          source.ref.startsWith("branch:")) &&
        source.valueType !== "unknown" &&
        source.mediaType !== null &&
        resource.media_types.includes(source.mediaType) &&
        capability.media_requirements.includes(source.mediaType) &&
        (capability.accepted_source_types.includes("any") ||
          capability.accepted_source_types.includes(source.valueType)),
    )
    .sort(
      (a, b) =>
        Number(b.ref.startsWith("condition:")) -
        Number(a.ref.startsWith("condition:")),
    );
}

type BindingChoice = {
  resourceKey: string;
  capabilityId: string;
  sourceRef: string;
  branchKey?: string;
  sourceParameterId?: string;
  resourceParameterId?: string;
};

/** Adds only the explicitly requested condition. Existing logic and outputs stay exact. */
export function buildResourceBinding(
  document: AuthoringDraft,
  catalog: AuthoringCapability[],
  choice: BindingChoice,
) {
  const resource = document.resources.find(
    (entry) => entry.key === choice.resourceKey,
  );
  if (!resource) throw Error("这个区域或方向已不存在，请重新选择。");
  const capability = resourceBindingCapabilities(catalog, resource).find(
    (entry) => entry.capability_id === choice.capabilityId,
  );
  if (!capability) throw Error("此能力不能使用当前区域或方向，请重新选择。");
  const source = compatibleSources(
    document,
    catalog,
    capability,
    resource,
  ).find((entry) => entry.ref === choice.sourceRef);
  if (!source?.mediaType) throw Error("请选择媒体及结果类型兼容的已有来源。");
  if (choice.branchKey && source.ref === `branch:${choice.branchKey}`)
    throw Error("不能把分支自己的结果接回同一分支，这会形成循环依赖。");
  const sourceParameter = capability.parameters.find(
    (parameter) =>
      parameter.editor === "source_select" &&
      (!choice.sourceParameterId ||
        parameter.parameter_id === choice.sourceParameterId),
  );
  const sceneParameter = capability.parameters.find(
    (parameter) =>
      parameter.editor === resourceEditor(resource) &&
      (!choice.resourceParameterId ||
        parameter.parameter_id === choice.resourceParameterId),
  );
  if (!sourceParameter || !sceneParameter)
    throw Error("能力参数已改变，请重新选择。");
  const parameters = Object.fromEntries(
    capability.parameters
      .filter(
        (parameter) =>
          parameter.default !== null && parameter.default !== undefined,
      )
      .map((parameter) => [
        parameter.parameter_id,
        structuredClone(parameter.default),
      ]),
  );
  parameters[sourceParameter.parameter_id] = Array.isArray(
    sourceParameter.default,
  )
    ? [source.ref]
    : source.ref;
  parameters[sceneParameter.parameter_id] = `resource:${resource.key}`;
  const condition = {
    ...newAuthoringCondition(),
    name: `${resource.name} · ${capability.display_name}`,
    capability_id: capability.capability_id,
    parameters,
  };
  const next = structuredClone(document);
  if (choice.branchKey && choice.branchKey !== newBranch) {
    const branch = next.branches.find(
      (entry) => entry.key === choice.branchKey,
    );
    if (!branch || branch.media_type !== source.mediaType)
      throw Error("所选分支不兼容，请重新选择。");
    branch.conditions.push(condition);
  } else {
    next.branches.push({
      key: authoringKey("branch"),
      name: `${resource.name}判断`,
      media_type: source.mediaType,
      logic: "AND",
      required_count: null,
      conditions: [condition],
      time: { mode: "immediate" },
    });
  }
  const error = validateConnection(
    next,
    catalog,
    `condition:${condition.key}:${sourceParameter.parameter_id}`,
    source.ref,
  );
  if (error) throw Error(error);
  const missing = capability.parameters
    .filter((parameter) => {
      const value = parameters[parameter.parameter_id];
      return (
        parameter.required &&
        (value === null ||
          value === undefined ||
          value === "" ||
          (Array.isArray(value) && value.length === 0))
      );
    })
    .map((parameter) => parameter.label);
  return { document: next, conditionKey: condition.key, missing };
}

export function AuthoringResourceBinding({
  document,
  catalog,
  resourceKey,
  edit,
  onSelect,
  onClose,
}: {
  document: AuthoringDraft;
  catalog: AuthoringCapability[];
  resourceKey: string;
  edit: (change: (draft: AuthoringDraft) => void) => void;
  onSelect: (conditionKey: string) => void;
  onClose: () => void;
}) {
  const resource = document.resources.find(
    (entry) => entry.key === resourceKey,
  );
  const capabilities = resource
    ? resourceBindingCapabilities(catalog, resource)
    : [];
  const preferred =
    resource?.resource_type === "direction"
      ? "motion.direction"
      : "spatial.membership";
  const [capabilityId, setCapability] = useState(
    () =>
      capabilities.find((entry) => entry.capability_id === preferred)
        ?.capability_id ??
      capabilities[0]?.capability_id ??
      "",
  );
  const [sourceRef, setSource] = useState("");
  const [branchKey, setBranch] = useState(newBranch);
  const [sourceParameterId, setSourceParameter] = useState("");
  const [resourceParameterId, setResourceParameter] = useState("");
  const [error, setError] = useState("");
  const capability = capabilities.find(
    (entry) => entry.capability_id === capabilityId,
  );
  const sources =
    resource && capability
      ? compatibleSources(document, catalog, capability, resource)
      : [];
  const source = sources.find((entry) => entry.ref === sourceRef);
  const sourceParameters =
    capability?.parameters.filter(
      (parameter) => parameter.editor === "source_select",
    ) ?? [];
  const resourceParameters = resource
    ? (capability?.parameters.filter(
        (parameter) => parameter.editor === resourceEditor(resource),
      ) ?? [])
    : [];
  const currentSourceParameter =
    sourceParameters.find(
      (parameter) => parameter.parameter_id === sourceParameterId,
    ) ?? sourceParameters[0];
  const currentResourceParameter =
    resourceParameters.find(
      (parameter) => parameter.parameter_id === resourceParameterId,
    ) ?? resourceParameters[0];
  const selectedBranch = document.branches.find(
    (entry) => entry.key === branchKey,
  );
  const pendingLabels =
    capability?.parameters
      .filter(
        (parameter) =>
          parameter.required &&
          parameter.parameter_id !== currentSourceParameter?.parameter_id &&
          parameter.parameter_id !== currentResourceParameter?.parameter_id &&
          (parameter.default === null ||
            parameter.default === undefined ||
            parameter.default === "" ||
            (Array.isArray(parameter.default) &&
              parameter.default.length === 0)),
      )
      .map((parameter) => parameter.label) ?? [];
  const add = () => {
    try {
      const choice = {
        resourceKey,
        capabilityId,
        sourceRef,
        branchKey,
        sourceParameterId: currentSourceParameter?.parameter_id,
        resourceParameterId: currentResourceParameter?.parameter_id,
      };
      // Validate before entering the parent's edit wrapper, which may catch
      // invalid mutations to protect the shared document.
      buildResourceBinding(document, catalog, choice);
      let selectedKey = "";
      edit((draft) => {
        const next = buildResourceBinding(draft, catalog, choice);
        draft.branches = next.document.branches;
        selectedKey = next.conditionKey;
      });
      if (selectedKey) {
        onSelect(selectedKey);
        onClose();
      }
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "未添加，请重新选择。",
      );
    }
  };
  return (
    <Modal
      title="用于检测条件"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            disabled={!resource || !capability || !source}
            onClick={add}
          >
            添加条件并在画布查看
          </Button>
        </>
      }
    >
      <section className="authoring-resource-binding">
        <p className="resource-binding-intro">
          {resource?.name ?? "资源不存在"}：画好范围后，还需明确它用于哪个判断。
        </p>
        {!resource || !capabilities.length ? (
          <p role="alert">
            当前没有能使用这个区域或方向的已注册能力，请先在画布配置兼容能力。
          </p>
        ) : (
          <>
            <label>
              要做什么
              <select
                aria-label="要做什么"
                value={capabilityId}
                onChange={(event) => {
                  setCapability(event.target.value);
                  setSource("");
                  setBranch(newBranch);
                  setSourceParameter("");
                  setResourceParameter("");
                  setError("");
                }}
              >
                {capabilities.map((entry) => (
                  <option key={entry.capability_id} value={entry.capability_id}>
                    {entry.display_name}
                  </option>
                ))}
              </select>
            </label>
            {sourceParameters.length > 1 && (
              <label>
                将目标接入哪个位置
                <select
                  aria-label="将目标接入哪个位置"
                  value={currentSourceParameter?.parameter_id ?? ""}
                  onChange={(event) => setSourceParameter(event.target.value)}
                >
                  {sourceParameters.map((parameter) => (
                    <option
                      key={parameter.parameter_id}
                      value={parameter.parameter_id}
                    >
                      {parameter.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {resourceParameters.length > 1 && (
              <label>
                区域或方向用于哪个位置
                <select
                  aria-label="区域或方向用于哪个位置"
                  value={currentResourceParameter?.parameter_id ?? ""}
                  onChange={(event) => setResourceParameter(event.target.value)}
                >
                  {resourceParameters.map((parameter) => (
                    <option
                      key={parameter.parameter_id}
                      value={parameter.parameter_id}
                    >
                      {parameter.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              使用哪个结果
              <select
                aria-label="使用哪个结果"
                value={sourceRef}
                onChange={(event) => {
                  setSource(event.target.value);
                  setBranch(newBranch);
                  setError("");
                }}
              >
                <option value="">请选择已有检测或条件的结果</option>
                {sources.map((entry) => (
                  <option key={entry.ref} value={entry.ref}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
            {!sources.length && (
              <p role="status">
                暂无兼容来源。请先在画布添加所需检测或跟踪条件。
              </p>
            )}
            <label>
              放在哪里
              <select
                aria-label="放在哪里"
                value={branchKey}
                onChange={(event) => {
                  setBranch(event.target.value);
                  setError("");
                }}
              >
                <option value={newBranch}>新建独立分支（保留原有组合）</option>
                {document.branches
                  .filter(
                    (branch) =>
                      source && branch.media_type === source.mediaType,
                  )
                  .map((branch) => (
                    <option key={branch.key} value={branch.key}>
                      {branch.name}
                    </option>
                  ))}
              </select>
            </label>
            {selectedBranch && (
              <p className="resource-binding-note">
                添加到此分支顶层，沿用“
                {selectedBranch.logic === "AND"
                  ? "全部满足"
                  : selectedBranch.logic === "OR"
                    ? "任一满足"
                    : "达到指定数量"}
                ”组合。
              </p>
            )}
            <p className="resource-binding-note">
              这里只新增条件，不自动替换原有判定或业务输出。添加后在画布审核参数，并选择相应的业务输出；其它未填参数仍需补齐。
            </p>
            {!!pendingLabels.length && (
              <p className="resource-binding-note">
                添加后还需在画布补充：{pendingLabels.join("、")}。
              </p>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </Modal>
  );
}
