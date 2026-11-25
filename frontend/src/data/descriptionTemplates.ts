import type { ExampleInput } from "./authoringExamples";

/** Description-only starting points; no execution graphs, simulated state or cache access. */
export const descriptionTemplates = [
  {
    id: "template:regional-alert",
    name: "区域联合告警",
    instruction:
      "区域1有穿红色上衣、灰色裤子的人，区域2有至少2个人，则发出区域告警事件。",
    media: "image",
  },
  {
    id: "template:sequence-demo",
    name: "顺序与并行组合",
    instruction: "（分支A → 分支B）AND 分支C，触发组合事件。",
    media: "video",
  },
  {
    id: "template:furniture",
    name: "黄色沙发与白色椅子",
    instruction: "检测画面中是否同时出现黄色沙发和白色椅子。",
    media: "image",
  },
  {
    id: "template:lane-traffic",
    name: "多车道拥堵",
    instruction: "检测道路画面中的车道拥堵情况。",
    media: "image",
  },
  {
    id: "template:road-debris",
    name: "道路抛洒物",
    instruction: "检测道路上的抛洒物，支持图片或视频。",
    media: "both",
  },
  {
    id: "template:bridge-damage",
    name: "桥梁病害",
    instruction: "识别桥梁结构表面的常见病害问题。",
    media: "image",
  },
] satisfies Omit<ExampleInput, "sourceSha256">[];

export async function descriptionTemplate(id: string): Promise<ExampleInput> {
  const row = descriptionTemplates.find((t) => t.id === id);
  if (!row) throw Error("未找到这个任务示例，请从案例目录重新选择。");
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(row)),
  );
  return {
    ...row,
    sourceSha256: Array.from(new Uint8Array(hash), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join(""),
  };
}
