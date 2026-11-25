import { expect, test } from "@playwright/test";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test.describe("deterministic compile check (real isolated API)", () => {
  test.skip(
    process.env.VSF_AUTHORING_E2E !== "1",
    "Requires isolated6177 QA authoring API",
  );
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
  });

  test("compile current input, invalidate after edit, do not save or run", async ({
    page,
    request,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = new AuthoringPage(page);
    await ui.goto();
    const name = `QA编译-${crypto.randomUUID()}`;
    await ui.create(name);
    await ui.closeSettings();
    await ui.addTargets("chair,sofa");
    await ui.closeInspector();
    await page
      .getByRole("button", { name: "编辑分支：检测分支 1", exact: true })
      .click();
    await expect(
      page
        .getByRole("complementary", { name: "编辑配置与待办", exact: true })
        .getByRole("heading", { name: "编辑分支", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "添加本分支输出", exact: true })
      .click();
    await page
      .getByLabel("结果类型", { exact: false })
      .selectOption("entities");
    const compile = page.getByRole("button", {
      name: "编译检查（不运行）",
      exact: true,
    });
    await compile.click();
    const report = page.getByRole("region", {
      name: "原子编译检查结果",
      exact: true,
    });
    await expect(report.getByRole("heading")).toHaveText(
      "原子计划编译通过 · 尚未运行",
    );
    await expect(
      report.getByText("实际模型调用：0 次。", { exact: true }),
    ).toBeVisible();
    await expect(report.getByText(/计划内检测节点：1 个/)).toBeHidden();
    const rows = await (await request.get(`${qaAuthoring}/skills`)).json();
    const row = rows.find((r: any) => r.document.display_name === name);
    expect(row.revision).toBe(1);
    expect(row.document.branches).toEqual([]);
    await page.getByLabel("分支名称", { exact: true }).fill("修改后的分支");
    await expect(report.getByRole("heading")).toHaveText(
      "配置已改变，请重新编译检查",
    );
    await expect(
      report.getByText("查看原子步骤与输出映射", { exact: true }),
    ).toHaveCount(0);
    await compile.click();
    await expect(report.getByRole("heading")).toHaveText(
      "原子计划编译通过 · 尚未运行",
    );
    const explanation = report.getByText("检查说明与执行计划", { exact: true });
    if ((await explanation.locator("..").getAttribute("open")) === null)
      await explanation.click();
    await expect(report.getByText(/计划内检测节点：1 个/)).toBeVisible();
    await report.getByText("查看原子步骤与输出映射", { exact: true }).click();
    await expect(report.getByText(/objects.deduplicate@1.0/)).toBeVisible();
    await expect(report).toContainText("best_localization");
    await page.screenshot({
      path: testInfo.outputPath("compile-check.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 900, height: 1040 });
    await report.scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("compile-narrow.png"),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });

  test("blocked graph has no partial artifact and never changes stored input", async ({
    page,
  }) => {
    const ui = new AuthoringPage(page);
    await ui.goto();
    await ui.create(`QA编译缺项-${crypto.randomUUID()}`);
    await ui.closeSettings();
    await page
      .getByRole("button", { name: "编译检查（不运行）", exact: true })
      .click();
    const report = page.getByRole("region", {
      name: "原子编译检查结果",
      exact: true,
    });
    await expect(report.getByRole("heading")).toHaveText(
      "编译已阻断 · 草稿仍保留",
    );
    await expect(report).toContainText("尚未添加检测分支");
    await expect(
      report.getByText("查看原子步骤与输出映射", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText(
      "没有生成部分运行计划",
    );
  });
});
