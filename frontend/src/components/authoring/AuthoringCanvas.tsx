import { useEffect, useState } from "react";
import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useNodesState,
  type Node,
  type NodeProps,
  type Edge,
} from "@xyflow/react";
import type { AuthoringDraft } from "../../data/authoringApi";

function AuthoringNode({ data }: NodeProps) {
  return (
    <>
      <Handle type="target" position={Position.Top} />
      <button
        className="authoring-node-button nodrag"
        onClick={data.select as () => void}
      >
        {String(data.label)}
      </button>
      <Handle type="source" position={Position.Bottom} />
    </>
  );
}
const nodeTypes = { authoring: AuthoringNode };

export function AuthoringCanvas({
  document,
  selected,
  onSelect,
}: {
  document: AuthoringDraft;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  useEffect(() => {
    const next: Node[] = [],
      links: Edge[] = [];
    document.branches.forEach((branch, b) => {
      const x = b * 280 + 30;
      next.push({
        id: branch.key,
        ariaLabel: `分支：${branch.name}`,
        position: { x, y: 30 },
        data: {
          label: `${branch.name}\n${branch.logic === "AND" ? "全部条件满足" : branch.logic === "OR" ? "任一条件满足" : "至少指定项满足"}`,
        },
      });
      let row = 0;
      const draw = (
        items: typeof branch.conditions,
        parent: string,
        depth: number,
      ) =>
        items.forEach((c) => {
          const i = row++;
          next.push({
            id: c.key,
            ariaLabel: `条件：${c.name}`,
            position: { x: x + depth * 30, y: 130 + i * 115 },
            data: {
              label: `${c.name}\n${c.operator === "ATOM" ? "点击修改参数" : `${c.operator} 括号组 · ${c.children.length}项`}`,
            },
          });
          links.push({
            id: `${parent}-${c.key}`,
            source: c.key,
            target: parent,
            label: depth ? "括号内条件" : "条件组合",
            type: "smoothstep",
          });
          draw(c.children, c.key, depth + 1);
        });
      draw(branch.conditions, branch.key, 0);
    });
    next.forEach((n) => {
      n.type = "authoring";
      n.data.select = () => onSelect(n.id);
      n.selected = n.id === selected;
      n.style = {
        width: 220,
        whiteSpace: "pre-line",
        padding: 16,
        color: "#111b3d",
        borderColor: n.selected ? "#4f46e5" : "#cfd7e8",
        borderWidth: n.selected ? 2 : 1,
        borderStyle: "solid",
        borderRadius: 8,
        background: n.selected ? "#eef0ff" : "#ffffff",
        fontSize: 14,
      };
    });
    setNodes((old) =>
      next.map((n) => {
        const previous = old.find((p) => p.id === n.id);
        return {
          ...previous,
          ...n,
          position: previous?.position ?? n.position,
        };
      }),
    );
    setEdges(links);
  }, [document, selected, setNodes]);
  return (
    <section className="authoring-canvas" aria-label="服务端技能画布">
      {!document.branches.length && (
        <div className="authoring-empty">
          <h2>从一个检测分支开始</h2>
          <p>添加目标后，点击卡片修改参数。尚未配置的项目会在右侧说明。</p>
        </div>
      )}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => onSelect(node.id)}
        nodeTypes={nodeTypes}
        nodesConnectable={false}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.25 }}
        minZoom={0.3}
        maxZoom={1.5}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
      <small>
        连线表示条件组合，不表示发生顺序。拖动仅调整当前视图，布局暂不归档。
      </small>
    </section>
  );
}
