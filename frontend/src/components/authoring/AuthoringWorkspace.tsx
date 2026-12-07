import { useEffect, useRef, useState } from "react";
import {
  CaretRightIcon,
  ColumnsIcon,
  SquaresFourIcon,
  ImageIcon,
  PencilSimpleIcon,
  XIcon,
  PlayIcon,
  FloppyDiskIcon,
} from "@phosphor-icons/react";
import { AppShell } from "../AppShell";
import { Button, Modal } from "../ui";
import { useHistoryLeaveGuard } from "../../data/navigation";
import {
  authoringApi,
  authoringKey,
  allAuthoringConditions,
  authoringResultKinds,
  type AuthoringCapability,
  type AuthoringCondition,
  type AuthoringDraft,
  type AuthoringValidation,
  type AuthoringCompilation,
  type SavedAuthoring,
} from "../../data/authoringApi";
import { AuthoringWorkbenchCanvas } from "./AuthoringWorkbenchCanvas";
import { AuthoringBranchFields } from "./AuthoringBranchFields";
import { AuthoringParameters } from "./AuthoringParameters";
import { AuthoringTimeFields } from "./AuthoringTimeFields";
import { AuthoringTree, AuthoringGroupFields } from "./AuthoringTree";
import { AuthoringScenes } from "./AuthoringScenes";
import { AuthoringComposition } from "./AuthoringComposition";
import { AuthoringOutputs } from "./AuthoringOutputs";
import { AuthoringCompileReport } from "./AuthoringCompileReport";
import { AuthoringImageRun } from "./AuthoringImageRun";
import { AuthoringVideoRun } from "./AuthoringVideoRun";
import { AuthoringExecutionSettings } from "./AuthoringExecutionSettings";
import { AuthoringSkillSettings } from "./AuthoringSkillSettings";
import { AuthoringResourceBinding } from "./AuthoringResourceBinding";
import {
  sceneImageReference,
  type VerificationImageSelection,
} from "../../data/authoringMedia";
import type { UploadedImage } from "../../data/imageRuns";
import type { UploadedVideo } from "../../data/videoRuns";
import { AuthoringCanvasAdd } from "./AuthoringCanvasAdd";
import {
  previewAuthoringRemoval,
  removeAuthoringNode,
  type AuthoringRemovalTarget,
} from "../../data/authoringRemoval";
import { AuthoringGeneration } from "./AuthoringGeneration";
import { authoringInputKey } from "../../data/authoringInputKey";
import "../../styles/authoring.css";
import "../../styles/linked-authoring.css";

