import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { SavedAuthoring } from "../../src/data/authoringApi";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import { testOrigin } from "../testOrigin";

const imageA = fileURLToPath(
  new URL(
    "../../../data/acceptance_media/generated/P01_water_vapor_confusion.png",
    import.meta.url,
  ),
);
const imageB = fileURLToPath(
  new URL(
    "../../../data/acceptance_media/generated/P01_storm_cloud_confusion.png",
    import.meta.url,
  ),
);
const forbiddenModelCalls = new WeakMap<BrowserContext, string[]>();

async function savedDraft(
  request: APIRequestContext,
  skillId: string,
): Promise<SavedAuthoring> {
  const response = await request.get(`${qaAuthoring}/skills/${skillId}`);
  expect(response.status()).toBe(200);
  return response.json();
}

function currentSkillId(page: Page) {
  const value = new URL(page.url()).pathname.match(
    /\/skills\/(skill_[a-f0-9]{32})\/editor$/,
  )?.[1];
  expect(value).toBeTruthy();
  return value!;
}

async function save(page: Page, request: APIRequestContext) {
  const skillId = currentSkillId(page);
  const completion = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname === `/api/authoring/skills/${skillId}`,
  );
  await page
    .getByRole("button", { name: "保存草稿到服务器", exact: true })
    .click();
  expect((await completion).status()).toBe(200);
  await expect(
    page.getByRole("status").filter({ hasText: "已保存到服务器" }),
  ).toBeVisible();
  return savedDraft(request, skillId);
}

async function createSkill(page: Page, media: "image" | "video" = "image") {
  const common = new UnifiedPage(page);
  await common.library();
  await common.createBlank(`QA界面操作闭环-${crypto.randomUUID()}`);
  if (media === "video")
    await page
      .getByRole("combobox", { name: "媒体能力", exact: true })
      .selectOption("video");
  await common.closeSettings();
  const authoring = new AuthoringPage(page);
  await authoring.addTargets("smoke");
  await authoring.closeInspector();
  await page.getByRole("button", { name: "判定与输出", exact: true }).click();
  await page.getByRole("button", { name: "添加业务输出", exact: true }).click();
  await page.getByRole("button", { name: "条件与画布", exact: true }).click();
}

async function validation(page: Page) {
  await page
    .getByRole("button", { name: "图片验证（真实）", exact: true })
    .click();
  return page.getByRole("region", { name: "真实图片验证", exact: true });
}

async function scene(page: Page) {
  await page.getByRole("button", { name: "画面与区域", exact: true }).click();
  const canvas = page.getByRole("img", {
    name: "原图归一化标注画布",
    exact: true,
  });
  await expect(canvas.locator("image")).toHaveAttribute("href", /^blob:/);
  return canvas;
}

