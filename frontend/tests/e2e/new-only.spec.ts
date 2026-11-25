import { expect, test, type Page } from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { testOrigin } from "../testOrigin";

const archives = {
  "vsf-frontend-workspace-v1": "preserve-damaged-workspace-bytes",
  "vsf-frontend-run-v1": "preserve-damaged-run-bytes",
  "vsf-frontend-models-v1": "preserve-damaged-model-bytes",
  "vsf-frontend-capabilities-v1": "preserve-damaged-capability-bytes",
};

class NewOnlyPage {
  constructor(readonly page: Page) {}

  async open(path: string, heading: string) {
    await this.page.goto(path);
    await expect(
      this.page.getByRole("heading", { name: heading, exact: true, level: 1 }),
    ).toBeVisible();
    await this.noPrototypeControls();
  }

  async noPrototypeControls() {
    await expect(
      this.page.getByRole("button", {
        name: /查看和导出旧前端资料|查看完整旧配置|根据旧描述新建|查看原执行包|查看原编辑文档|返回本地演示/,
      }),
    ).toHaveCount(0);
    await expect(
      this.page.getByText("前端旧资料与本机技能（原配置保留）", {
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      this.page.getByText("前端演示 · 模拟数据 · 未连接后端", { exact: true }),
    ).toHaveCount(0);
    await expect(
      this.page.getByText("旧版本资料与尚未接通的管理功能", { exact: true }),
    ).toHaveCount(0);
  }
}

test.describe("new-only ordinary entry", () => {
  test.skip(
    process.env.VSF_NEW_ONLY_E2E !== "1",
    "Normal new frontend6175 and isolated read/write API6177 only",
  );
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
    for (const endpoint of ["generate", "image-runs", "video-runs"])
      await context.route(`**/api/authoring/${endpoint}`, (route) =>
        route.request().method() === "POST"
          ? route.abort("blockedbyclient")
          : route.fallback(),
      );
    await context.addInitScript(
      ({ raw, origin }) => {
        if (location.origin !== origin) return;
        for (const [key, value] of Object.entries(raw))
          if (localStorage.getItem(key) === null)
            localStorage.setItem(key, value);
      },
      { raw: archives, origin: testOrigin },
    );
  });
  test.afterEach(async ({ context }) =>
    context.unrouteAll({ behavior: "wait" }),
  );

  test("sidebar reads actual service configuration, capability registry and real history without any mutation", async ({
    page,
    request,
  }, info) => {
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/authoring/") && r.method() !== "GET")
        writes.push(r.url());
    });
    const ui = new NewOnlyPage(page);
    await ui.open("/skills", "我的视觉技能");
    const nav = page.getByRole("navigation", { name: "主导航", exact: true });
    await nav.getByRole("button", { name: "模型接入", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "模型服务", exact: true, level: 1 }),
    ).toBeVisible();
    const planner = await (
      await request.get(`${qaAuthoring}/generation-model`)
    ).json();
    const vision = await (await request.get(`${qaAuthoring}/vision`)).json();
    const models = page.getByRole("region", {
      name: "当前模型配置",
      exact: true,
    });
    await expect(
      models.getByRole("article", { name: "编排模型", exact: true }),
    ).toContainText(planner.model ?? "尚未选择模型");
    await expect(
      models.getByRole("article", { name: "视觉模型", exact: true }),
    ).toContainText(vision.model ?? "尚未选择模型");
    await expect(models).toContainText("已配置不代表连接成功或效果通过");
    await nav.getByRole("button", { name: "能力管理", exact: true }).click();
    const catalogResponse = await request.get(`${qaAuthoring}/runtime-catalog`);
    expect(catalogResponse.status()).toBe(200);
    const catalog = await catalogResponse.json();
    const capabilities = page.getByRole("region", {
      name: "实际能力目录",
      exact: true,
    });
    await expect(capabilities).toContainText(
      `业务能力 ${catalog.business.length} 项`,
    );
    await expect(capabilities).toContainText(
      `执行能力 ${catalog.atoms.length} 项`,
    );
    await page.getByLabel("搜索能力", { exact: true }).fill("target.detect");
    await expect(capabilities.getByRole("article")).toHaveCount(1);
    await expect(capabilities).toContainText("图片：已接入编译");
    await page.getByLabel("搜索能力", { exact: true }).fill("");
    await page.getByRole("button", { name: "执行能力", exact: true }).click();
    await expect(capabilities.getByRole("article")).toHaveCount(
      catalog.atoms.length,
    );
    const historyResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/authoring/image-runs") &&
        response.request().method() === "GET",
    );
    await nav.getByRole("button", { name: "运行记录", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "运行记录", exact: true, level: 1 }),
    ).toBeVisible();
    const rows = await (await historyResponse).json();
    const list = page.getByRole("region", {
      name: "真实运行列表",
      exact: true,
    });
    await expect(list.getByRole("article")).toHaveCount(rows.length);
    if (!rows.length)
      await expect(
        list.getByRole("heading", { name: "尚无真实运行记录", exact: true }),
      ).toBeVisible();
    expect(writes).toEqual([]);
    for (const [key, value] of Object.entries(archives))
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        value,
      );
    await ui.noPrototypeControls();
    await page.screenshot({
      path: info.outputPath("real-history-page.png"),
      fullPage: true,
    });
  });

  test("query flags and former direct links cannot reveal prototype pages or consume local archives", async ({
    page,
  }) => {
    const ui = new NewOnlyPage(page);
    for (const [path, heading] of [
      ["/skills?legacy=1", "我的视觉技能"],
      ["/skills?fixture=04", "我的视觉技能"],
      ["/server-skills", "我的视觉技能"],
      ["/settings/models?legacy=1&fixture=models", "模型服务"],
      ["/settings/capabilities?legacy=1&fixture=capabilities", "可用能力"],
      ["/runs?legacy=1&fixture=run-history", "运行记录"],
      [
        "/skills/regional-alert/editor?view=linked&fixture=04",
        "这个链接暂不能打开",
      ],
      ["/skills/sequence-demo/editor?legacy=1", "这个链接暂不能打开"],
    ])
      await ui.open(path, heading);
    await page.getByRole("button", { name: "新建技能", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "新建视觉技能", exact: true }),
    ).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "这个链接暂不能打开", exact: true }),
    ).toBeVisible();
    for (const [key, value] of Object.entries(archives))
      expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
        value,
      );
  });

  for (const [path, heading, endpoint] of [
    ["/settings/models", "模型服务", "generation-model"],
    ["/settings/capabilities", "可用能力", "runtime-catalog"],
    ["/runs", "运行记录", "image-runs"],
  ])
    test(`${heading} service failure never falls back to local or sample data`, async ({
      page,
    }) => {
      await page.route(`**/api/authoring/${endpoint}`, (route) =>
        route.fulfill({ status: 503, json: { message: "受控服务断开" } }),
      );
      const ui = new NewOnlyPage(page);
      await ui.open(path, heading);
      await expect(page.getByRole("alert")).toContainText("受控服务断开");
      await expect(page.getByRole("main").getByRole("article")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "重新读取", exact: true }),
      ).toBeEnabled();
    });

  test("missing real run stays missing and cannot start or substitute another result", async ({
    page,
  }) => {
    let starts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/api/authoring/"))
        starts++;
    });
    const ui = new NewOnlyPage(page);
    await ui.open(`/runs/run_${"0".repeat(32)}`, "运行详情");
    await expect(page.getByRole("alert")).toContainText(
      "不会替换为其它记录或重新推理",
    );
    await expect(
      page.getByRole("region", { name: "保存的业务结果", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /开始真实图片检测|继续运行|恢复运行/ }),
    ).toHaveCount(0);
    expect(starts).toBe(0);
  });

  test("explicit real saved run is listed, opened and reloaded immutably without inference", async ({
    page,
    request,
  }, info) => {
    test.skip(
      !process.env.VSF_NEW_ONLY_RUN_ID,
      "Supply an exact run from this QA server after explicit real-case validation",
    );
    const id = process.env.VSF_NEW_ONLY_RUN_ID!;
    expect(id).toMatch(/^run_[0-9a-f]{32}$/);
    const response = await request.get(`${qaAuthoring}/image-runs/${id}`);
    expect(response.status()).toBe(200);
    const snapshot = await response.json();
    expect(snapshot.status).toBe("succeeded");
    expect(snapshot.model_calls).toBe(1);
    let writes = 0;
    page.on("request", (r) => {
      if (r.method() !== "GET" && r.url().includes("/api/authoring/")) writes++;
    });
    const ui = new NewOnlyPage(page);
    await ui.open("/runs", "运行记录");
    await page.getByLabel("搜索运行", { exact: true }).fill(id);
    const item = page.getByRole("article", {
      name: `运行：${id}`,
      exact: true,
    });
    await expect(item).toContainText(snapshot.display_name);
    await item
      .getByRole("button", { name: "查看结果与证据", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/runs/${id}$`));
    const detail = page.getByRole("region", {
      name: "真实运行详情",
      exact: true,
    });
    await expect(detail).toContainText(snapshot.display_name);
    await expect(detail).toContainText(`草稿修订${snapshot.revision}`);
    await expect(detail).toContainText(
      `实际模型请求：${snapshot.model_calls}次`,
    );
    await page.reload();
    await expect(detail).toContainText(id);
    const images = detail.getByRole("img", { name: /真实业务输出标注/ });
    await expect(images).toHaveCount(
      snapshot.results.filter((r: any) => r.render_node_id).length,
    );
    for (const image of await images.all())
      await expect
        .poll(() =>
          image.evaluate(
            (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
          ),
        )
        .toBe(true);
    expect(
      await (await request.get(`${qaAuthoring}/image-runs/${id}`)).json(),
    ).toEqual(snapshot);
    expect(writes).toBe(0);
    await page.screenshot({
      path: info.outputPath("real-immutable-run-detail.png"),
      fullPage: true,
    });
  });
});
