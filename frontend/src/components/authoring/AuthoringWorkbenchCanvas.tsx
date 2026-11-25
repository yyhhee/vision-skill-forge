import {
  workbenchNodeTypes,
  type WorkbenchNode,
} from "./AuthoringWorkbenchNode";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  ReactFlow,
  applyNodeChanges,
  useNodesState,
  type Edge,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import {
  TargetIcon,
  PlusIcon,
  ArrowUUpLeftIcon,
  ArrowUUpRightIcon,
} from "@phosphor-icons/react";
import type {
  AuthoringCapability,
  AuthoringDraft,
} from "../../data/authoringApi";
import {
  connectionSources,
  connectionTargets,
  validateConnection,
  connectAuthoring,
} from "../../data/authoringConnections";
import type { AuthoringRemovalTarget } from "../../data/authoringRemoval";
import { AuthoringCanvasConnections } from "./AuthoringCanvasConnections";
import { AuthoringConnectionEdge } from "./AuthoringConnectionEdge";
import { AuthoringMediaInputEdge } from "./AuthoringMediaInputEdge";
import { AuthoringResourceInputEdge } from "./AuthoringResourceInputEdge";
import { assignWorkbenchWireLanes } from "../../data/authoringEdgeRouting";
import { Button } from "../ui";
import {
  layoutWorkbenchRows,
  projectAuthoringWorkbench,
  type WorkbenchCard,
  type WorkbenchReference,
  type WorkbenchScope,
} from "../../data/authoringWorkbenchProjection";
import "@xyflow/react/dist/style.css";
import "../../styles/authoring-workbench-canvas.css";

export type AuthoringWorkbenchCanvasProps = {
  document: AuthoringDraft;
  viewKey?: string;
  selected: string;
  onSelect: (id: string) => void;
  onScope?: (kind: WorkbenchScope, id: string) => void;
  onSelectResource?: (id: string) => void;
  catalog?: AuthoringCapability[];
  edit?: (change: (draft: AuthoringDraft) => void) => void;
  onAddBranch?: () => void;
  onAddCondition?: (branchKey?: string) => void;
  onAddOutput?: () => void;
  onAddFinal?: () => void;
  onRemove?: (target: AuthoringRemovalTarget) => void;
  disabled?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
};

const edgeTypes = {
  connection: AuthoringConnectionEdge,
  mediaInput: AuthoringMediaInputEdge,
  resourceInput: AuthoringResourceInputEdge,
};
const nativeViewport = { x: 56, y: 24, zoom: 1 };