export function AuthoringWorkspace({
  navigate,
  initialSkillId,
}: {
  navigate: (url: string) => void;
  initialSkillId?: string;
}) {
  const [rows, setRows] = useState<SavedAuthoring[]>([]),
    [catalog, setCatalog] = useState<AuthoringCapability[]>([]);
  const [saved, setSaved] = useState<SavedAuthoring | null>(null),
    [draft, setDraft] = useState<AuthoringDraft | null>(null);
  const [validation, setValidation] = useState<AuthoringValidation | null>(
    null,
  );
  const [selected, setSelected] = useState(""),
    [newName, setNewName] = useState("");
  const [compilation, setCompilation] = useState<{
    report: AuthoringCompilation;
    input: string;
  } | null>(null);
  const [busyState, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaPending, setMediaPending] = useState(false);
  const busy = busyState || mediaBusy;
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [tab, setTab] = useState("canvas");
  const [runMedia, setRunMedia] = useState<"image" | "video">("image");
  const [view, setView] = useState<"linked" | "canvas" | "scene">("linked");
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [canvasScope, setCanvasScope] = useState<"patterns" | "outputs" | null>(
    null,
  );
  const [canvasAdd, setCanvasAdd] = useState<{ branch?: string } | null>(null);
  const [canvasRemoval, setCanvasRemoval] =
    useState<AuthoringRemovalTarget | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [testImage, setTestImage] = useState<VerificationImageSelection | null>(
    null,
  );
  const [testVideo, setTestVideo] = useState<{ video: UploadedVideo; name: string } | null>(null);
  const [bindingResource, setBindingResource] = useState<string | null>(null);
  useEffect(() => setTestImage(null), [saved?.skill_id]);
  useEffect(() => setTestVideo(null), [saved?.skill_id]);
  const [resourceSelection, setResourceSelection] = useState("");
  const [generationPending, setGenerationPending] = useState(false);
  const [generationOpen, setGenerationOpen] = useState(true);
  const [past, setPast] = useState<AuthoringDraft[]>([]),
    [future, setFuture] = useState<AuthoringDraft[]>([]);
  const mounted = useRef(true);
  const dirty =
    !!draft &&
    !!saved &&
    (authoringInputKey(draft) !== authoringInputKey(saved.document) ||
      mediaPending);
  const unsaved = dirty || !!newName.trim() || generationPending;
  useEffect(() => {
    const controller = new AbortController();
    mounted.current = true;
    Promise.all([
      initialSkillId
        ? Promise.resolve<SavedAuthoring[]>([])
        : authoringApi.list(controller.signal),
      authoringApi.capabilities(controller.signal),
      initialSkillId ? authoringApi.get(initialSkillId) : Promise.resolve(null),
    ])
      .then(([list, capabilities, row]) => {
        if (mounted.current) {
          setRows(list);
          setCatalog(capabilities.items);
          if (row) {
            accept(row);
            setNotice(
              "已读取完整草稿；请审核配置，再编译和验证。没有自动运行。",
            );
          }
        }
      })
      .catch((e: Error) => {
        if (mounted.current && e.name !== "AbortError")
          setError(
            initialSkillId
              ? `无法打开此技能：${e.message} 不会替换为其它技能或演示。`
              : "无法连接本机草稿服务。演示数据不会代替服务端数据；请检查6176服务后重试。",
          );
      })
      .finally(() => {
        if (mounted.current) setLoading(false);
      });
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, []);
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (unsaved || busy) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [unsaved, busy]);
  const guard = (proceed: () => void) => {
    if (busy) return true;
    if (unsaved) {
      setPending(() => proceed);
      return true;
    }
    return false;
  };
  useHistoryLeaveGuard(guard);
  const leave = (url: string) => {
    const go = () => navigate(url);
    if (!guard(go)) go();
  };
  const edit = (change: (doc: AuthoringDraft) => void) => {
    if (!draft || busyState) return;
    const next = structuredClone(draft);
    try {
      change(next);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    setPast((old) => [...old.slice(-49), structuredClone(draft)]);
    setFuture([]);
    setError("");
    setDraft(next);
    setValidation(null);
    setNotice("有未保存修改；服务器仍保留上次保存内容。");
  };
  const accept = (row: SavedAuthoring) => {
    if (row.validation.issues.some((i) => i.code.startsWith("duplicate")))
      throw Error(
        "草稿包含重复标识，不能安全展示编辑。服务器原文未修改；请先修复备份文件中的重复项。",
      );
    setSaved(row);
    setCompilation(null);
    setDraft(row.document);
    setRunMedia(row.document.media_requirement === "video" ? "video" : "image");
    setValidation(row.validation);
    setNewName("");
    setPast([]);
    setFuture([]);
    setRows((old) => [row, ...old.filter((r) => r.skill_id !== row.skill_id)]);
    if (!generationPending) setGenerationOpen(false);
  };
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (mounted.current)
        setError((e as Error).message || "请求失败，当前输入仍保留。");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const save = async (after?: () => void) => {
    if (!draft || !saved) return;
    if (mediaPending) {
      setError(
        "原图尚未关联成功；请重试上传，或将已上传的新图新建为标注场景，也可以放弃本次图片选择。当前技能未覆盖。",
      );
      return;
    }
    await perform(async () => {
      const row = await authoringApi.save(saved, draft);
      if (!mounted.current) return;
      accept(row);
      setNotice(`已保存到服务器 · 草稿修订 ${row.revision}，尚未编译或运行。`);
      setPending(null);
      after?.();
    });
  };
  const open = (id: string) => {
    const load = () => {
      void perform(async () => {
        const row = await authoringApi.get(id);
        if (mounted.current) {
          accept(row);
          setSelected("");
          setNotice("已读取服务器完整草稿，没有自动应用或运行。");
        }
      });
    };
    if (!guard(load)) load();
  };
  const selectedBranch = draft?.branches.find((b) => b.key === selected);
  const selectedCondition = draft
    ? allAuthoringConditions(draft.branches).find((c) => c.key === selected)
    : undefined;
  const capability = catalog.find(
    (c) => c.capability_id === selectedCondition?.capability_id,
  );
  const branchOutput = draft?.results.find(
    (r) => r.source_ref === `branch:${selected}`,
  );
  const outputKinds = draft
    ? authoringResultKinds(draft, `branch:${selected}`, catalog)
    : [];
  const outputNames: Record<string, string> = {
    entities: "目标列表",
    count: "数量",
    value: "数值",
    boolean: "是否满足",
    decision: "判断结果",
    tracks: "轨迹列表",
    events: "事件列表",
  };
  const selectItem = (key: string) => {
    setCanvasScope(null);
    setSettingsOpen(false);
    setResourceSelection("");
    setSelected(key);
    setTab("canvas");
    setInspectorOpen(true);
  };
  const resolveIssue = (target: string) => {
    setSelected(target);
    setSettingsOpen(false);
    setCanvasScope(null);
    if (
      draft?.resources.some((resource) => resource.key === target) ||
      draft?.scene_profiles.some((scene) => scene.scene_profile_id === target)
    ) {
      setResourceSelection(
        draft.resources.some((resource) => resource.key === target)
          ? target
          : "",
      );
      setTab("scene");
      setInspectorOpen(false);
    } else if (draft?.patterns.some((pattern) => pattern.key === target)) {
      setTab("patterns");
      setInspectorOpen(false);
    } else if (
      target === "final" ||
      draft?.results.some((result) => result.key === target)
    ) {
      setTab("outputs");
      setInspectorOpen(false);
    } else selectItem(target);
  };
  const compile = () => {
    if (!draft || busy) return;
    const input = authoringInputKey(draft);
    setCompilation(null);
    setNotice("");
    setInspectorOpen(tab !== "execution");
    setSettingsOpen(false);
    void perform(async () => {
      const report = await authoringApi.compile(draft, runMedia);
      if (mounted.current) {
        setCompilation({ report, input });
        setNotice(
          report.status === "compiled"
            ? "编译检查通过；尚未运行，效果仍需真实验证。"
            : "编译已阻断；没有生成部分运行计划。请查看具体问题，当前输入仍保留。",
        );
      }
    });
  };
  const prepareImageValidation = () => {
    if (!draft || !saved || busy) return;
    if (mediaPending) {
      setError("原图尚未关联成功，请先重试、选择新场景或放弃本次换图。");
      return;
    }
    let input = structuredClone(draft);
    const shouldSave =
      authoringInputKey(input) !== authoringInputKey(saved.document);
    setCompilation(null);
    setInspectorOpen(false);
    void perform(async () => {
      if (shouldSave) {
        const row = await authoringApi.save(saved, input);
        if (!mounted.current) return;
        accept(row);
        input = row.document;
      }
      const report = await authoringApi.compile(input, runMedia);
      if (!mounted.current) return;
      setCompilation({ report, input: authoringInputKey(input) });
      setNotice(
        report.status === "compiled"
          ? `配置检查通过。请选择测试${runMedia === "video" ? "视频" : "图片"}，确认后开始检测。`
          : "配置检查未通过，请查看具体问题；没有调用模型。",
      );
    });
  };
  const annotateMedia = (
    image: UploadedImage | UploadedVideo["preview_image"],
    name: string,
    video?: UploadedVideo,
  ) => {
    if (!draft || busy) return;
    const plainName =
      name
        .trim()
        .replace(/[\\/:<>"|?*\u0000-\u001f\u007f]/g, "_")
        .slice(0, 255) || (video ? "视频首帧.png" : "图片.png");
    const sceneKey =
      draft.scene_profiles.find((entry) =>
        video
          ? entry.source_video?.sha256 === video.sha256
          : !entry.source_video && entry.source_image?.sha256 === image.sha256,
      )?.scene_profile_id ?? authoringKey("scene");
    edit((document) => {
      let scene = document.scene_profiles.find((entry) =>
        video
          ? entry.source_video?.sha256 === video.sha256
          : !entry.source_video && entry.source_image?.sha256 === image.sha256,
      );
      if (!scene) {
        scene = {
          scene_profile_id: sceneKey,
          display_name: plainName,
          source_image: {
            media_id: image.media_id,
            sha256: image.sha256,
            pixel_image_sha256: image.pixel_image_sha256,
            width: image.width,
            height: image.height,
            name: video ? `${plainName.slice(0, 240)}.png` : plainName,
          },
          media_fingerprint: image.sha256,
          collections: [],
        };
        if (video)
          scene.source_video = {
            video_id: video.video_id,
            sha256: video.sha256,
            width: video.width,
            height: video.height,
            fps: video.fps,
            frame_count: video.frame_count,
            duration: video.duration,
            bytes: video.bytes,
            preview_frame_index: video.preview_frame_index,
          };
        document.scene_profiles.push(scene);
      }
      document.active_scene_profile_id = scene.scene_profile_id;
    });
    setSelected(sceneKey);
    if (!video)
      setTestImage({
        source: sceneImageReference(image as UploadedImage, plainName),
        media: image as UploadedImage,
        origin: "scene",
      });
    else setTestVideo({ video, name: plainName });
    setTab("scene");
    setInspectorOpen(false);
    setNotice(
      video
        ? "已选用视频首帧作为标注画面。请完成所需区域或方向，再保存并检查。"
        : "已选用这张测试图片。请完成所需区域或方向，再保存并检查。",
    );
  };
  const selectResource = (key: string) => {
    setResourceSelection(key);
    const condition =
      draft &&
      allAuthoringConditions(draft.branches).find((c) =>
        Object.values(c.parameters).some(
          (value) =>
            value === `resource:${key}` ||
            (Array.isArray(value) && value.includes(`resource:${key}`)),
        ),
      );
    setSelected(condition?.key ?? key);
    setNotice(
      condition
        ? `已定位关联条件：${condition.name}。点击卡片可编辑。`
        : "已选择此场景资源；当前没有直接引用它的条件。",
    );
  };
  const inferredResource = draft?.resources.find(
    (resource) =>
      selected === resource.key ||
      (selectedCondition &&
        Object.values(selectedCondition.parameters).some(
          (value) =>
            value === `resource:${resource.key}` ||
            (Array.isArray(value) &&
              value.includes(`resource:${resource.key}`)),
        )),
  )?.key;
  const selectedResource = draft?.resources.some(
    (r) => r.key === resourceSelection,
  )
    ? resourceSelection
    : inferredResource;
  const changeCondition = (change: (c: AuthoringCondition) => void) =>
    edit((doc) => {
      const c = allAuthoringConditions(doc.branches).find(
        (n) => n.key === selected,
      );
      if (c) change(c);
    });
  const addBranch = () =>
    edit((doc) => {
      const key = authoringKey("condition");
      const branch = {
        key: authoringKey("branch"),
        name: `检测分支 ${doc.branches.length + 1}`,
        media_type:
          doc.media_requirement === "video"
            ? ("video" as const)
            : ("image" as const),
        logic: "AND" as const,
        required_count: null,
        time: { mode: "immediate" },
        conditions: [
          {
            key,
            name: "检测目标",
            operator: "ATOM" as const,
            capability_id: "target.detect",
            parameters: { targets: [] },
            negated: false,
            children: [],
            required_count: null,
          },
        ],
      };
      doc.branches.push(branch);
      setCanvasScope(null);
      setSettingsOpen(false);
      setSelected(key);
      setTab("canvas");
      setInspectorOpen(true);
    });
  const removeSelected = () => {
    if (!draft) return;
    if (selectedCondition || selectedBranch) {
      setCanvasRemoval({
        kind: selectedCondition ? "condition" : "branch",
        key: selected,
      });
    }
  };
  const exportDraft = () => {
    if (!draft) return;
    const blob = new Blob(
      [
        JSON.stringify(
          {
            format: "vision-forge-authoring-backup",
            schema_version: 1,
            document: draft,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "skill-draft-backup.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const importDraft = (file: File | undefined) => {
    if (!file || !saved) return;
    const proceed = () => {
      void perform(async () => {
        if (file.size > 1_000_000) throw Error("备份超过1MB，未导入。");
        let value;
        try {
          value = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
        } catch {
          throw Error("不是有效的JSON备份，当前输入未替换。");
        }
        if (
          !value ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          value.format !== "vision-forge-authoring-backup" ||
          value.schema_version !== 1 ||
          Object.keys(value).some(
            (k) => !["format", "schema_version", "document"].includes(k),
          )
        )
          throw Error("仅支持本工作区导出的草稿备份，不会猜测旧格式。");
        const preview = await authoringApi.preview(value.document);
        if (
          preview.validation.issues.some((i) => i.code.startsWith("duplicate"))
        )
          throw Error("备份有重复标识，未替换当前草稿；请修复文件后再导入。");
        if (!mounted.current) return;
        setPast(draft ? [structuredClone(draft)] : []);
        setFuture([]);
        setDraft(preview.document);
        setValidation(preview.validation);
        setSelected("");
        setNotice(
          "备份已读入当前草稿，尚未保存到服务器；原服务端修订保持不变。",
        );
      });
    };
    if (!guard(proceed)) proceed();
  };
  const travel = (back: boolean) => {
    if (!draft || busy) return;
    const list = back ? past : future;
    const next = list.at(-1);
    if (!next) return;
    if (back) {
      setPast(past.slice(0, -1));
      setFuture([...future, structuredClone(draft)]);
    } else {
      setFuture(future.slice(0, -1));
      setPast([...past, structuredClone(draft)]);
    }
    setDraft(structuredClone(next));
    setValidation(null);
    setNotice("已恢复草稿编辑状态，服务器未改变。");
  };
  return (
    <AppShell
      className="authoring-shell linked-authoring-shell"
      dirty={dirty}
      revision={saved?.revision ?? 0}
      showRevision={!!saved}
      statusLabel={dirty ? "有未保存修改" : `已保存 R${saved?.revision ?? 0}`}
      title={
        initialSkillId ? (draft?.display_name ?? "编辑技能") : "服务端技能草稿"
      }
      onApply={() => {}}
      onRun={() => {}}
      onMenu={() => {}}
      onNavigate={(label) =>
        leave(
          label === "模型接入"
            ? "/settings/models"
            : label === "能力管理"
              ? "/settings/capabilities"
              : label === "运行记录"
                ? "/runs"
                : "/skills",
        )
      }
      actions={
        <>
          <Button
            icon={PlayIcon}
            aria-label={runMedia === "video" ? "视频验证" : "图片验证"}
            onClick={() => {
              setTab("image-run");
              setInspectorOpen(false);
            }}
            disabled={!saved || busy}
          >
            <span className="authoring-action-wide">
              {runMedia === "video" ? "视频验证" : "图片验证"}
            </span>
            <span className="authoring-action-short">验证</span>
          </Button>
          <Button
            aria-label="编译检查（不运行）"
            title="检查配置，不运行检测"
            onClick={compile}
            disabled={!draft || busy}
          >
            <span className="authoring-action-wide">检查配置</span>
            <span className="authoring-action-short">检查</span>
          </Button>
          <Button
            icon={FloppyDiskIcon}
            aria-label="保存草稿到服务器"
            variant="primary"
            onClick={() => {
              void save();
            }}
            disabled={!draft || busy}
          >
            <span className="authoring-action-wide">保存技能</span>
            <span className="authoring-action-short">保存</span>
          </Button>
        </>
      }
      footerLabel="图片与视频验证 · 修改后保存并检查 · 结果保留在运行记录中"
    >
      <main
        className={`authoring-workspace linked-authoring-workspace${initialSkillId ? " authoring-single" : ""}`}
      >
        <h1 className="linked-page-heading">
          {draft?.display_name ?? "编辑技能"}
        </h1>
        <nav className="workflow-steps" aria-label="技能创建步骤">
          {(["创建", "场景", "编排", "验证"] as const).map((label, index) => {
            const current = settingsOpen
              ? 0
              : tab === "scene"
                ? 1
                : tab === "image-run"
                  ? 3
                  : 2;
            return (
              <div key={label} className={index === current ? "current" : ""}>
                <button
                  type="button"
                  aria-current={index === current ? "step" : undefined}
                  title={index === 0 ? "查看任务信息与技能设置" : undefined}
                  onClick={() => {
                    setInspectorOpen(false);
                    if (index === 0) setSettingsOpen(true);
                    else {
                      setSettingsOpen(false);
                      setTab(
                        index === 1
                          ? "scene"
                          : index === 3
                            ? "image-run"
                            : "canvas",
                      );
                    }
                  }}
                >
                  <span className="step-number">{index + 1}</span>
                  <span>{label}</span>
                </button>
                {index < 3 && <CaretRightIcon size={19} aria-hidden="true" />}
              </div>
            );
          })}
        </nav>
        <div className="instruction-bar linked-taskbar">
          <button
            className="instruction-edit"
            aria-label="编辑技能说明与基本设置"
            onClick={() => {
              setInspectorOpen(false);
              setSettingsOpen(!settingsOpen);
            }}
          >
            <span className="linked-task-copy">
              <span className="linked-task-name">
                {draft?.display_name ?? "编辑技能"}
              </span>
              <strong>
                {draft?.description ||
                  draft?.generation?.original_instruction ||
                  draft?.display_name ||
                  "正在读取技能…"}
              </strong>
            </span>
            <PencilSimpleIcon size={19} />
          </button>
          <Button
            onClick={() => {
              setInspectorOpen(false);
              setSettingsOpen(true);
            }}
            disabled={!draft || busy}
          >
            技能设置
          </Button>
          <span className="linked-save-state" aria-label="草稿保存状态">
            {dirty ? "有未保存修改" : `已保存 R${saved?.revision ?? 0}`}
            <small>
              {compilation?.input === authoringInputKey(draft) &&
              compilation.report.status === "compiled"
                ? "配置已检查"
                : "配置待检查"}
            </small>
          </span>
          <div
            className="view-switch"
            role="group"
            aria-label="工作区视图"
            hidden={tab !== "canvas"}
          >
            {(
              [
                ["linked", "联动编排", ColumnsIcon],
                ["canvas", "仅画布", SquaresFourIcon],
                ["scene", "仅画面", ImageIcon],
              ] as const
            ).map(([mode, label, Icon]) => (
              <Button
                key={mode}
                icon={Icon}
                aria-label={label}
                title={label}
                aria-pressed={tab === "canvas" && view === mode}
                className={
                  tab === "canvas" && view === mode ? "selected-view" : ""
                }
                onClick={() => {
                  setTab("canvas");
                  setView(mode);
                  setInspectorOpen(false);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        {error && (
          <div role="alert" className="authoring-message error-text">
            {error}
            <Button
              onClick={() => {
                void perform(async () => {
                  const [list, assets] = await Promise.all([
                    authoringApi.list(),
                    authoringApi.capabilities(),
                  ]);
                  if (mounted.current) {
                    setRows(list);
                    setCatalog(assets.items);
                    if (initialSkillId && !draft)
                      accept(await authoringApi.get(initialSkillId));
                  }
                });
              }}
              disabled={busy}
            >
              重新连接（保留输入）
            </Button>
          </div>
        )}
        <p role="status">
          {busy
            ? "正在与服务器同步，请稍候…"
            : notice ||
              (loading
                ? "正在读取服务器…"
                : "请选择已有技能，或新建一个空白草稿。")}
        </p>
        <div className="authoring-columns">
          {!initialSkillId && (
            <aside className="panel authoring-library">
              <h2>服务器上的技能</h2>
              <label>
                新技能名称
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  maxLength={120}
                  disabled={busy}
                />
              </label>
              <Button
                variant="primary"
                disabled={busy || loading || !catalog.length || !newName.trim()}
                onClick={() => {
                  const name = newName.trim();
                  const create = () => {
                    void perform(async () => {
                      const row = await authoringApi.create(name);
                      if (mounted.current) {
                        accept(row);
                        setSelected("");
                        setNotice(
                          "空白草稿已保存到服务器；现在可添加检测分支。",
                        );
                      }
                    });
                  };
                  if (dirty) setPending(() => create);
                  else create();
                }}
              >
                新建空白技能
              </Button>
              {!loading && !rows.length && (
                <p>尚无服务端技能，不会自动放入示例。</p>
              )}
              <ul>
                {rows.map((row) => (
                  <li key={row.skill_id}>
                    <button
                      disabled={busy}
                      aria-pressed={saved?.skill_id === row.skill_id}
                      onClick={() => open(row.skill_id)}
                    >
                      <strong>{row.document.display_name}</strong>
                      <small>草稿修订 {row.revision} · 未发布</small>
                    </button>
                  </li>
                ))}
              </ul>
            </aside>
          )}
          <section className="panel authoring-editor">
            {!initialSkillId && (
              <details
                open={generationOpen}
                onToggle={(e) => setGenerationOpen(e.currentTarget.open)}
              >
                <summary>
                  一句话生成新技能
                  {generationPending ? " · 有未采用的生成输入" : ""}
                </summary>
                <AuthoringGeneration
                  busy={busy}
                  canAdopt={!dirty}
                  onBusy={setBusy}
                  onPending={setGenerationPending}
                  onAdopt={async (document, creationId) => {
                    const row = await authoringApi.createFromDraft(
                      document,
                      creationId,
                    );
                    if (mounted.current) {
                      accept(row);
                      setSelected("");
                      setTab("canvas");
                      setGenerationOpen(false);
                      setNotice(
                        "已新建并保存生成草稿，原技能未覆盖；请人工审核后编译、验证。",
                      );
                    }
                  }}
                />
              </details>
            )}
            {draft ? (
              <>
                {settingsOpen && (
                  <AuthoringSkillSettings
                    saved={saved}
                    canCopy={!dirty && !mediaPending}
                    onCopied={(copy) => {
                      setSettingsOpen(false);
                      leave(`/skills/${copy.skill_id}/editor`);
                    }}
                    document={draft}
                    edit={edit}
                    busy={busy}
                    onClose={() => setSettingsOpen(false)}
                    onSave={() => void save(() => setSettingsOpen(false))}
                    onExport={exportDraft}
                    onImport={importDraft}
                    onReload={() => saved && open(saved.skill_id)}
                    reviewContent={
                      <>
                        {" "}
                        {draft.pending_decisions.length > 0 && (
                          <section aria-label="待人工确认事项">
                            <h3>待人工确认事项（解决前禁止运行）</h3>
                            {(
                              draft.pending_decisions as {
                                key: string;
                                prompt: string;
                                reason: string;
                              }[]
                            ).map((item) => (
                              <div key={item.key}>
                                <p>
                                  {item.prompt} — {item.reason}
                                </p>
                                <Button
                                  disabled={busy}
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        "请先修改对应条件或补齐配置。确认此问题已处理？移除待确认项不会替您修改条件。",
                                      )
                                    )
                                      edit((d) => {
                                        d.pending_decisions =
                                          d.pending_decisions.filter(
                                            (p) =>
                                              (p as { key: string }).key !==
                                              item.key,
                                          );
                                      });
                                  }}
                                >
                                  已处理，移除此待确认项
                                </Button>
                              </div>
                            ))}
                          </section>
                        )}
                      </>
                    }
                    originContent={
                      <>
                        {" "}
                        {draft.reference_example && !draft.reuse_origin && (
                          <details className="authoring-origin">
                            <summary>
                              参考案例：{draft.reference_example.name} ·
                              按描述重新编排
                            </summary>
                            <p>
                              原配置未转换，新版效果尚需验证。参考资料：
                              {draft.reference_example.id}；来源文件 SHA-256：
                              {draft.reference_example.source_sha256}。
                            </p>
                          </details>
                        )}
                        {draft.reuse_origin && (
                          <details className="authoring-origin">
                            <summary>
                              {draft.reuse_origin.kind === "bundled_example"
                                ? "来源：已保存示例技能"
                                : "来源：已保存技能的独立副本"}
                            </summary>
                            <p>
                              载入时保留完整配置、场景和检测设置，之后可以独立修改；加载不会重新生成或运行。
                            </p>
                            <p>
                              {draft.reuse_origin.version
                                ? `示例版本：${draft.reuse_origin.version}`
                                : `来源修订：${draft.reuse_origin.source_revision ?? "未知"}`}
                            </p>
                          </details>
                        )}
                        {draft.generation && (
                          <details className="authoring-origin">
                            <summary>
                              来源：模型生成草稿，可人工修改 · 查看原始任务
                            </summary>
                            <p>{draft.generation.original_instruction}</p>
                            <p>
                              {draft.generation.model} ·{" "}
                              {draft.generation.prompt_version} ·{" "}
                              {draft.generation.generated_at}
                            </p>
                            <p>
                              原始描述仅作来源记录；修改说明不会自动重新编排。当前画布配置才是编译输入。
                            </p>
                          </details>
                        )}
                      </>
                    }
                  />
                )}
                <nav className="authoring-tabs" aria-label="服务端编辑范围">
                  {[
                    ["canvas", "条件与画布"],
                    ["scene", "画面与区域"],
                    ["patterns", "分支编排"],
                    ["outputs", "判定与输出"],
                    ["execution", "检测设置"],
                    [
                      "image-run",
                      runMedia === "video"
                        ? "视频验证（真实）"
                        : "图片验证（真实）",
                    ],
                  ].map(([key, label]) => (
                    <Button
                      key={key}
                      aria-label={label}
                      disabled={busy}
                      aria-pressed={tab === key}
                      onClick={() => {
                        setTab(key);
                        setCanvasScope(null);
                        setInspectorOpen(false);
                      }}
                    >
                      {label.replace("（真实）", "")}
                    </Button>
                  ))}
                </nav>
                {draft.pending_decisions.length > 0 && (
                  <div
                    className="authoring-actions"
                    hidden={tab === "image-run"}
                  >
                    {draft.pending_decisions.length > 0 && (
                      <Button
                        onClick={() => {
                          setSettingsOpen(true);
                          setInspectorOpen(true);
                        }}
                      >
                        待人工确认 {draft.pending_decisions.length} 项
                      </Button>
                    )}
                  </div>
                )}
                <fieldset disabled={busy}>
                  <div
                    className={`linked-real-panels view-${tab === "scene" ? "scene-edit" : view}${!draft.resources.length && !draft.scene_profiles.some((s) => s.source_image || s.media_fingerprint || s.collections.length) ? " no-scene-input" : ""}`}
                    data-testid="workspace-panels"
                    hidden={tab !== "canvas" && tab !== "scene"}
                  >
                    <section
                      className="panel linked-scene-panel"
                      aria-label="场景预览"
                      hidden={tab === "canvas" && view === "canvas"}
                    >
                      <header className="panel-header" hidden={tab !== "scene"}>
                        <h2>{tab === "scene" ? "画面与区域" : "场景预览"}</h2>
                        <span className="media-pill">
                          {draft.media_requirement === "video"
                            ? "视频首帧标注"
                            : "真实图片"}
                        </span>
                      </header>
                      <AuthoringScenes
                        document={draft}
                        edit={edit}
                        focus={selected}
                        onFocus={(key) => {
                          if (
                            allAuthoringConditions(draft.branches).some(
                              (condition) => condition.key === key,
                            )
                          )
                            selectItem(key);
                          else setSelected(key);
                        }}
                        onImageSelected={(source) =>
                          setTestImage({ source, origin: "scene" })
                        }
                        onBindCondition={setBindingResource}
                        compact={tab !== "scene"}
                        selectedResource={selectedResource}
                        onSelectResource={selectResource}
                        onMediaBusy={setMediaBusy}
                        onMediaPending={setMediaPending}
                      />
                    </section>
                    <section
                      className="panel linked-canvas-panel"
                      aria-label="服务端技能画布"
                      hidden={tab === "scene" || view === "scene"}
                    >
                      <header className="panel-header">
                        <h2>规则画布</h2>
                        <small>
                          点击节点编辑；连线表示配置的依赖。使用“查看全图”查看输入和输出。
                        </small>
                      </header>
                      <AuthoringWorkbenchCanvas
                        viewKey={`${tab}:${view}`}
                        document={draft}
                        selected={selected}
                        onSelect={selectItem}
                        onSelectResource={selectResource}
                        catalog={catalog}
                        edit={edit}
                        disabled={busy}
                        onAddBranch={addBranch}
                        onAddCondition={(branch) => setCanvasAdd({ branch })}
                        onAddOutput={() => {
                          const key = authoringKey("output");
                          edit((d) => {
                            d.results.push({
                              key,
                              name: "新输出",
                              source_ref: "",
                              result_kind: "entities",
                            });
                          });
                          setSelected(key);
                          setSettingsOpen(false);
                          setCanvasScope("outputs");
                          setInspectorOpen(true);
                        }}
                        onAddFinal={() => {
                          if (!draft.final_decision)
                            edit((d) => {
                              d.final_decision = {
                                name: "最终判定",
                                combination: "AND",
                                source_refs: [],
                              };
                            });
                          setSelected("final");
                          setSettingsOpen(false);
                          setCanvasScope("outputs");
                          setInspectorOpen(true);
                        }}
                        onRemove={setCanvasRemoval}
                        onUndo={() => travel(true)}
                        onRedo={() => travel(false)}
                        canUndo={past.length > 0}
                        canRedo={future.length > 0}
                        onScope={(scope, key) => {
                          setSelected(scope === "final" ? "final" : key);
                          setSettingsOpen(false);
                          if (scope === "scene") {
                            setCanvasScope(null);
                            setTab("scene");
                            setInspectorOpen(false);
                          } else {
                            setCanvasScope(
                              scope === "patterns" ? "patterns" : "outputs",
                            );
                            setTab("canvas");
                            setInspectorOpen(true);
                          }
                        }}
                      />
                    </section>
                  </div>
                  {tab === "patterns" ? (
                    <AuthoringComposition
                      document={draft}
                      edit={edit}
                      selected={selected}
                      setSelected={setSelected}
                      onRemove={setCanvasRemoval}
                    />
                  ) : tab === "execution" ? (
                    <AuthoringExecutionSettings
                      document={draft}
                      edit={edit}
                      onCheck={compile}
                      compilation={
                        compilation?.input === authoringInputKey(draft)
                          ? compilation.report
                          : null
                      }
                    />
                  ) : tab === "image-run" && saved ? (
                    <>
                      {draft.media_requirement === "both" && (
                        <label className="authoring-run-media">
                          本次验证媒体
                          <select
                            value={runMedia}
                            onChange={(event) => {
                              setRunMedia(
                                event.target.value as "image" | "video",
                              );
                              setCompilation(null);
                            }}
                          >
                            <option value="image">图片</option>
                            <option value="video">视频</option>
                          </select>
                          <small>
                            图片和视频分别检查；不自动省略或改写其它媒体分支。
                          </small>
                        </label>
                      )}
                      {runMedia === "video" ? (
                        <AuthoringVideoRun
                          key={`${saved.skill_id}:video`}
                          saved={saved}
                          initialSelection={testVideo}
                          onSelectionChange={setTestVideo}
                          dirty={dirty}
                          busy={busy}
                          onBusy={setBusy}
                          onPrepare={prepareImageValidation}
                          onResolveIssue={resolveIssue}
                          onAnnotate={(video, name) =>
                            annotateMedia(video.preview_image, name, video)
                          }
                          compilation={
                            compilation?.input === authoringInputKey(draft)
                              ? compilation.report
                              : null
                          }
                        />
                      ) : (
                        <AuthoringImageRun
                          key={saved.skill_id}
                          saved={saved}
                          selection={testImage}
                          onClearImage={() => setTestImage(null)}
                          onSelectImage={(image, name, origin) =>
                            setTestImage({
                              source: sceneImageReference(image, name),
                              media: image,
                              origin,
                            })
                          }
                          dirty={dirty}
                          busy={busy}
                          onBusy={setBusy}
                          onPrepare={prepareImageValidation}
                          onResolveIssue={resolveIssue}
                          onAnnotate={(image, name) =>
                            annotateMedia(image, name)
                          }
                          compilation={
                            compilation?.input === authoringInputKey(draft)
                              ? compilation.report
                              : null
                          }
                        />
                      )}
                    </>
                  ) : tab === "outputs" ? (
                    <AuthoringOutputs
                      document={draft}
                      catalog={catalog}
                      edit={edit}
                      focus={selected}
                      onRemove={setCanvasRemoval}
                    />
                  ) : null}
                </fieldset>
              </>
            ) : (
              <div className="authoring-empty">
                <h2>选择或创建技能</h2>
                <p>
                  请从技能库打开已有技能，或新建草稿。未读取配置时不显示其它案例。
                </p>
              </div>
            )}
          </section>
          <aside
            className="panel authoring-inspector linked-inspector"
            aria-label="编辑配置与待办"
            hidden={!inspectorOpen}
          >
            <header className="linked-inspector-header">
              <h2>
                {tab === "canvas" && canvasScope === "patterns"
                  ? "编辑分支编排"
                  : tab === "canvas" && canvasScope === "outputs"
                    ? "编辑判定与输出"
                    : selectedCondition
                      ? "编辑条件"
                      : selectedBranch
                        ? "编辑分支"
                        : "配置检查与待办"}
              </h2>
              <Button icon={XIcon} onClick={() => setInspectorOpen(false)}>
                关闭编辑面板
              </Button>
            </header>
            {tab !== "canvas" && (
              <p>
                当前编辑范围为
                {tab === "scene"
                  ? "场景标注"
                  : tab === "patterns"
                    ? "分支编排"
                    : tab === "image-run"
                      ? `真实${runMedia === "video" ? "视频" : "图片"}验证`
                      : "判定与输出"}
                ；参数在中间区域编辑，不套用此前条件的计时。
              </p>
            )}
            {draft && tab === "canvas" && canvasScope === "patterns" && (
              <AuthoringComposition
                document={draft}
                edit={edit}
                selected={selected}
                setSelected={setSelected}
                onRemove={setCanvasRemoval}
              />
            )}
            {draft && tab === "canvas" && canvasScope === "outputs" && (
              <AuthoringOutputs
                document={draft}
                catalog={catalog}
                edit={edit}
                focus={selected}
                onRemove={setCanvasRemoval}
              />
            )}
            <fieldset
              disabled={busy}
              hidden={tab !== "canvas" || canvasScope !== null}
            >
              {draft && (
                <label>
                  当前编辑对象
                  <select
                    value={selectedBranch || selectedCondition ? selected : ""}
                    onChange={(event) => selectItem(event.target.value)}
                  >
                    <option value="">请选择要修改的分支或条件</option>
                    {draft.branches.map((branch) => (
                      <optgroup key={branch.key} label={branch.name}>
                        <option value={branch.key}>分支 / {branch.name}</option>
                        {allAuthoringConditions([branch]).map((condition) => (
                          <option key={condition.key} value={condition.key}>
                            条件 / {condition.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
              )}
              {selectedBranch && draft && (
                <AuthoringBranchFields
                  selectedBranch={selectedBranch}
                  draft={draft}
                  selected={selected}
                  edit={edit}
                  setSelected={selectItem}
                  branchOutput={branchOutput}
                  outputKinds={outputKinds}
                  outputNames={outputNames}
                  onManageOutputs={() => {
                    setSelected(branchOutput?.key ?? "final");
                    setCanvasScope("outputs");
                  }}
                />
              )}
              {selectedCondition && (
                <>
                  <label>
                    条件名称
                    <input
                      value={selectedCondition.name}
                      onChange={(e) =>
                        changeCondition((c) => {
                          c.name = e.target.value;
                        })
                      }
                    />
                  </label>
                  <label className="authoring-choice">
                    <input
                      type="checkbox"
                      checked={selectedCondition.negated}
                      onChange={(e) =>
                        changeCondition((c) => {
                          c.negated = e.target.checked;
                        })
                      }
                    />
                    取反此条件结果
                  </label>
                  {selectedCondition.operator !== "ATOM" ? (
                    <>
                      <label>
                        这一步的作用
                        <select
                          value={selectedCondition.role ?? "predicate"}
                          onChange={(event) =>
                            changeCondition((condition) => {
                              condition.role = event.target.value as
                                "predicate" | "support";
                            })
                          }
                        >
                          <option value="predicate">参与分支判断</option>
                          <option value="support">仅提供输入</option>
                        </select>
                      </label>
                      <AuthoringGroupFields
                        condition={selectedCondition}
                        onChange={changeCondition}
                      />
                    </>
                  ) : (
                    <>
                      <label>
                        业务能力
                        <select
                          value={selectedCondition.capability_id ?? ""}
                          onChange={(e) => {
                            const next = catalog.find(
                              (c) => c.capability_id === e.target.value,
                            );
                            if (
                              JSON.stringify(selectedCondition.parameters) !==
                                "{}" &&
                              !window.confirm(
                                "切换能力将清空此条件的旧参数。是否继续？",
                              )
                            )
                              return;
                            changeCondition((c) => {
                              c.capability_id = e.target.value;
                              c.parameters = Object.fromEntries(
                                (next?.parameters ?? [])
                                  .filter((p) => p.default !== null)
                                  .map((p) => [
                                    p.parameter_id,
                                    structuredClone(p.default),
                                  ]),
                              );
                            });
                          }}
                        >
                          {!capability && selectedCondition.capability_id && (
                            <option value={selectedCondition.capability_id}>
                              原能力未注册（保留待修正）
                            </option>
                          )}
                          {catalog.map((c) => (
                            <option
                              value={c.capability_id}
                              key={c.capability_id}
                            >
                              {c.category} / {c.display_name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p>{capability?.description}</p>
                      <AuthoringParameters
                        capability={capability}
                        catalog={catalog}
                        selectedCondition={selectedCondition}
                        draft={draft}
                        changeCondition={changeCondition}
                      />
                    </>
                  )}
                </>
              )}
              {(selectedBranch || selectedCondition) && (
                <Button variant="danger" onClick={removeSelected}>
                  删除当前项目
                </Button>
              )}
              {draft && (selectedBranch || selectedCondition) && (
                <AuthoringTimeFields
                  ownerRef={`${selectedBranch ? "branch" : "condition"}:${selected}`}
                  name={selectedBranch?.name ?? selectedCondition!.name}
                  media={
                    selectedBranch?.media_type ??
                    draft.branches.find((b) =>
                      allAuthoringConditions([b]).some(
                        (c) => c.key === selected,
                      ),
                    )!.media_type
                  }
                  document={draft}
                  catalog={catalog}
                  time={selectedBranch?.time ?? selectedCondition?.time}
                  validity={
                    selectedBranch?.validity ?? selectedCondition?.validity
                  }
                  onTime={(time) =>
                    edit((d) => {
                      const b = d.branches.find((b) => b.key === selected);
                      if (b) b.time = time;
                      else
                        allAuthoringConditions(d.branches).find(
                          (c) => c.key === selected,
                        )!.time = time;
                    })
                  }
                  onValidity={(validity) =>
                    edit((d) => {
                      const b = d.branches.find((b) => b.key === selected);
                      if (b) b.validity = validity;
                      else
                        allAuthoringConditions(d.branches).find(
                          (c) => c.key === selected,
                        )!.validity = validity;
                    })
                  }
                />
              )}
              {draft && (
                <AuthoringTree
                  document={draft}
                  selected={selected}
                  onSelect={selectItem}
                  edit={edit}
                />
              )}
            </fieldset>
            {compilation && (
              <AuthoringCompileReport
                report={compilation.report}
                stale={compilation.input !== authoringInputKey(draft)}
              />
            )}
            <section aria-label="服务端配置问题">
              <h3>
                {validation
                  ? validation.draft_valid
                    ? "基础规则检查通过"
                    : `还需处理 ${validation.issues.length} 项`
                  : "当前输入尚未检查"}
              </h3>
              <p>
                可以先保存未完成草稿。基础检查不等于编译通过或模型识别正确；“编译检查”不会保存、应用或运行。
              </p>
              <ul>
                {validation?.issues.map((issue, i) => (
                  <li key={`${issue.code}:${i}`}>
                    <button onClick={() => resolveIssue(issue.target)}>
                      {issue.message}
                    </button>
                    <small>
                      {issue.scope === "integration"
                        ? "系统接入待完成："
                        : "配置需修改："}
                      {issue.action}
                    </small>
                  </li>
                ))}
              </ul>
            </section>
          </aside>
        </div>
      </main>
      {draft && canvasAdd && (
        <AuthoringCanvasAdd
          document={draft}
          catalog={catalog}
          initialBranch={canvasAdd.branch}
          edit={edit}
          onSelect={selectItem}
          onClose={() => setCanvasAdd(null)}
        />
      )}
      {draft && bindingResource && (
        <AuthoringResourceBinding
          document={draft}
          catalog={catalog}
          resourceKey={bindingResource}
          edit={edit}
          onSelect={(key) => {
            selectItem(key);
            setNotice(
              "区域或方向条件已添加到画布。请审核参数，并在“判定与输出”选择需要使用的结果。",
            );
          }}
          onClose={() => setBindingResource(null)}
        />
      )}
      {draft &&
        canvasRemoval &&
        (() => {
          const preview = previewAuthoringRemoval(draft, canvasRemoval);
          return (
            <Modal
              title="删除画布项目"
              onClose={() => setCanvasRemoval(null)}
              footer={
                <>
                  <Button onClick={() => setCanvasRemoval(null)}>取消</Button>
                  <Button
                    variant="danger"
                    disabled={busy || !!preview.blockers.length}
                    onClick={() => {
                      edit((d) => {
                        Object.assign(d, removeAuthoringNode(d, canvasRemoval));
                      });
                      setCanvasRemoval(null);
                      setSelected("");
                      setCanvasScope(null);
                      setInspectorOpen(false);
                    }}
                  >
                    确认删除
                  </Button>
                </>
              }
            >
              <h3>{preview.title}</h3>
              <ul>
                {preview.details.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
              {preview.blockers.length ? (
                <>
                  <p>以下项目仍依赖它，请先修改或断开这些来源：</p>
                  <ul>
                    {preview.blockers.map((blocker) => (
                      <li key={blocker}>{blocker}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>
                  删除仅修改当前草稿。保存前可撤销；已保存的运行记录不会被删除。
                </p>
              )}
            </Modal>
          );
        })()}
      {pending && (
        <Modal
          title="有未保存的输入"
          onClose={() => setPending(null)}
          footer={
            <>
              <Button onClick={() => setPending(null)} disabled={busy}>
                继续编辑
              </Button>
              <Button
                onClick={() => {
                  const next = pending;
                  setPending(null);
                  setNewName("");
                  next();
                }}
                disabled={busy}
              >
                放弃未保存修改并继续
              </Button>
              {draft && (
                <Button
                  variant="primary"
                  onClick={() => {
                    void save(pending);
                  }}
                  disabled={busy}
                >
                  保存草稿后继续
                </Button>
              )}
            </>
          }
        >
          <p>
            服务器仍保留上次保存内容。离开不会自动覆盖；保存冲突时当前输入保留，可先导出备份。
          </p>
        </Modal>
      )}
    </AppShell>
  );
}