async function drawCurrentRegion(page: Page, resourceName?: string) {
  const canvas = page.getByRole("img", {
    name: "原图归一化标注画布",
    exact: true,
  });
  await expect(canvas).toHaveAttribute("data-drawing", "true");
  if (resourceName)
    await page.getByLabel("资源名称", { exact: true }).fill(resourceName);
  const image = canvas.locator("image");
  await image.scrollIntoViewIfNeeded();
  const bounds = await image.boundingBox();
  expect(bounds).not.toBeNull();
  for (const [x, y] of [
    [0.15, 0.2],
    [0.8, 0.2],
    [0.8, 0.8],
    [0.15, 0.8],
  ]) {
    await image.click({
      position: { x: bounds!.width * x, y: bounds!.height * y },
    });
  }
  await page.getByRole("button", { name: "标注完成", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-drawing", "false");
}

async function openDetail(page: Page, name: string) {
  const summary = page.getByText(name, { exact: true });
  if ((await summary.locator("..").getAttribute("open")) === null)
    await summary.click();
}

async function noHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

test.describe("simple scene, validation and settings flows on isolated real storage", () => {
  test.skip(
    process.env.VSF_SCENE_USABILITY_E2E !== "1",
    "Explicit QA6177 opt-in only; never writes normal6176 or calls a model",
  );
  test.beforeEach(async ({ context, page }) => {
    expect(testOrigin).toBe("http://127.0.0.1:6175");
    await page.setViewportSize({ width: 1513, height: 1040 });
    await isolateAuthoring(context);
    const blocked: string[] = [];
    forbiddenModelCalls.set(context, blocked);
    for (const endpoint of ["generate", "image-runs", "video-runs"]) {
      await context.route(`**/api/authoring/${endpoint}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        blocked.push(endpoint);
        return route.abort("blockedbyclient");
      });
    }
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(forbiddenModelCalls.get(context)).toEqual([]);
  });

  test("test image → draw directly → reuse without upload → replace image explicitly → preserve the old scene and reload the new one", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(120000);
    const errors: string[] = [],
      uploads: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/authoring/media"
      )
        uploads.push(request.url());
    });
    const hashA = createHash("sha256")
      .update(await readFile(imageA))
      .digest("hex");
    const hashB = createHash("sha256")
      .update(await readFile(imageB))
      .digest("hex");
    expect(hashA).not.toBe(hashB);
    await createSkill(page);
    const skillId = currentSkillId(page);
    await save(page, request);
    let run = await validation(page);
    await run.getByLabel(/上传验证图片/).setInputFiles(imageA);
    await expect(
      run.getByRole("region", { name: "选择测试图片", exact: true }),
    ).toContainText(basename(imageA));
    await run
      .getByRole("button", { name: /在这张图片上添加区域|为这张图片标注场景/ })
      .click();
    let canvas = page.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    await expect(canvas.locator("image")).toHaveAttribute("href", /^blob:/);
    await page
      .locator(".authoring-scene-add-tools")
      .getByRole("button", { name: "添加区域", exact: true })
      .click();
    await drawCurrentRegion(page, "烟雾检查范围");
    await page
      .getByRole("button", { name: "用于检测条件", exact: true })
      .click();
    const binding = page.getByRole("dialog", {
      name: "用于检测条件",
      exact: true,
    });
    await binding
      .getByLabel("使用哪个结果", { exact: true })
      .selectOption({ label: "检测分支 1 / 检测目标" });
    await expect(binding.getByLabel("放在哪里", { exact: true })).toHaveValue(
      "__new_branch__",
    );
    await binding
      .getByRole("button", { name: "添加条件并在画布查看", exact: true })
      .click();
    await expect(binding).toBeHidden();
    await expect(page.getByLabel("条件名称", { exact: true })).toHaveValue(
      "烟雾检查范围 · 目标在区域内或外",
    );
    await new AuthoringPage(page).closeInspector();
    run = await validation(page);
    await expect(
      run.getByRole("region", { name: "选择测试图片", exact: true }),
    ).toContainText(basename(imageA));
    await expect(
      run
        .getByRole("region", { name: "选择测试图片", exact: true })
        .getByRole("img"),
    ).toBeVisible();
    expect(uploads).toHaveLength(1);
    const first = await save(page, request);
    expect(first.document.scene_profiles).toHaveLength(1);
    const oldScene = first.document.scene_profiles[0];
    expect(oldScene.source_image?.sha256).toBe(hashA);
    expect(oldScene.collections[0].completed).toBe(true);
    expect(oldScene.collections[0].items[0].geometry.points).toHaveLength(4);
    await run.getByRole("button", { name: "检查配置", exact: true }).click();
    await expect(
      run.getByRole("button", { name: "重新检查配置", exact: true }),
    ).toBeVisible();
    await expect(
      run.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();

    canvas = await scene(page);
    await page.getByLabel("标注图片", { exact: true }).setInputFiles(imageB);
    const replace = page.getByRole("button", {
      name: "在新图片上重新标注",
      exact: true,
    });
    await expect(replace).toBeVisible();
    await expect(canvas).toHaveAttribute("data-drawing", "false");
    await expect(
      page
        .locator(".authoring-scene-add-tools")
        .getByRole("button", { name: "添加区域", exact: true }),
    ).toBeDisabled();
    await page.screenshot({
      path: info.outputPath("01-replacement-explains-next-action.png"),
      fullPage: false,
    });
    await replace.click();
    await expect(canvas).toHaveAttribute("data-drawing", "true");
    await drawCurrentRegion(page);
    run = await validation(page);
    await expect(
      run.getByRole("region", { name: "选择测试图片", exact: true }),
    ).toContainText(basename(imageB));
    expect(uploads).toHaveLength(2);
    const second = await save(page, request);
    expect(second.document.scene_profiles).toHaveLength(2);
    expect(
      second.document.scene_profiles.find(
        (entry) => entry.scene_profile_id === oldScene.scene_profile_id,
      ),
    ).toEqual(oldScene);
    const active = second.document.scene_profiles.find(
      (entry) =>
        entry.scene_profile_id === second.document.active_scene_profile_id,
    )!;
    expect(active.scene_profile_id).not.toBe(oldScene.scene_profile_id);
    expect(active.source_image?.sha256).toBe(hashB);
    expect(active.collections[0].completed).toBe(true);
    expect(active.collections[0].items[0].geometry.points).toHaveLength(4);
    await page.reload();
    await scene(page);
    await expect(page.locator(".scene-workspace-filename")).toHaveText(
      basename(imageB),
    );
    expect(await savedDraft(request, skillId)).toEqual(second);
    expect(uploads).toHaveLength(2);
    await noHorizontalOverflow(page);
    await page.screenshot({
      path: info.outputPath("02-new-scene-restored.png"),
      fullPage: true,
    });
    await info.attach("real-saved-scene-roundtrip", {
      body: JSON.stringify(
        {
          first,
          second,
          uploads: uploads.length,
          forbiddenModelPosts: forbiddenModelCalls.get(page.context()),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    expect(errors).toEqual([]);
  });

  test("skill settings keep edits when closed, save explicitly and expose understandable common and advanced detection controls", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(120000);
    await createSkill(page, "video");
    const initial = await save(page, request);
    const common = new UnifiedPage(page);
    await common.openSettings();
    const dialog = page.getByRole("dialog", { name: "技能设置", exact: true });
    const nextName = `烟雾检查-${crypto.randomUUID().slice(0, 8)}`;
    await dialog.getByLabel("技能名称", { exact: true }).fill(nextName);
    await dialog
      .getByLabel("说明（可留空）", { exact: true })
      .fill("检查上传视频中的烟雾，人工确认效果。");
    const more = dialog
      .getByText("备份与更多操作", { exact: true })
      .locator("..");
    await expect(more).not.toHaveAttribute("open", "");
    for (const width of [1513, 900, 540, 320, 303]) {
      await page.setViewportSize({ width, height: 1040 });
      await expect(
        dialog.getByLabel("技能名称", { exact: true }),
      ).toBeInViewport();
      await expect(
        dialog.getByRole("button", { name: "保存修改", exact: true }),
      ).toBeInViewport();
      await noHorizontalOverflow(page);
      const box = await dialog.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      await page.screenshot({
        path: info.outputPath(`03-skill-settings-${width}.png`),
        fullPage: false,
      });
    }
    await common.closeSettings();
    expect(await savedDraft(request, initial.skill_id)).toEqual(initial);
    await common.openSettings();
    await expect(dialog.getByLabel("技能名称", { exact: true })).toHaveValue(
      nextName,
    );
    await expect(
      dialog.getByLabel("说明（可留空）", { exact: true }),
    ).toHaveValue("检查上传视频中的烟雾，人工确认效果。");
    const savedSettingsResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname ===
          `/api/authoring/skills/${initial.skill_id}`,
    );
    await dialog.getByRole("button", { name: "保存修改", exact: true }).click();
    expect((await savedSettingsResponse).status()).toBe(200);
    await expect(dialog).toBeHidden();
    const renamed = await savedDraft(request, initial.skill_id);
    expect(renamed.document.display_name).toBe(nextName);
    expect(renamed.document.description).toBe(
      "检查上传视频中的烟雾，人工确认效果。",
    );
    expect(renamed.document.branches).toEqual(initial.document.branches);

    await page.getByRole("button", { name: "检测设置", exact: true }).click();
    const settings = page.getByRole("region", {
      name: "检测设置",
      exact: true,
    });
    await expect(
      settings.getByRole("heading", { name: "检测设置", exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByLabel("图像清晰度（像素）", { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByLabel("每秒检测几帧", { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByLabel("本次最多检测多久（秒）", { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByText("高级设置", { exact: true }).locator(".."),
    ).not.toHaveAttribute("open", "");
    await expect(
      settings.getByRole("checkbox", { name: "启用切片增强", exact: true }),
    ).toBeHidden();
    await settings
      .getByLabel("图像清晰度（像素）", { exact: true })
      .fill("1536");
    await settings.getByLabel("每秒检测几帧", { exact: true }).fill("2.5");
    await settings
      .getByLabel("本次最多检测多久（秒）", { exact: true })
      .fill("12");
    await openDetail(page, "高级设置");
    await openDetail(page, "查看小目标（切片）");
    await settings
      .getByRole("checkbox", { name: "启用切片增强", exact: true })
      .check();
    await settings.getByLabel("切片宽度（像素）", { exact: true }).fill("512");
    await openDetail(page, "检测提示词");
    await settings
      .getByRole("textbox", {
        name: "自定义检测提示词（留空使用默认）",
        exact: true,
      })
      .fill("Detect smoke");
    await openDetail(page, "视频检测上限");
    await settings.getByLabel("最多检测帧数", { exact: true }).fill("25");
    const changed = await save(page, request);
    expect(changed.document.branches).toEqual(renamed.document.branches);
    expect(changed.document.execution_settings).toMatchObject({
      max_side: 1536,
      sample_fps: 2.5,
      max_video_seconds: 12,
      max_frames: 25,
      tile_enabled: true,
      tile_width: 512,
      prompt_override: "Detect smoke",
    });
    await page.reload();
    await page.getByRole("button", { name: "检测设置", exact: true }).click();
    await expect(settings.getByLabel("当前检测设置")).toContainText(
      "清晰度 1536 像素",
    );
    await expect(settings.getByLabel("当前检测设置")).toContainText(
      "每秒 2.5 帧，最多 12 秒",
    );
    await expect(settings.getByLabel("当前检测设置")).toContainText(
      "已开启小目标增强，已自定义检测词",
    );
    expect(await savedDraft(request, initial.skill_id)).toEqual(changed);
    for (const width of [1513, 900, 540, 320, 303]) {
      await page.setViewportSize({ width, height: 1040 });
      await noHorizontalOverflow(page);
      for (const control of [
        "视频验证",
        "编译检查（不运行）",
        "保存草稿到服务器",
      ]) {
        const button = page
          .getByRole("banner")
          .getByRole("button", { name: control, exact: true });
        await expect(button).toBeInViewport();
        const box = await button.boundingBox();
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      }
      await page.screenshot({
        path: info.outputPath(`04-simple-detection-settings-${width}.png`),
        fullPage: false,
      });
    }
    await info.attach("real-saved-settings-roundtrip", {
      body: JSON.stringify(
        {
          revision: changed.revision,
          document: changed.document,
          forbiddenModelPosts: forbiddenModelCalls.get(page.context()),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });
});
