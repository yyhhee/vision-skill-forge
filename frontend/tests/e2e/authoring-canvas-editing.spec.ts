import { expect, test, type Page } from "@playwright/test";
import { UnifiedPage } from "./UnifiedPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import type { SavedAuthoring } from "../../src/data/authoringApi";

const inspector = (page: Page) =>
  page.getByRole("complementary", { name: "编辑配置与待办", exact: true });
const canvas = (page: Page) =>
  page.getByRole("region", { name: "服务端技能画布", exact: true });
const connections = (page: Page) =>
  page.getByRole("region", { name: "连接节点", exact: true });

async function closeInspector(page: Page) {
  const close = inspector(page).getByRole("button", {
    name: "关闭编辑面板",
    exact: true,
  });
  if (await close.isVisible()) await close.click();
}
async function connect(page: Page, target: RegExp, source: RegExp) {
  const panel = connections(page);
  if (!(await panel.isVisible()))
    await canvas(page)
      .getByRole("button", { name: "连接节点", exact: true })
      .click();
  await expect(panel).toBeVisible();
  await panel
    .getByRole("combobox", { name: "连接到哪个输入", exact: true })
    .getByRole("option", { name: target })
    .waitFor({ state: "attached" });
  const targetOptions = await panel
    .getByRole("combobox", { name: "连接到哪个输入", exact: true })
    .locator("option")
    .allTextContents();
  const targetLabel = targetOptions.find((label) => target.test(label));
  expect(targetLabel, `expected a real input matching ${target}`).toBeTruthy();
  await panel
    .getByRole("combobox", { name: "连接到哪个输入", exact: true })
    .selectOption({ label: targetLabel! });
  await panel
    .getByRole("combobox", { name: "使用哪个来源", exact: true })
    .getByRole("option", { name: source })
    .waitFor({ state: "attached" });
  const sourceOptions = await panel
    .getByRole("combobox", { name: "使用哪个来源", exact: true })
    .locator("option")
    .allTextContents();
  const sourceLabel = sourceOptions.find((label) => source.test(label));
  expect(
    sourceLabel,
    `expected a compatible source matching ${source}`,
  ).toBeTruthy();
  await panel
    .getByRole("combobox", { name: "使用哪个来源", exact: true })
    .selectOption({ label: sourceLabel! });
  await panel.getByRole("button", { name: "建立连接", exact: true }).click();
}
async function save(page: Page) {
  await page
    .getByRole("button", { name: "保存草稿到服务器", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "已保存到服务器" }),
  ).toBeVisible();
}
const skillId = (page: Page) => {
  const id = new URL(page.url()).pathname.match(
    /\/skills\/(skill_[a-f0-9]{32})\/editor$/,
  )?.[1];
  expect(id).toBeTruthy();
  return id!;
};

