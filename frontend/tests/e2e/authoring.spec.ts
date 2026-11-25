import { test, expect } from "@playwright/test";
import { AuthoringPage } from "./AuthoringPage";
import { testOrigin } from "../testOrigin";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test.describe("real local draft API (opt-in)", () => {
  test.skip(
    process.env.VSF_AUTHORING_E2E !== "1",
    "Requires normal new6175 and separately started isolated6177 QA API",
  );
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
  });

  test("manual create → multi-target edit → save → fresh browser load → conflict", async ({
    page,
    context,
    request,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = new AuthoringPage(page);
    await ui.goto();
    const name = `QA手工技能-${crypto.randomUUID()}`;
    await ui.create(name);
    await ui.closeSettings();
    const canvas = page.getByRole("region", {
      name: "服务端技能画布",
      exact: true,
    });
    await expect(
      canvas.getByText("还没有配置分支", { exact: true }),
    ).toBeVisible();
    await ui.addTargets("sofa,chair");
    await ui.closeInspector();
    await canvas
      .getByRole("button", { name: "编辑分支：检测分支 1", exact: true })
      .click();
    await page.getByRole("button", { name: "添加本分支输出", exact: true }).click();
    await page
      .getByLabel("结果类型", { exact: false })
      .selectOption("entities");
    await ui.save();
    await expect(
      page.getByText("基础规则检查通过", { exact: true }),
    ).toBeVisible();
    const rows = await (await request.get(`${qaAuthoring}/skills`)).json();
    const row = rows.find((r: any) => r.document.display_name === name);
    expect(row.document.branches[0].conditions[0].parameters.targets).toEqual([
      "sofa",
      "chair",
    ]);
    expect(row.validation.can_run).toBe(false);
    await testInfo.attach("canvas-after-save", {
      body: JSON.stringify(
        await page.locator(".react-flow__node").evaluateAll((elements) =>
          elements.map((element) => ({
            text: element.textContent,
            style: element.getAttribute("style"),
            rect: element.getBoundingClientRect().toJSON(),
          })),
        ),
      ),
      contentType: "application/json",
    });
    await page
      .getByRole("region", { name: "服务端技能画布", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      canvas.getByRole("article", { name: "分支：检测分支 1", exact: true }),
    ).toBeInViewport();
    expect(await page.evaluate(() => Object.keys(localStorage))).not.toContain(
      row.skill_id,
    );
    await page.screenshot({
      path: testInfo.outputPath("server-draft-desktop.png"),
      fullPage: true,
    });
    // New isolated browser context with no localStorage: load the server snapshot.
    const fresh = await context.browser()!.newContext({
      baseURL: testOrigin,
      viewport: { width: 1513, height: 1040 },
      deviceScaleFactor: 1,
    });
    try {
      await isolateAuthoring(fresh);
      const second = await fresh.newPage();
      const other = new AuthoringPage(second);
      await other.goto();
      await second
        .getByRole("article", { name: `技能：${name}`, exact: true })
        .getByRole("button", { name: "打开编辑", exact: true })
        .click();
      await expect(second).toHaveURL(
        new RegExp(`/skills/${row.skill_id}/editor$`),
      );
      await other.openSettings();
      await expect(second.getByLabel("技能名称", { exact: true })).toHaveValue(
        name,
      );
      await second.getByLabel("说明（可留空）").fill("另一窗口已保存");
      await other.save();
    } finally {
      await fresh.close();
    }
    await ui.openSettings();
    await page.getByLabel("说明（可留空）").fill("当前窗口不能丢");
    await page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText("服务器已有新版本");
    await expect(page.getByLabel("说明（可留空）")).toHaveValue(
      "当前窗口不能丢",
    );
    await page.getByText("撤销、备份和重新加载", { exact: true }).click();
    await page
      .getByRole("button", { name: "重新加载服务器", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(page.getByLabel("说明（可留空）")).toHaveValue(
      "当前窗口不能丢",
    );
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "导出当前输入备份", exact: true })
      .click();
    const download = await downloadPromise;
    await download.saveAs(testInfo.outputPath("unsaved-backup.json"));
    await page.setViewportSize({ width: 760, height: 1040 });
    await page.screenshot({
      path: testInfo.outputPath("server-draft-narrow.png"),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });

  test("connection failure never invents saved skills or acknowledges an unsuccessful explicit create", async ({
    page,
  }) => {
    await page.route("**/api/authoring/**", (route) => route.abort());
    await new AuthoringPage(page).goto();
    await expect(page.getByRole("alert")).toContainText("技能库暂时无法读取");
    await expect(page.getByRole("article", { name: /^技能：/ })).toHaveCount(0);
    await page.getByRole("button", { name: "新建技能", exact: true }).click();
    await page.getByRole("button", { name: "空白创建", exact: true }).click();
    await page
      .getByLabel("技能名称", { exact: true })
      .fill("断开时必须保留的输入");
    await page
      .getByRole("button", { name: "新建并进入编辑器", exact: true })
      .click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(/\/skills\/new$/);
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      "断开时必须保留的输入",
    );
    await expect(
      page.getByRole("button", { name: "保存草稿到服务器", exact: true }),
    ).toHaveCount(0);
  });

  test("fixture query is ignored in ordinary entry and cannot restore the standalone workspace", async ({
    page,
  }) => {
    let calls = 0;
    await page.route("**/api/authoring/**", (route) => {
      calls++;
      return route.fulfill({ json: [] });
    });
    await page.goto("/server-skills?fixture=04");
    await expect(
      page.getByRole("heading", { name: "我的视觉技能", exact: true }),
    ).toBeVisible();
    await expect.poll(() => calls).toBeGreaterThan(0);
    await expect(
      page.getByRole("button", { name: "新建空白技能", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "演示比较状态不访问服务器" }),
    ).toHaveCount(0);
  });
});