/** Interactive projection only: choosing opens existing editors; dragging never edits the AST. */
export function AuthoringWorkbenchCanvas({
  document,
  viewKey,
  selected,
  onSelect,
  onScope,
  onSelectResource,
  catalog = [],
  edit,
  onAddBranch,
  onAddCondition,
  onAddOutput,
  onAddFinal,
  onRemove,
  disabled = false,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
}: AuthoringWorkbenchCanvasProps) {
  const [includeUnusedEmptyResources, setIncludeUnusedEmptyResources] =
    useState(false);
  const projection = useMemo(
    () =>
      projectAuthoringWorkbench(document, {
        includeMediaInput: true,
        includeUnusedEmptyResources,
      }),
    [document, includeUnusedEmptyResources],
  );
  const [nodes, setNodes] = useNodesState<WorkbenchNode>([]);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [connectionMessage, setConnectionMessage] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [tracedEdgeId, setTracedEdgeId] = useState("");
  const [hoveredEdgeId, setHoveredEdgeId] = useState("");
  const sources = useMemo(
    () => connectionSources(document, catalog),
    [document, catalog],
  );
  const targets = useMemo(
    () => connectionTargets(document, catalog),
    [document, catalog],
  );
  const connectionIssues = targets.flatMap((target) =>
    target.currentSources
      .map((ref) => ({
        target,
        message: validateConnection(document, catalog, target.id, ref),
      }))
      .filter((entry) => entry.message),
  );
  const editable = !!edit && !disabled;
  const applyConnection = (make: () => AuthoringDraft, message: string) => {
    if (!editable) return;
    try {
      const next = make();
      edit!((draft) => Object.assign(draft, next));
      setConnectionError("");
      setConnectionMessage(message);
    } catch (error) {
      setConnectionMessage("");
      setConnectionError((error as Error).message);
    }
  };
  const openPort = (id: string) => {
    setTargetId(id);
    setConnectionOpen(true);
    setConnectionError("");
    setConnectionMessage("");
  };
  const dragged = useRef(new Set<string>());
  const connectionGesture = useRef(false);
  const instance = useRef<ReactFlowInstance<WorkbenchNode, Edge> | null>(null);
  const chooseReference = (ref: WorkbenchReference) => {
    if (ref.missing || !ref.key) return;
    if (ref.kind === "resource") (onSelectResource ?? onSelect)(ref.key);
    else if (ref.kind === "pattern" && onScope) onScope("patterns", ref.key);
    else if (ref.kind === "final" && onScope) onScope("final", "final:primary");
    else onSelect(ref.key);
  };
  const choose = (card: WorkbenchCard) => {
    if (card.kind === "media" && onScope) onScope("scene", card.key);
    else if (card.kind === "pattern" && onScope) onScope("patterns", card.key);
    else if (card.kind === "output" && onScope) onScope("outputs", card.key);
    else if (card.kind === "final" && onScope) onScope("final", card.key);
    else if (card.kind === "resource") (onSelectResource ?? onSelect)(card.key);
    else onSelect(card.key);
  };
  useEffect(() => {
    setNodes((previous) =>
      projection.cards.map((card) => ({
        ...previous.find((n) => n.id === card.id),
        id: card.id,
        type: "workbench",
        ariaLabel: `${card.kind === "branch" ? "分支" : card.subtitle}：${card.name}`,
        position:
          previous.find((n) => n.id === card.id)?.position ?? card.position,
        style: { width: card.width },
        dragHandle: ".aw-card-heading",
        data: {
          card,
          selected,
          choose,
          chooseCondition: onSelect,
          chooseReference,
          sources,
          targets,
          editable,
          choosePort: openPort,
          addCondition: onAddCondition,
          remove: onRemove,
        },
      })),
    );
  }, [
    projection,
    selected,
    onSelect,
    onScope,
    onSelectResource,
    setNodes,
    sources,
    targets,
    editable,
    onAddCondition,
    onRemove,
  ]);
  const cardFor = (ref: string) =>
    ref.startsWith("output:")
      ? ref
      : projection.sources.find((entry) => entry.ref === ref)?.cardId;
  const editableLinks = targets.flatMap((target) =>
    target.currentSources.flatMap((ref) => {
      const source = cardFor(ref),
        destination = cardFor(target.ownerRef);
      return source && destination
        ? [
            {
              id: `wire:${target.id}:${ref}`,
              source,
              target: destination,
              sourceHandle: ref,
              targetHandle: target.id,
              label: target.name.split(" / ").slice(1).join(" / "),
              data: { targetId: target.id, sourceRef: ref },
            },
          ]
        : [];
    }),
  );
  const bounds = (id: string) => {
    const node = nodes.find((item) => item.id === id);
    const card = projection.cards.find((item) => item.id === id);
    return {
      x: node?.position.x ?? card?.position.x ?? 0,
      y: node?.position.y ?? card?.position.y ?? 0,
      height: node?.measured?.height ?? card?.estimatedHeight ?? 0,
    };
  };
  const wireLanes = assignWorkbenchWireLanes(
    editableLinks.map((link) => {
      const source = bounds(link.source),
        target = bounds(link.target);
      return {
        id: link.id,
        rail: Math.min(source.x, target.x),
        start: Math.min(source.y, target.y),
        end: Math.max(source.y + source.height, target.y + target.height),
      };
    }),
  );
  const edges = useMemo<Edge[]>(
    () =>
      [
        ...projection.links.filter(
          (link) =>
            !editableLinks.some(
              (wire) =>
                wire.source === link.source && wire.target === link.target,
            ) ||
            link.kind === "sequence" ||
            link.kind === "membership",
        ),
        ...editableLinks.map((link) => ({ ...link, kind: "source" as const })),
      ].map((link) => {
        const wire = editableLinks.find((entry) => entry.id === link.id);
        const mediaInput = link.source === "media:input";
        const resourceInput = !wire && link.source.startsWith("resource:");
        const sourceName = wire
          ? (sources.find((entry) => entry.ref === wire.data.sourceRef)?.name ??
            "来源")
          : (projection.cards.find((card) => card.id === link.source)?.name ??
            "来源");
        const targetName = wire
          ? (targets.find((entry) => entry.id === wire.data.targetId)?.name ??
            "输入")
          : (projection.cards.find((card) => card.id === link.target)?.name ??
            "输入");
        return {
          ...link,
          type: wire
            ? "connection"
            : mediaInput
              ? "mediaInput"
              : resourceInput
                ? "resourceInput"
                : "smoothstep",
          zIndex: wire ? 2 : 0,
          ...(link.kind === "sequence"
            ? { sourceHandle: "sequence-out", targetHandle: "sequence-in" }
            : {}),
          animated: false,
          focusable: true,
          interactionWidth: 22,
          data: {
            ...wire?.data,
            sourceName,
            targetName,
            traceLabel: `${sourceName} → ${targetName}`,
            routeLane: wireLanes[link.id]?.lane ?? 0,
            routeLanes: wireLanes[link.id]?.lanes ?? 1,
          },
          ariaLabel: wire
            ? `编辑连接：${sources.find((entry) => entry.ref === wire.data.sourceRef)?.name ?? "来源"} → ${targets.find((entry) => entry.id === wire.data.targetId)?.name ?? "输入"}`
            : `${link.label}（由配置生成）`,
          style: {
            stroke: mediaInput
              ? "#0f9994"
              : link.kind === "source"
                ? "#7b8eac"
                : "#5b4bff",
            strokeWidth: 2,
            ...(mediaInput
              ? { strokeDasharray: "2 4" }
              : resourceInput
                ? { strokeDasharray: "5 3" }
                : link.kind === "sequence"
                  ? { strokeDasharray: "6 4" }
                  : {}),
          },
          labelStyle: {
            fill: mediaInput ? "#0d7d79" : "#465676",
            fontSize: 14,
          },
          labelBgStyle: { fill: "#f6faff", fillOpacity: 0.95 },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: mediaInput
              ? "#0f9994"
              : link.kind === "source"
                ? "#7b8eac"
                : "#5b4bff",
            width: 14,
            height: 14,
          },
        };
      }),
    [projection, sources, targets, nodes],
  );
  const tracedEdge = edges.find(
    (edge) => edge.id === (hoveredEdgeId || tracedEdgeId),
  );
  const tracedEdges = edges.map((edge) => ({
    ...edge,
    className: tracedEdge
      ? edge.id === tracedEdge.id
        ? "aw-traced-edge"
        : "aw-muted-edge"
      : undefined,
    data: { ...edge.data, traceActive: edge.id === tracedEdge?.id },
    // Keep the SVG layer stable on hover: moving an edge between React Flow's
    // z-index portals can trigger leave/enter and trace its neighbour instead.
    zIndex: edge.zIndex,
    style: {
      ...edge.style,
      ...(tracedEdge
        ? edge.id === tracedEdge.id
          ? { stroke: "#5b4bff", strokeWidth: 3.5, opacity: 1 }
          : { opacity: 0.2 }
        : {}),
    },
  }));
  const tracedNodes = nodes.map((node) => ({
    ...node,
    className: tracedEdge
      ? node.id === tracedEdge.source && node.id === tracedEdge.target
        ? "aw-trace-both"
        : node.id === tracedEdge.source
          ? "aw-trace-source"
          : node.id === tracedEdge.target
            ? "aw-trace-target"
            : "aw-trace-unrelated"
      : undefined,
  }));
  useEffect(() => {
    if (tracedEdgeId && !edges.some((edge) => edge.id === tracedEdgeId))
      setTracedEdgeId("");
    if (hoveredEdgeId && !edges.some((edge) => edge.id === hoveredEdgeId))
      setHoveredEdgeId("");
  }, [edges, tracedEdgeId, hoveredEdgeId]);
  const resetView = () => {
    dragged.current.clear();
    setNodes((old) => {
      const heights = Object.fromEntries(
        old.map((node) => [node.id, node.measured?.height ?? 0]),
      );
      const positions = layoutWorkbenchRows(projection.cards, heights);
      return old.map((node) => ({
        ...node,
        position: positions[node.id] ?? node.position,
      }));
    });
    void instance.current?.setViewport(nativeViewport);
  };
  const resetCurrentView = useRef(resetView);
  resetCurrentView.current = resetView;
  useEffect(() => {
    // A view switch is navigation, not a request to keep a previously panned or
    // fitted camera. Ordinary condition edits must keep their current viewport.
    if (viewKey !== undefined) resetCurrentView.current();
  }, [viewKey]);
  const onNodesChange = (changes: NodeChange<WorkbenchNode>[]) => {
    changes.forEach((change) => {
      if (change.type === "position" && change.dragging)
        dragged.current.add(change.id);
    });
    setNodes((old) => {
      const next = applyNodeChanges(changes, old);
      if (!changes.some((change) => change.type === "dimensions")) return next;
      const heights = Object.fromEntries(
        next.map((node) => [node.id, node.measured?.height ?? 0]),
      );
      const positions = layoutWorkbenchRows(projection.cards, heights);
      return next.map((node) =>
        dragged.current.has(node.id)
          ? node
          : { ...node, position: positions[node.id] ?? node.position },
      );
    });
  };
  return (
    <section
      className="authoring-workbench-canvas"
      aria-label="规则画布"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setTracedEdgeId("");
          setHoveredEdgeId("");
        }
      }}
      onPointerDownCapture={(event) => {
        if (!(event.target as Element).closest(".react-flow__handle"))
          connectionGesture.current = false;
      }}
    >
      {(edit || projection.unusedEmptyResourceCount > 0) && (
        <div className="aw-edit-toolbar" aria-label="画布编辑工具">
          {edit && (
            <>
              <Button
                icon={PlusIcon}
                disabled={!editable}
                onClick={onAddBranch}
              >
                添加分支
              </Button>
              <Button
                disabled={!editable || !document.branches.length}
                onClick={() => onAddCondition?.()}
              >
                添加条件
              </Button>
              <Button
                disabled={!editable || !sources.length}
                onClick={onAddOutput}
              >
                添加输出
              </Button>
              <Button
                disabled={!editable || !document.branches.length}
                onClick={onAddFinal}
              >
                添加判定
              </Button>
              <Button
                disabled={!editable}
                aria-pressed={connectionOpen}
                onClick={() => setConnectionOpen((open) => !open)}
              >
                连接节点
              </Button>
              <Button
                icon={ArrowUUpLeftIcon}
                title="撤销上一次草稿修改"
                aria-label="撤销画布修改"
                disabled={!editable || !canUndo}
                onClick={onUndo}
              />
              <Button
                icon={ArrowUUpRightIcon}
                title="重做草稿修改"
                aria-label="重做画布修改"
                disabled={!editable || !canRedo}
                onClick={onRedo}
              />
            </>
          )}
          {projection.unusedEmptyResourceCount > 0 && (
            <label className="aw-empty-resource-toggle">
              <input
                type="checkbox"
                checked={includeUnusedEmptyResources}
                onChange={(event) =>
                  setIncludeUnusedEmptyResources(event.target.checked)
                }
              />
              显示未使用的空标注（{projection.unusedEmptyResourceCount}）
            </label>
          )}
        </div>
      )}
      {connectionError && (
        <p className="aw-connection-error" role="alert">
          {connectionError}
        </p>
      )}
      {connectionMessage && (
        <p className="aw-connection-message" role="status">
          {connectionMessage}
        </p>
      )}
      {!!connectionIssues.length && (
        <details className="aw-projection-issues">
          <summary>{connectionIssues.length} 条连接需要修改</summary>
          <ul>
            {connectionIssues.map((issue, index) => (
              <li key={`${issue.target.id}:${index}`}>
                <button type="button" onClick={() => openPort(issue.target.id)}>
                  {issue.target.name}：{issue.message}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {connectionOpen && (
        <fieldset disabled={!editable}>
          <AuthoringCanvasConnections
            document={document}
            catalog={catalog}
            targetId={targetId}
            onTarget={setTargetId}
            apply={applyConnection}
            onClose={() => setConnectionOpen(false)}
          />
        </fieldset>
      )}
      {!!projection.links.length && (
        <div className="aw-edge-legend" aria-label="画布连线说明">
          <span>
            <i className="aw-media-line" aria-hidden="true" />
            同一画面
          </span>
          <span>
            <i aria-hidden="true" />
            结果来源
          </span>
          <span>
            <i className="aw-resource-line" aria-hidden="true" />
            区域／方向引用
          </span>
          <span>
            <i className="aw-sequence-line" aria-hidden="true" />
            先后发生
          </span>
          <small>卡片上下位置不代表发生顺序</small>
        </div>
      )}
      {!!edges.length && (
        <div className="aw-trace-toolbar" aria-label="追踪画布连接">
          <label>
            追踪连接
            <select
              aria-label="追踪哪条连接"
              value={tracedEdgeId}
              onChange={(event) => {
                setTracedEdgeId(event.target.value);
                setHoveredEdgeId("");
              }}
            >
              <option value="">选择连线，查看从哪里连到哪里</option>
              {edges.map((edge) => (
                <option key={edge.id} value={edge.id}>
                  {String(edge.data?.traceLabel)}
                </option>
              ))}
            </select>
          </label>
          {/* Reserve the same space before hover, so the canvas never moves
              away from the pointer when a connection receives its highlight. */}
          <div className="aw-trace-details">
            <span
              className="aw-trace-description"
              role="status"
              title={String(tracedEdge?.data?.traceLabel ?? "")}
            >
              {tracedEdge
                ? String(tracedEdge.data?.traceLabel)
                : "悬停连线或从上方选择，可查看来源与目标。"}
            </span>
            <div className="aw-trace-actions">
              <button
                type="button"
                disabled={!tracedEdge}
                onClick={() =>
                  tracedEdge &&
                  void instance.current?.fitView({
                    nodes: [{ id: tracedEdge.source }],
                    minZoom: 0.5,
                    maxZoom: 1,
                    padding: 0.12,
                  })
                }
              >
                定位来源
              </button>
              <button
                type="button"
                disabled={!tracedEdge}
                onClick={() =>
                  tracedEdge &&
                  void instance.current?.fitView({
                    nodes: [{ id: tracedEdge.target }],
                    minZoom: 0.5,
                    maxZoom: 1,
                    padding: 0.12,
                  })
                }
              >
                定位目标
              </button>
              {edit && (
                <button
                  type="button"
                  disabled={
                    !editable || typeof tracedEdge?.data?.targetId !== "string"
                  }
                  onClick={() =>
                    tracedEdge && openPort(String(tracedEdge.data?.targetId))
                  }
                >
                  修改这条连接
                </button>
              )}
              <button
                type="button"
                disabled={!tracedEdge}
                onClick={() => {
                  setTracedEdgeId("");
                  setHoveredEdgeId("");
                }}
              >
                清除追踪
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="aw-flow" data-testid="authoring-workbench-flow">
        {!document.branches.length && (
          <div className="aw-empty">
            <TargetIcon size={36} aria-hidden="true" />
            <strong>还没有配置分支</strong>
            <span>添加分支和条件后，实际规则会显示在这里。</span>
            {onAddBranch && (
              <Button disabled={!editable} onClick={onAddBranch}>
                创建第一个分支
              </Button>
            )}
          </div>
        )}
        <ReactFlow<WorkbenchNode, Edge>
          nodes={tracedNodes}
          edges={tracedEdges}
          nodeTypes={workbenchNodeTypes}
          edgeTypes={edgeTypes}
          onInit={(flow) => {
            instance.current = flow;
          }}
          onNodesChange={onNodesChange}
          onConnectStart={() => {
            connectionGesture.current = true;
          }}
          onConnect={(connection) => {
            if (!connection.targetHandle || !connection.sourceHandle) return;
            applyConnection(
              () =>
                connectAuthoring(
                  document,
                  catalog,
                  connection.targetHandle!,
                  connection.sourceHandle!,
                ),
              "连接已更新，尚未保存。",
            );
          }}
          isValidConnection={(connection) =>
            !!connection.targetHandle &&
            !!connection.sourceHandle &&
            !validateConnection(
              document,
              catalog,
              connection.targetHandle,
              connection.sourceHandle,
            )
          }
          onConnectEnd={(_event, state) => {
            if (state.isValid || !state.fromHandle || !state.toHandle) return;
            const from =
              state.fromHandle.type === "source"
                ? state.fromHandle
                : state.toHandle;
            const to =
              state.fromHandle.type === "target"
                ? state.fromHandle
                : state.toHandle;
            const message = validateConnection(
              document,
              catalog,
              to.id ?? "",
              from.id ?? "",
            );
            if (message) setConnectionError(message);
          }}
          onEdgeClick={(_event, edge) => {
            setTracedEdgeId(edge.id);
            setHoveredEdgeId("");
            const target = edge.data?.targetId;
            if (typeof target === "string") openPort(target);
            else {
              setConnectionError("");
              setConnectionMessage(
                "这条线表示画面、场景资源或编排依赖，请点击对应节点修改。",
              );
            }
          }}
          onEdgeMouseEnter={(_event, edge) => setHoveredEdgeId(edge.id)}
          onEdgeMouseLeave={() => setHoveredEdgeId("")}
          onPaneClick={() => {
            setTracedEdgeId("");
            setHoveredEdgeId("");
          }}
          onNodeClick={(event, node) => {
            if (connectionGesture.current) return;
            if (
              !(event.target as Element).closest(
                "button,input,select,textarea,summary,a,.react-flow__handle,.aw-ports",
              )
            )
              choose(node.data.card);
          }}
          defaultViewport={nativeViewport}
          minZoom={0.35}
          maxZoom={1.6}
          nodesConnectable={editable}
          edgesReconnectable={false}
          deleteKeyCode={null}
          fitViewOptions={{ minZoom: 0.35, maxZoom: 1, padding: 0.08 }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={15}
            size={1.3}
            color="#d0e5f6"
          />
          <Controls
            showInteractive={false}
            position="bottom-right"
            fitViewOptions={{ minZoom: 0.35, maxZoom: 1, padding: 0.08 }}
          />
        </ReactFlow>
      </div>
      <footer className="aw-view-note">
        <div>
          <strong className="aw-content-count" aria-label="画布内容统计">
            共{document.branches.length}个分支 · {document.patterns.length}
            个编排组 · {document.results.length}个输出
          </strong>
          <span>
            拖动“结果”端口到输入建立连接；点击连线可修改或断开。可用“追踪连接”查看起终点，Esc清除。拖动卡片只调整视图布局，规则修改需保存。
          </span>
        </div>
        <div className="aw-view-actions">
          <button
            type="button"
            onClick={() => {
              void instance.current?.fitView({
                minZoom: 0.35,
                maxZoom: 1,
                padding: 0.08,
              });
            }}
          >
            查看全图
          </button>
          <button type="button" onClick={resetView}>
            重置视图布局
          </button>
        </div>
      </footer>
      {!!projection.issues.length && (
        <details className="aw-projection-issues">
          <summary>有{projection.issues.length}项引用需要检查</summary>
          <ul>
            {projection.issues.map((issue, index) => (
              <li key={index}>{issue.message}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
