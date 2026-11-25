import {
  expect,
  test,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import { AuthoringPage } from "./AuthoringPage";
import type { SavedAuthoring } from "../../src/data/authoringApi";

async function read(
  request: APIRequestContext,
  id: string,
): Promise<SavedAuthoring> {
  const response = await request.get(`${qaAuthoring}/skills/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}
async function save(page: Page, request: APIRequestContext, id: string) {
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname === `/api/authoring/skills/${id}`,
  );
  await page
    .getByRole("button", { name: "保存草稿到服务器", exact: true })
    .click();
  expect((await response).status()).toBe(200);
  await expect(
    page.getByRole("status").filter({ hasText: "已保存到服务器" }),
  ).toBeVisible();
  return read(request, id);
}
async function draw(page: Page, coordinates: number[][]) {
  const scene = page.getByRole("region", {
    name: "服务端场景标注",
    exact: true,
  });
  const canvas = scene.getByRole("img", {
    name: "原图归一化标注画布",
    exact: true,
  });
  await expect(canvas).toHaveAttribute("data-drawing", "true");
  const image = canvas.locator("image");
  await image.scrollIntoViewIfNeeded();
  const bounds = await image.boundingBox();
  expect(bounds).not.toBeNull();
  for (const [x, y] of coordinates)
    await image.click({
      position: { x: x * bounds!.width, y: y * bounds!.height },
    });
  await expect(
    scene.getByRole("button", { name: "标注完成", exact: true }),
  ).toBeEnabled();
  await scene.getByRole("button", { name: "标注完成", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-drawing", "false");
}

for (const example of [
  { id: "P07_illegal_parking", media: "video" },
  { id: "P08_road_debris", media: "image" },
] as const) {
  test(`${example.id} saved example accepts an independent second region, explicit rule/output binding and another shape through real pointer drawing`, async ({
    page,
    context,
    request,
  }, info) => {
    test.skip(
      process.env.VSF_MULTI_REGION_E2E !== "1",
      "QA6177 only; no models",
    );
    test.setTimeout(120000);
    page.setDefaultTimeout(10000);
    await isolateAuthoring(context);
    const forbidden: string[] = [];
    for (const endpoint of ["generate", "image-runs", "video-runs"])
      await context.route(`**/api/authoring/${endpoint}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        forbidden.push(endpoint);
        return route.abort();
      });
    const common = new UnifiedPage(page);
    await common.library();
    await common.cases();
    await common
      .case(example.id)
      .getByRole("button", { name: "新建副本", exact: true })
      .click();
    await expect(page).toHaveURL(/\/skills\/skill_[a-f0-9]{32}\/editor$/);
    const id = new URL(page.url()).pathname.split("/")[2];
    const initial = await read(request, id);
    expect(initial.document.resources.length).toBeGreaterThan(0);
    await page.getByRole("button", { name: "画面与区域", exact: true }).click();
    const scene = page.getByRole("region", {
      name: "服务端场景标注",
      exact: true,
    });
    const canvas = scene.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    await expect(canvas.locator("image")).toHaveAttribute("href", /^blob:/);
    await scene.getByRole("button", { name: "添加区域", exact: true }).click();
    await scene
      .getByRole("textbox", { name: "资源名称", exact: true })
      .fill("新增独立检查区");
    await draw(page, [
      [0.55, 0.15],
      [0.9, 0.15],
      [0.9, 0.5],
      [0.55, 0.5],
    ]);
    await page.screenshot({
      path: info.outputPath("01-added-independent-region.png"),
      fullPage: true,
    });
    await scene
      .getByRole("button", { name: "再画一块区域", exact: true })
      .click();
    await draw(page, [
      [0.1, 0.1],
      [0.35, 0.1],
      [0.35, 0.3],
      [0.1, 0.3],
    ]);
    await scene
      .getByRole("button", { name: "用于检测条件", exact: true })
      .click();
    const binding = page.getByRole("dialog", {
      name: "用于检测条件",
      exact: true,
    });
    const detector = initial.document.branches
      .flatMap((b) =>
        b.conditions.map((c) => ({ branch: b.name, condition: c })),
      )
      .find((c) => c.condition.capability_id === "target.detect")!;
    await binding
      .getByRole("combobox", { name: "使用哪个结果", exact: true })
      .selectOption({
        label: `${detector.branch} / ${detector.condition.name}`,
      });
    await expect(
      binding.getByRole("combobox", { name: "放在哪里", exact: true }),
    ).toHaveValue("__new_branch__");
    await binding
      .getByRole("button", { name: "添加条件并在画布查看", exact: true })
      .click();
    await expect(binding).toBeHidden();
    await expect(page.getByLabel("条件名称", { exact: true })).toHaveValue(
      "新增独立检查区 · 目标在区域内或外",
    );
    await new AuthoringPage(page).closeInspector();
    await page.getByRole("button", { name: "判定与输出", exact: true }).click();
    await page
      .getByRole("button", { name: "添加业务输出", exact: true })
      .click();
    const output = page.getByRole("group", { name: "新输出", exact: true });
    await output
      .getByRole("combobox", { name: "输出来源", exact: true })
      .selectOption({
        label: "新增独立检查区判断 / 新增独立检查区 · 目标在区域内或外",
      });
    await output
      .getByRole("combobox", { name: "业务结果类型", exact: true })
      .selectOption({ label: "目标列表" });
    await output
      .getByRole("textbox", { name: "输出名称", exact: true })
      .fill("新增区域目标");
    const edited = await save(page, request, id);
    expect(edited.document.resources).toHaveLength(
      initial.document.resources.length + 1,
    );
    expect(
      edited.document.resources.slice(0, initial.document.resources.length),
    ).toEqual(initial.document.resources);
    expect(
      edited.document.branches.slice(0, initial.document.branches.length),
    ).toEqual(initial.document.branches);
    expect(
      edited.document.results.slice(0, initial.document.results.length),
    ).toEqual(initial.document.results);
    const active = edited.document.scene_profiles.find(
      (s) => s.scene_profile_id === edited.document.active_scene_profile_id,
    )!;
    const oldActive = initial.document.scene_profiles.find(
      (s) => s.scene_profile_id === active.scene_profile_id,
    )!;
    expect(active.collections.slice(0, oldActive.collections.length)).toEqual(
      oldActive.collections,
    );
    expect(active.collections.at(-1)!.items).toHaveLength(2);
    expect(
      active.collections
        .at(-1)!
        .items.every((i) => (i.geometry.points as number[][]).length === 4),
    ).toBe(true);
    expect(active.collections.at(-1)!.completed).toBe(true);
    await page
      .getByRole("button", {
        name:
          example.media === "video" ? "视频验证（真实）" : "图片验证（真实）",
        exact: true,
      })
      .click();
    const compiled = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === "/api/authoring/compile",
    );
    await page
      .getByRole("button", { name: /^(检查配置|重新检查配置|保存并检查配置)$/ })
      .click();
    const report = await (await compiled).json();
    expect(report.status, JSON.stringify(report.issues)).toBe("compiled");
    expect(report.models_called).toBe(false);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "画面与区域", exact: true }),
    ).toBeVisible();
    expect(await read(request, id)).toEqual(edited);
    await page.getByRole("button", { name: "画面与区域", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: "选择资源：新增独立检查区",
        exact: true,
      }),
    ).toBeVisible();
    await expect(canvas.locator("image")).toHaveAttribute("href", /^blob:/);
    await expect(canvas.locator("polygon")).toHaveCount(
      oldActive.collections.reduce(
        (n, c) =>
          n + c.items.filter((i) => i.resource_type === "region").length,
        0,
      ) + 2,
    );
    await page.screenshot({
      path: info.outputPath("02-regions-and-binding-reloaded.png"),
      fullPage: true,
    });
    await info.attach("multi-region-roundtrip", {
      body: JSON.stringify(
        {
          id,
          initial,
          edited,
          compile_status: report.status,
          model_posts: forbidden,
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    expect(forbidden).toEqual([]);
  });
}
test.afterEach(async ({ context }) => context.unrouteAll({ behavior: "wait" }));