test.describe("canvas authoring edits the real isolated saved document", () => {
  test.skip(
    process.env.VSF_CANVAS_EDITING_E2E !== "1",
    "Requires isolated QA6177 through6175; never user storage or model calls",
  );
  test.beforeEach(async ({ context, page }) => {
    await isolateAuthoring(context);
    await page.route("**/api/authoring/generate", (route) => route.abort());
    await page.route("**/api/authoring/image-runs", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
    );
  });
  test.afterEach(async ({ context }) =>
    context.unrouteAll({ behavior: "wait" }),
  );

  test("blank skill → typed canvas connections → guarded deletion → save/reload → incomplete disconnect and repair", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(90000);
    const errors: string[] = [];
    const forbidden: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (req) => {
      if (
        req.method() === "POST" &&
        /\/api\/authoring\/(generate|image-runs)$/.test(
          new URL(req.url()).pathname,
        )
      )
        forbidden.push(req.url());
    });
    const ui = new UnifiedPage(page);
    const name = `QA画布人工编排-${crypto.randomUUID()}`;
    await ui.library();
    await ui.createBlank(name);
    await ui.closeSettings();
    await expect(
      canvas(page).getByRole("button", { name: "设置输入画面", exact: true }),
    ).toBeVisible();
    await canvas(page)
      .getByRole("button", { name: "添加分支", exact: true })
      .click();
    await inspector(page)
      .getByLabel("条件名称", { exact: true })
      .fill("检测人员");
    await inspector(page)
      .getByLabel(/目标类别（必填）/)
      .fill("person");
    await inspector(page).getByLabel("条件名称", { exact: true }).click();
    await closeInspector(page);

    await canvas(page)
      .getByRole("button", { name: "添加条件", exact: true })
      .click();
    const add = page.getByRole("dialog", {
      name: "添加条件或逻辑组",
      exact: true,
    });
    await expect(
      add.getByRole("combobox", { name: "放入分支", exact: true }),
    ).toBeVisible();
    await expect(
      add.getByRole("combobox", { name: "放置位置", exact: true }),
    ).toBeVisible();
    await add
      .getByRole("combobox", { name: "选择能力", exact: true })
      .selectOption("measure.count");
    await add.getByRole("button", { name: "添加到画布", exact: true }).click();
    await inspector(page).getByLabel("条件名称", { exact: true }).fill("人数");
    await closeInspector(page);
    await connect(page, /^人数\s*\//, /\/ 检测人员$/);

    await canvas(page)
      .getByRole("button", { name: "添加输出", exact: true })
      .click();
    const outputEditor = inspector(page).getByRole("region", {
      name: "服务端最终判定与输出",
      exact: true,
    });
    await outputEditor
      .getByRole("group", { name: "新输出", exact: true })
      .getByLabel("输出名称", { exact: true })
      .fill("人员结果");
    await closeInspector(page);
    await connect(page, /^人员结果\s*\//, /\/ 检测人员$/);
    const panel = connections(page);
    await panel
      .getByRole("combobox", { name: "连接到哪个输入", exact: true })
      .selectOption({ label: "人员结果 / 输出来源" });
    await expect(
      panel
        .getByRole("combobox", { name: "使用哪个来源", exact: true })
        .locator("option"),
    ).not.toContainText(["检测分支 1 / 人数"]);
    await panel
      .getByRole("combobox", { name: "连接到哪个输入", exact: true })
      .selectOption({ label: "人数 / 输入目标或事件" });
    await expect(
      panel
        .getByRole("combobox", { name: "使用哪个来源", exact: true })
        .locator("option"),
    ).not.toContainText(["分支 / 检测分支 1"]);
    await expect(
      panel
        .getByRole("combobox", { name: "使用哪个来源", exact: true })
        .locator("option"),
    ).not.toContainText(["检测分支 1 / 人数"]);
    await save(page);
    const id = skillId(page);
    const saved = (await (
      await request.get(`${qaAuthoring}/skills/${id}`)
    ).json()) as SavedAuthoring;
    const detect = saved.document.branches[0].conditions.find(
      (item) => item.name === "检测人员",
    )!;
    const count = saved.document.branches[0].conditions.find(
      (item) => item.name === "人数",
    )!;
    expect(count.capability_id).toBe("measure.count");
    expect(count.parameters.source).toBe(`condition:${detect.key}`);
    expect(saved.document.results).toHaveLength(1);
    expect(saved.document.results[0]).toMatchObject({
      name: "人员结果",
      source_ref: `condition:${detect.key}`,
      result_kind: "entities",
    });
    await page.reload();
    await expect(
      canvas(page).getByRole("button", { name: "编辑条件：人数", exact: true }),
    ).toBeVisible();
    const unchanged = (await (
      await request.get(`${qaAuthoring}/skills/${id}`)
    ).json()) as SavedAuthoring;
    expect(unchanged.document).toEqual(saved.document);

    await canvas(page)
      .getByRole("button", { name: "删除条件：检测人员", exact: true })
      .click();
    const deletion = page.getByRole("dialog", {
      name: "删除画布项目",
      exact: true,
    });
    await expect(deletion).toContainText("人数");
    await expect(deletion).toContainText("人员结果");
    await expect(
      deletion.getByRole("button", { name: "确认删除", exact: true }),
    ).toBeDisabled();
    await deletion.getByRole("button", { name: "取消", exact: true }).click();
    expect(
      (await (await request.get(`${qaAuthoring}/skills/${id}`)).json())
        .document,
    ).toEqual(saved.document);

    // A logic group is real nested configuration, including its incomplete children.
    await canvas(page)
      .getByRole("button", { name: "添加条件", exact: true })
      .click();
    const grouping = page.getByRole("dialog", {
      name: "添加条件或逻辑组",
      exact: true,
    });
    await grouping
      .getByRole("combobox", { name: "添加内容", exact: true })
      .selectOption("OR");
    await grouping
      .getByRole("button", { name: "添加到画布", exact: true })
      .click();
    await inspector(page)
      .getByLabel("条件名称", { exact: true })
      .fill("任选一项");
    await closeInspector(page);
    await save(page);
    const grouped = (await (
      await request.get(`${qaAuthoring}/skills/${id}`)
    ).json()) as SavedAuthoring;
    const nested = grouped.document.branches[0].conditions.find(
      (item) => item.name === "任选一项",
    )!;
    expect(nested.operator).toBe("OR");
    expect(nested.children).toHaveLength(2);
    await page.reload();
    await canvas(page)
      .getByRole("button", { name: "查看全图", exact: true })
      .click();
    await canvas(page)
      .getByRole("button", { name: "删除条件：任选一项", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "删除画布项目", exact: true })
      .getByRole("button", { name: "确认删除", exact: true })
      .click();

    await canvas(page)
      .getByRole("button", { name: "添加输出", exact: true })
      .click();
    await inspector(page)
      .getByRole("region", { name: "服务端最终判定与输出", exact: true })
      .getByRole("group", { name: "新输出", exact: true })
      .getByLabel("输出名称", { exact: true })
      .fill("临时输出");
    await closeInspector(page);
    await canvas(page)
      .getByRole("button", { name: "删除业务输出：临时输出", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "删除画布项目", exact: true })
      .getByRole("button", { name: "确认删除", exact: true })
      .click();
    await canvas(page)
      .getByRole("button", { name: "撤销画布修改", exact: true })
      .click();
    await expect(
      canvas(page).getByRole("button", {
        name: "编辑业务输出：临时输出",
        exact: true,
      }),
    ).toBeVisible();
    await canvas(page)
      .getByRole("button", { name: "重做画布修改", exact: true })
      .click();
    await expect(
      canvas(page).getByRole("button", {
        name: "编辑业务输出：临时输出",
        exact: true,
      }),
    ).toHaveCount(0);
    await save(page);
    expect(
      (await (await request.get(`${qaAuthoring}/skills/${id}`)).json())
        .document,
    ).toEqual(saved.document);

    await canvas(page)
      .getByRole("button", { name: "连接节点", exact: true })
      .click();
    await connections(page)
      .getByRole("combobox", { name: "连接到哪个输入", exact: true })
      .selectOption({ label: "人数 / 输入目标或事件" });
    await connections(page)
      .getByRole("button", { name: /断开.*检测人员/ })
      .click();
    await save(page);
    const incomplete = (await (
      await request.get(`${qaAuthoring}/skills/${id}`)
    ).json()) as SavedAuthoring;
    expect(
      incomplete.document.branches[0].conditions.find(
        (item) => item.key === count.key,
      )!.parameters.source,
    ).toBe("");
    await canvas(page).getByRole("button", { name: "查看全图", exact: true }).click();
    await canvas(page).getByRole("button", { name: "编辑业务输出：人员结果", exact: true }).click();
    await expect(inspector(page).getByRole("heading", { name: "编辑判定与输出", exact: true })).toBeVisible();
    const compilation = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/authoring/compile" &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "编译检查（不运行）", exact: true })
      .click();
    expect((await (await compilation).json()).status).toBe("blocked");
    const countIssue = incomplete.validation.issues.find((issue) => issue.target === count.key)!;
    expect(countIssue).toBeTruthy();
    await inspector(page).getByRole("region", { name: "服务端配置问题", exact: true }).getByRole("button", { name: countIssue.message, exact: true }).click();
    await expect(inspector(page).getByLabel("条件名称", { exact: true })).toHaveValue("人数");
    await closeInspector(page);
    if (await connections(page).isVisible())
      await connections(page)
        .getByRole("button", { name: "关闭连接设置", exact: true })
        .click();
    await canvas(page)
      .getByRole("button", { name: "查看全图", exact: true })
      .click();
    const outputPort = canvas(page).getByLabel(
      "输出端口：检测分支 1 / 检测人员",
      { exact: true },
    );
    const inputPort = canvas(page).getByLabel(
      "输入端口：人数 / 输入目标或事件",
      { exact: true },
    );
    await expect(outputPort).toBeVisible();
    await expect(inputPort).toBeVisible();
    await outputPort.scrollIntoViewIfNeeded();
    const from = await outputPort.boundingBox();
    const to = await inputPort.boundingBox();
    expect(from).not.toBeNull();
    expect(to).not.toBeNull();
    await expect(inspector(page)).toBeHidden();
    await info.attach("drag-port-hit-targets", {
      body: JSON.stringify(
        await page.evaluate(
          ({ from, to }) => {
            const hit = (box: {
              x: number;
              y: number;
              width: number;
              height: number;
            }) => {
              const element = document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              );
              return {
                box,
                tag: element?.tagName,
                label: element?.getAttribute("aria-label"),
                class: element?.getAttribute("class"),
                html: element?.outerHTML.slice(0, 500),
              };
            };
            return {
              from: hit(from!),
              to: hit(to!),
              inspectorHidden: document.querySelector<HTMLElement>(
                '[aria-label="编辑配置与待办"]',
              )?.hidden,
            };
          },
          { from, to },
        ),
        null,
        2,
      ),
      contentType: "application/json",
    });
    await page.screenshot({
      path: info.outputPath("before-drag.png"),
      fullPage: true,
      animations: "disabled",
    });
    await page.mouse.move(
      from!.x + from!.width / 2,
      from!.y + from!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, {
      steps: 20,
    });
    await page.mouse.up();
    await expect(inspector(page)).toBeHidden();
    await canvas(page)
      .getByRole("button", { name: "连接节点", exact: true })
      .click();
    await connections(page)
      .getByRole("combobox", { name: "连接到哪个输入", exact: true })
      .selectOption({ label: "人数 / 输入目标或事件" });
    await expect(
      connections(page).getByRole("button", { name: /断开.*检测人员/ }),
    ).toBeVisible();
    await save(page);
    const repaired = (await (
      await request.get(`${qaAuthoring}/skills/${id}`)
    ).json()) as SavedAuthoring;
    expect(repaired.document).toEqual(saved.document);
    await page.reload();
    await expect(canvas(page)).toContainText("人员结果");
    await page
      .getByRole("group", { name: "工作区视图", exact: true })
      .getByRole("button", { name: "仅画布", exact: true })
      .click();
    await canvas(page)
      .getByRole("button", { name: "查看全图", exact: true })
      .click();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: info.outputPath("canvas-edited-reloaded.png"),
      fullPage: true,
      animations: "disabled",
      caret: "hide",
    });
    await info.attach("canvas-editing-boundary", {
      body: JSON.stringify(
        {
          viewport: page.viewportSize(),
          dpr: await page.evaluate(() => devicePixelRatio),
          skill_id: id,
          saved_revision: repaired.revision,
          model_calls: 0,
          boundary:
            "真实隔离草稿、人工画布编辑、保存重载与阻断编译；不代表模型效果验收。",
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    expect(forbidden).toEqual([]);
    expect(errors).toEqual([]);
  });
});
