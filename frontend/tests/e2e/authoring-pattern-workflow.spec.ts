import { expect, test, type Locator } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import type {
  AuthoringDraft,
  SavedAuthoring,
} from "../../src/data/authoringApi";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

async function openTime(inspector: Locator, name: string) {
  const summary = inspector.getByText(`时间与有效期 · ${name}`, {
    exact: true,
  });
  if ((await summary.locator("..").getAttribute("open")) === null)
    await summary.click();
}

test("human video workflow creates branches, sequence, parallel and any groups, then saves and reloads the same dependency graph", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    !process.env.VSF_CAPABILITY_WORKFLOW_MATRIX,
    "Explicit isolated QA6177 source video matrix required",
  );
  test.setTimeout(120000);
  await isolateAuthoring(context);
  const modelAttempts: string[] = [];
  for (const endpoint of ["generate", "image-runs", "video-runs"])
    await context.route(`**/api/authoring/${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      modelAttempts.push(endpoint);
      return route.abort("blockedbyclient");
    });
  const matrix = JSON.parse(
    await readFile(process.env.VSF_CAPABILITY_WORKFLOW_MATRIX!, "utf8"),
  ) as { media_kind: string; document: AuthoringDraft }[];
  const seed = structuredClone(
    matrix.find((entry) => entry.media_kind === "video")!.document,
  );
  seed.display_name = `通用视频编排 · UI${crypto.randomUUID().slice(0, 6)}`;
  seed.description =
    "通过界面从空白规则创建三个分支，再创建（A→B）与C并行／任一编排；所有逻辑、时间和输出均可编辑。测试素材为同一视频固定首帧。";
  seed.branches = [];
  seed.patterns = [];
  seed.results = [];
  seed.resources = [];
  seed.scene_profiles = seed.scene_profiles.map((scene) => ({
    ...scene,
    collections: [],
  }));
  const creation = await request.post(`${qaAuthoring}/skills/from-draft`, {
    data: {
      creation_id: crypto.randomUUID().replaceAll("-", ""),
      document: seed,
    },
  });
  expect(creation.status()).toBe(201);
  const initial: SavedAuthoring = await creation.json();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/skills/${initial.skill_id}/editor`);
  const editor = new AuthoringPage(page);
  const inspector = page.getByRole("complementary", {
    name: "编辑配置与待办",
    exact: true,
  });
  const branchNames = ["A · 车辆可见复核", "B · 持续出现一秒", "C · 静止外观"];
  const conditions = ["A车辆", "B车辆", "C外观"];
  for (let index = 0; index < 3; index++) {
    await editor.addTargets(index === 2 ? "parked car" : "car");
    await inspector
      .getByLabel("条件名称", { exact: true })
      .fill(conditions[index]);
    if (index === 0) {
      await inspector
        .getByRole("button", { name: "加 AND 括号组", exact: true })
        .click();
      await inspector
        .getByRole("combobox", { name: "当前编辑对象", exact: true })
        .selectOption({ label: "条件 / 待配置条件" });
      await inspector.getByLabel(/^目标类别（必填）/).fill("vehicle");
      await inspector
        .getByLabel("条件名称", { exact: true })
        .fill("A车辆外观证据");
      await inspector
        .getByRole("combobox", { name: "当前编辑对象", exact: true })
        .selectOption({ label: "条件 / 括号条件组" });
      await inspector
        .getByLabel("条件名称", { exact: true })
        .fill("A两项证据均满足");
      await openTime(inspector, "A两项证据均满足");
      await inspector
        .getByRole("combobox", { name: "成立后有效多久", exact: true })
        .selectOption("hold");
      await inspector
        .getByLabel("成立后保持（秒）", { exact: true })
        .fill("0.5");
    }
    await inspector
      .getByRole("combobox", { name: "当前编辑对象", exact: true })
      .selectOption({ label: `分支 / 检测分支 ${index + 1}` });
    await inspector
      .getByLabel("分支名称", { exact: true })
      .fill(branchNames[index]);
    if (index === 1) {
      await openTime(inspector, branchNames[index]);
      await inspector
        .getByRole("combobox", { name: "满足多久才成立", exact: true })
        .selectOption("continuous");
      await inspector
        .getByLabel("持续或累计时长（秒）", { exact: true })
        .fill("1");
    }
    await editor.closeInspector();
  }
  await page.getByRole("button", { name: "分支编排", exact: true }).click();
  const composition = page.getByRole("region", {
    name: "服务端分支编排",
    exact: true,
  });
  async function newPattern(name: string, mode: string, members: string[]) {
    await composition
      .getByRole("button", { name: "新建编排组", exact: true })
      .click();
    await composition.getByLabel("编排组名称", { exact: true }).fill(name);
    await composition
      .getByRole("combobox", { name: "分支之间的关系", exact: true })
      .selectOption(mode);
    for (const member of members)
      await composition
        .getByRole("checkbox", { name: member, exact: true })
        .check();
  }
  await newPattern("先A后B", "sequence", [branchNames[0], branchNames[1]]);
  await composition
    .getByRole("button", { name: "步骤2上移", exact: true })
    .click();
  await composition
    .getByRole("button", { name: "步骤1下移", exact: true })
    .click();
  await composition
    .getByRole("combobox", { name: "从前一步什么时候开始计间隔", exact: true })
    .selectOption("previous.qualified");
  await composition
    .getByLabel("最长间隔（秒，留空不限制）", { exact: true })
    .fill("3");
  await newPattern("顺序与外观同时成立", "all_active", [
    "编排组 / 先A后B",
    branchNames[2],
  ]);
  await newPattern("顺序或外观任一成立", "any", [
    "编排组 / 先A后B",
    branchNames[2],
  ]);
  await composition
    .getByRole("combobox", { name: "选择要编辑的组", exact: true })
    .selectOption({ label: "先A后B" });
  await expect(composition).toContainText(
    "被引用：顺序与外观同时成立、顺序或外观任一成立",
  );
  const up = composition.getByRole("button", {
    name: "步骤2上移",
    exact: true,
  });
  const down = composition.getByRole("button", {
    name: "步骤2下移",
    exact: true,
  });
  const upBox = await up.boundingBox(),
    downBox = await down.boundingBox();
  expect(upBox).not.toBeNull();
  expect(downBox).not.toBeNull();
  expect(upBox!.width).toBeLessThan(160);
  expect(Math.abs(upBox!.y - downBox!.y)).toBeLessThan(2);
  await composition.screenshot({
    path: info.outputPath("sequence-dependency-and-step-editing.png"),
  });
  const advanced = composition
    .locator("summary")
    .filter({ hasText: "时间与成员关联" });
  await advanced.click();
  await expect(
    composition.getByLabel("最长间隔（秒，留空不限制）", { exact: true }),
  ).toBeHidden();
  await expect(advanced).toContainText("3 秒");
  for (const width of [900, 303]) {
    await page.setViewportSize({ width, height: 1040 });
    await composition
      .getByRole("combobox", { name: "选择要编辑的组", exact: true })
      .scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    for (const button of await composition.getByRole("button").all()) {
      const bounds = await button.boundingBox();
      if (bounds) {
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      }
    }
    await page.screenshot({
      path: info.outputPath(`compact-pattern-top-${width}.png`),
    });
    await up.scrollIntoViewIfNeeded();
    if (width === 303) {
      await up.click();
      await composition
        .getByRole("button", { name: "步骤1下移", exact: true })
        .click();
    }
    await page.screenshot({
      path: info.outputPath(`compact-pattern-steps-${width}.png`),
    });
  }
  await page.setViewportSize({ width: 1513, height: 1040 });
  await advanced.click();
  await expect(
    composition.getByLabel("最长间隔（秒，留空不限制）", { exact: true }),
  ).toHaveValue("3");
  await page.getByRole("button", { name: "判定与输出", exact: true }).click();
  for (const name of ["先A后B", "顺序与外观同时成立", "顺序或外观任一成立"]) {
    await page
      .getByRole("button", { name: "添加业务输出", exact: true })
      .click();
    const group = page.getByRole("group", { name: "新输出", exact: true });
    await group
      .getByRole("combobox", { name: "输出来源", exact: true })
      .selectOption({ label: `编排组 / ${name}` });
    await group
      .getByRole("combobox", { name: "业务结果类型", exact: true })
      .selectOption("events");
    await group.getByLabel("输出名称", { exact: true }).fill(`${name}事件`);
  }
  const save = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname === `/api/authoring/skills/${initial.skill_id}`,
  );
  await page
    .getByRole("button", { name: "保存草稿到服务器", exact: true })
    .click();
  expect((await save).status()).toBe(200);
  const saved: SavedAuthoring = await (
    await request.get(`${qaAuthoring}/skills/${initial.skill_id}`)
  ).json();
  const sequence = saved.document.patterns.find((p) => p.name === "先A后B")!;
  expect(sequence.branch_keys).toEqual(
    branchNames
      .slice(0, 2)
      .map((name) => saved.document.branches.find((b) => b.name === name)!.key),
  );
  expect(
    saved.document.patterns.find((p) => p.mode === "all_active")!.branch_keys,
  ).toEqual([sequence.key, saved.document.branches[2].key]);
  expect(
    saved.document.patterns.find((p) => p.mode === "any")!.branch_keys,
  ).toEqual([sequence.key, saved.document.branches[2].key]);
  const check = await request.post(`${qaAuthoring}/compile?media_kind=video`, {
    data: saved.document,
  });
  expect(check.status()).toBe(200);
  const compiled = await check.json();
  expect(compiled.status, JSON.stringify(compiled.issues)).toBe("compiled");
  const operators = compiled.artifact.spec.nodes.map(
    (n: { op: string }) => n.op,
  );
  for (const op of [
    "temporal.sequence@2.0",
    "temporal.join@1.0",
    "event.union@1.0",
    "temporal.hold@1.0",
  ])
    expect(operators).toContain(op);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "分支编排", exact: true }),
  ).toBeVisible();
  expect(
    await (
      await request.get(`${qaAuthoring}/skills/${initial.skill_id}`)
    ).json(),
  ).toEqual(saved);
  await page.getByRole("button", { name: "分支编排", exact: true }).click();
  await composition
    .getByRole("combobox", { name: "选择要编辑的组", exact: true })
    .selectOption({ label: "先A后B" });
  await expect(composition).toContainText(
    "被引用：顺序与外观同时成立、顺序或外观任一成立",
  );
  await writeFile(
    info.outputPath("pattern-workflow-saved.json"),
    JSON.stringify(
      {
        saved,
        compiled,
        media_source_case: "P07_illegal_parking",
        models_called: 0,
      },
      null,
      2,
    ),
  );
  await composition.screenshot({
    path: info.outputPath("saved-pattern-graph-reloaded.png"),
  });
  await context.unrouteAll({ behavior: "wait" });
  expect(modelAttempts).toEqual([]);
  expect(errors).toEqual([]);
});
