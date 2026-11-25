import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AuthoringCompileReport } from "../../src/components/authoring/AuthoringCompileReport";
import type { AuthoringCompilation } from "../../src/data/authoringApi";

const report: AuthoringCompilation = {
  status: "compiled",
  document_hash: "hash",
  compiler_version: "test",
  can_run: false,
  models_called: false,
  issues: [],
  boundary: "未运行",
  artifact: {
    plan_hash: "plan",
    registry_hash: "registry",
    source_nodes: {},
    node_sources: {},
    output_bindings: [],
    spec: {
      nodes: [{ id: "n", op: "rex.ground@1.1", inputs: {}, params: {} }],
    },
  },
};
describe("compile status boundary", () => {
  afterEach(cleanup);
  it("never equates a compiled graph with running or model calls", () => {
    render(<AuthoringCompileReport report={report} stale={false} />);
    expect(screen.getByText("原子计划编译通过 · 尚未运行")).toBeTruthy();
    expect(screen.getByText(/实际模型调用：0 次/)).toBeTruthy();
  });
  it("hides the old artifact when any editing invalidates it", () => {
    render(<AuthoringCompileReport report={report} stale />);
    expect(screen.getByText("配置已改变，请重新编译检查")).toBeTruthy();
    expect(screen.queryByText(/计划内检测节点/)).toBeNull();
    expect(screen.queryByText("查看原子步骤与输出映射")).toBeNull();
  });
  it("keeps actionable issues visible and technical capability details collapsed", () => {
    render(
      <AuthoringCompileReport
        report={{
          ...report,
          status: "blocked",
          artifact: null,
          supported_features: ["track identity"],
          issues: [
            {
              code: "missing_region",
              message: "道路区域尚未绘制",
              action: "去画面与区域绘制",
              scope: "configuration",
              blocking: true,
            },
          ] as AuthoringCompilation["issues"],
        }}
        stale={false}
      />,
    );
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("去画面与区域绘制");
    expect(screen.getByText(/本次编译器接入/)).not.toBeVisible();
    expect(
      screen.getByText("检查说明与执行计划").closest("details"),
    ).not.toHaveAttribute("open");
  });
});
