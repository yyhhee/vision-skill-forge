import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { AuthoringPage } from "./AuthoringPage";
import { UnifiedPage } from "./UnifiedPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

const sourceImage =
  process.env.VSF_LINKED_SOURCE_PATH ??
  "C:/yhe_user/detection_project/vision_skill/data/acceptance_media/ppe_one_without_helmet.png";

async function createThreeBranchDraft(request: APIRequestContext) {
  const response = await request.post(`${qaAuthoring}/skills/from-draft`, {
    data: {
      creation_id: crypto.randomUUID().replaceAll("-", ""),
      document: {
        display_name: `区域多目标检查 · QA${crypto.randomUUID().slice(0, 8)}`,
        description: "分别检测人员和安全帽，并统计检查区域内的人员数量。",
        source_type: "manual",
        media_requirement: "image",
        resources: [
          {
            key: "inspection_area",
            name: "检查区域",
            resource_type: "region",
            semantic_role: "user_defined",
            media_types: ["image"],
            minimum_items: 1,
          },
        ],
        branches: [
          {
            key: "people",
            name: "区域内人员",
            media_type: "image",
            logic: "AND",
            conditions: [
              {
                key: "detect_people",
                name: "检测人员",
                capability_id: "target.detect",
                parameters: { targets: ["person"], business_label: "人员" },
              },
              {
                key: "people_in_area",
                name: "人员位于检查区域",
                capability_id: "spatial.membership",
                parameters: {
                  source: "condition:detect_people",
                  scope: "resource:inspection_area",
                },
              },
            ],
          },
          {
            key: "helmets",
            name: "安全帽目标",
            media_type: "image",
            conditions: [
              {
                key: "detect_helmets",
                name: "检测安全帽",
                capability_id: "target.detect",
                parameters: {
                  targets: ["safety helmet"],
                  business_label: "安全帽",
                },
              },
            ],
          },
          {
            key: "count_people",
            name: "区域人员数量",
            media_type: "image",
            conditions: [
              {
                key: "area_count",
                name: "检查区域至少两人",
                capability_id: "measure.count",
                parameters: {
                  source: "condition:people_in_area",
                  scope: "resource:inspection_area",
                  group_by: "region",
                  threshold: 2,
                },
              },
            ],
          },
        ],
        final_decision: {
          name: "各分支同时成立",
          source_refs: [
            "branch:people",
            "branch:helmets",
            "branch:count_people",
          ],
          combination: "AND",
        },
        results: [
          {
            key: "people_output",
            name: "区域内人员列表",
            source_ref: "condition:people_in_area",
            result_kind: "entities",
          },
          {
            key: "helmet_output",
            name: "安全帽列表",
            source_ref: "condition:detect_helmets",
            result_kind: "entities",
          },
          {
            key: "count_output",
            name: "区域人数",
            source_ref: "condition:area_count",
            result_kind: "count",
          },
        ],
      },
    },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

async function settleScreenshot(page: Page) {
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((image) => image.decode().catch(() => {})),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.mouse.move(0, 0);
}

test.describe("linked workbench backed by isolated real draft storage", () => {
  test.skip(
    process.env.VSF_LINKED_WORKBENCH_E2E !== "1",
    "Opt-in new-only6175 and isolated6177; never normal storage or model inference",
  );
  test.beforeEach(async ({ context, page }) => {
    await isolateAuthoring(context);
    // A UI-only workbench check must never spend an LLM/Rex request.
    await page.route("**/api/authoring/generate", (route) => route.abort());
    await page.route("**/api/authoring/image-runs", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
    );
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
  });

  test("real source image and three branches stay linked; edit → save → reload preserves the complete AST", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const errors: string[] = [];
    const forbiddenCalls: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /\/api\/authoring\/(generate|image-runs)$/.test(
          new URL(request.url()).pathname,
        )
      )
        forbiddenCalls.push(request.url());
    });
    const sourceHash = createHash("sha256")
      .update(await readFile(sourceImage))
      .digest("hex");
    const original = await createThreeBranchDraft(request);
    const ui = new UnifiedPage(page);
    await ui.library();
    await page
      .getByLabel("搜索技能", { exact: true })
      .fill(original.document.display_name);
    await page
      .getByRole("article", {
        name: `技能：${original.document.display_name}`,
        exact: true,
      })
      .getByRole("button", { name: "打开编辑", exact: true })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/skills/${original.skill_id}/editor$`),
    );
    const scene = page.getByRole("region", { name: "场景预览", exact: true });
    const canvas = page.getByRole("region", {
      name: "服务端技能画布",
      exact: true,
    });
    const inspector = page.getByRole("complementary", {
      name: "编辑配置与待办",
      exact: true,
    });
    await expect(scene).toBeVisible();
    await expect(canvas).toBeVisible();
    await expect(inspector).toBeHidden();
    await expect(scene).toContainText("选择一张真实图片开始");
    await expect(scene.locator("image, img, video")).toHaveCount(0);
    for (const branch of original.document.branches)
      await expect(
        canvas.getByRole("article", {
          name: `分支：${branch.name}`,
          exact: true,
        }),
      ).toBeVisible();
    await expect(
      canvas.getByRole("article", {
        name: "最终判定：各分支同时成立",
        exact: true,
      }),
    ).toBeVisible();
    const sceneBox = await scene.boundingBox();
    const canvasBox = await canvas.boundingBox();
    expect(sceneBox).not.toBeNull();
    expect(canvasBox).not.toBeNull();
    expect(sceneBox!.x + sceneBox!.width).toBeLessThanOrEqual(canvasBox!.x);
    expect(Math.abs(sceneBox!.y - canvasBox!.y)).toBeLessThanOrEqual(2);

    await page
      .getByLabel("标注图片", { exact: true })
      .setInputFiles(sourceImage);
    const drawing = scene.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    const image = drawing.locator("image");
    await expect(image).toHaveAttribute("href", /^blob:/);
    await expect(scene).toContainText(basename(sourceImage));
    await expect(
      scene.getByText("原图已关联到草稿；保存草稿后，重新打开可自动显示。", {
        exact: true,
      }),
    ).toBeVisible();
    await scene.getByRole("button", { name: "开始标注", exact: true }).click();
    const imageBox = await image.boundingBox();
    expect(imageBox).not.toBeNull();
    for (const [x, y] of [
      [0.08, 0.33],
      [0.82, 0.33],
      [0.82, 0.89],
      [0.08, 0.89],
    ])
      await image.click({
        position: { x: imageBox!.width * x, y: imageBox!.height * y },
      });
    await scene.getByRole("button", { name: "标注完成", exact: true }).click();
    await expect(scene).toContainText("已标记完成");
    await scene
      .getByRole("button", { name: "选择检查区域", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "已定位关联条件：人员位于检查区域",
    );
    await canvas
      .getByRole("button", { name: "编辑条件：检查区域至少两人", exact: true })
      .click();
    await expect(inspector).toBeVisible();
    await expect(inspector.getByLabel("条件名称", { exact: true })).toHaveValue(
      "检查区域至少两人",
    );
    await inspector
      .getByLabel("条件名称", { exact: true })
      .fill("检查区域人数条件（人工确认）");
    await page
      .getByRole("button", { name: "关闭编辑面板", exact: true })
      .click();
    await expect(inspector).toBeHidden();
    await expect(
      canvas.getByRole("button", {
        name: "编辑条件：检查区域人数条件（人工确认）",
        exact: true,
      }),
    ).toBeVisible();
    // Scene stays mounted while switching workbench views; no replacement poster.
    await page.getByRole("button", { name: "仅画布", exact: true }).click();
    await expect(scene).toBeHidden();
    await expect(canvas).toBeVisible();
    await page.getByRole("button", { name: "仅画面", exact: true }).click();
    await expect(scene).toBeVisible();
    await expect(canvas).toBeHidden();
    await expect(image).toHaveAttribute("href", /^blob:/);
    await page.getByRole("button", { name: "联动编排", exact: true }).click();
    await new AuthoringPage(page).save();
    const savedResponse = await request.get(
      `${qaAuthoring}/skills/${original.skill_id}`,
    );
    expect(savedResponse.ok()).toBe(true);
    const saved = await savedResponse.json();
    expect(saved.revision).toBe(2);
    const expected = structuredClone(original.document);
    expected.branches[2].conditions[0].name = "检查区域人数条件（人工确认）";
    expected.scene_profiles = saved.document.scene_profiles;
    expect(saved.document).toEqual(expected);
    expect(saved.document.scene_profiles).toHaveLength(1);
    expect(saved.document.scene_profiles[0].media_fingerprint).toBe(sourceHash);
    expect(saved.document.scene_profiles[0].collections[0].completed).toBe(
      true,
    );
    expect(
      saved.document.scene_profiles[0].collections[0].items[0].geometry.points,
    ).toHaveLength(4);
    expect(JSON.stringify(saved.document)).not.toMatch(/blob:|data:image/);
    const history = await (
      await request.get(`${qaAuthoring}/image-runs?skill_id=${saved.skill_id}`)
    ).json();
    expect(history).toEqual([]);
    await expect(
      canvas.getByRole("article", { name: "场景资源：检查区域", exact: true }),
    ).toContainText("标注已保存");
    await expect(
      canvas.getByRole("article", { name: "场景资源：检查区域", exact: true }),
    ).not.toContainText("当前运行场景未提供标注");
    await settleScreenshot(page);
    await page.screenshot({
      path: info.outputPath("linked-real-desktop.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
    await info.attach("linked-real-capture-metadata", {
      body: JSON.stringify(
        {
          viewport: page.viewportSize(),
          dpr: await page.evaluate(() => devicePixelRatio),
          sourceImage,
          sourceHash,
          skill_id: saved.skill_id,
          revision: saved.revision,
          modelCalls: 0,
          browser: page.context().browser()!.version(),
          comparisonBoundary:
            "真实草稿与本地原图；不同于批准04的示例数据和照片，不能宣称同状态像素复现。",
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    // Choosing graph cards must focus the exact output/final editor, not a generic tab.
    await canvas.getByRole("button", { name: "查看全图", exact: true }).click();
    await expect(canvas.getByRole("button", { name: "设置输入画面", exact: true })).toBeVisible();
    await canvas
      .getByRole("button", { name: "编辑业务输出：区域人数", exact: true })
      .click();
    const outputs = page.getByRole("region", {
      name: "服务端最终判定与输出",
      exact: true,
    });
    await expect(page.getByRole("complementary", { name: "编辑配置与待办" }).getByRole("heading", { name: "编辑判定与输出" })).toBeVisible();
    const countOutputName = outputs
      .getByRole("group", { name: "区域人数", exact: true })
      .getByLabel("输出名称", { exact: true });
    await expect(countOutputName).toHaveValue("区域人数");
    await expect(countOutputName).toBeFocused();
    await page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "条件与画布", exact: true })
      .click();
    await canvas
      .getByRole("button", {
        name: "编辑最终判定：各分支同时成立",
        exact: true,
      })
      .click();
    await expect(outputs.getByLabel("判定名称", { exact: true })).toHaveValue(
      "各分支同时成立",
    );
    await expect(outputs.getByLabel("判定名称", { exact: true })).toBeFocused();
    await page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "条件与画布", exact: true })
      .click();
    await canvas
      .getByRole("button", { name: "重置视图布局", exact: true })
      .click();
    await page.setViewportSize({ width: 760, height: 1040 });
    await page.getByRole("button", { name: "仅画布", exact: true }).click();
    await expect(canvas).toBeVisible();
    await canvas
      .getByRole("button", {
        name: "编辑条件：检查区域人数条件（人工确认）",
        exact: true,
      })
      .click();
    await expect(
      inspector.getByLabel("条件名称", { exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
    await settleScreenshot(page);
    await page.screenshot({
      path: info.outputPath("linked-real-narrow-editor.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
    await page.setViewportSize({ width: 1513, height: 1040 });
    await page.reload();
    await expect(scene).toContainText("已读取技能保存的原图");
    await expect(scene.locator("image")).toHaveAttribute("href", /^blob:/);
    await expect(page.getByRole("banner")).not.toContainText("有未保存修改");
    await expect(
      canvas.getByRole("button", {
        name: "编辑条件：检查区域人数条件（人工确认）",
        exact: true,
      }),
    ).toBeVisible();
    await new UnifiedPage(page).openSettings();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      saved.document.display_name,
    );
    expect(
      await (
        await request.get(`${qaAuthoring}/skills/${saved.skill_id}`)
      ).json(),
    ).toEqual(saved);
    expect(forbiddenCalls).toEqual([]);
    expect(errors).toEqual([]);
    await info.attach("saved-full-authoring-document", {
      body: JSON.stringify(saved, null, 2),
      contentType: "application/json",
    });
  });

  test("failed server reads do not invent a scene image, branches or a successful editable skill", async ({
    page,
    request,
  }, info) => {
    const row = await createThreeBranchDraft(request);
    const forbiddenCalls: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") forbiddenCalls.push(request.url());
    });
    await page.route(`**/api/authoring/skills/${row.skill_id}`, (route) =>
      route.fulfill({
        status: 503,
        json: { detail: "受控故障：无法读取真实技能。" },
      }),
    );
    await page.goto(`/skills/${row.skill_id}/editor`);
    await expect(page.getByRole("alert")).toContainText(
      "受控故障：无法读取真实技能",
    );
    await expect(
      page.getByRole("region", { name: "场景预览", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "服务端技能画布", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator(
        ".authoring-scene-stage image, .authoring-scene-stage img, .authoring-scene-stage video",
      ),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "保存草稿到服务器", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("heading", { name: "选择或创建技能", exact: true }),
    ).toBeVisible();
    expect(
      await (await request.get(`${qaAuthoring}/skills/${row.skill_id}`)).json(),
    ).toEqual(row);
    expect(forbiddenCalls).toEqual([]);
    await settleScreenshot(page);
    await page.screenshot({
      path: info.outputPath("linked-real-server-failure.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
  });
});
