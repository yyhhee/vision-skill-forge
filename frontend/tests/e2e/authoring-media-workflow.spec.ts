import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
  type Route,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { SavedAuthoring } from "../../src/data/authoringApi";
import type { UploadedImage } from "../../src/data/imageRuns";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import { testOrigin } from "../testOrigin";

const imagePath = fileURLToPath(
  new URL(
    "../../../data/acceptance_media/generated/P09_helmet_in_hand_not_worn.png",
    import.meta.url,
  ),
);
const modelCalls = new WeakMap<BrowserContext, string[]>();

async function isolateWithoutInference(context: BrowserContext) {
  const calls: string[] = [];
  modelCalls.set(context, calls);
  await isolateAuthoring(context);
  for (const endpoint of ["generate", "image-runs", "video-runs"]) {
    await context.route(`**/api/authoring/${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      calls.push(
        `${route.request().method()} ${new URL(route.request().url()).pathname}`,
      );
      return route.abort("blockedbyclient");
    });
  }
}

async function getSaved(
  request: APIRequestContext,
  id: string,
): Promise<SavedAuthoring> {
  const response = await request.get(`${qaAuthoring}/skills/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

class MediaWorkflowPage {
  constructor(
    readonly page: Page,
    readonly request: APIRequestContext,
  ) {}
  get scene() {
    return this.page.getByRole("region", { name: "场景预览", exact: true });
  }
  get sidebar() {
    return this.scene.getByRole("complementary", {
      name: "场景与区域设置",
      exact: true,
    });
  }
  get canvas() {
    return this.scene.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
  }
  get image() {
    return this.canvas.locator("image");
  }
  get settings() {
    return this.page.getByRole("region", {
      name: "检测设置",
      exact: true,
    });
  }
  get id() {
    const id = this.page
      .url()
      .match(/\/skills\/(skill_[0-9a-f]{32})\/editor/)?.[1];
    expect(id).toBeTruthy();
    return id!;
  }
  async create(name: string) {
    const library = new UnifiedPage(this.page);
    await library.library();
    await library.createBlank(`${name}-${crypto.randomUUID()}`);
    await library.closeSettings();
    return getSaved(this.request, this.id);
  }
  async sceneTab() {
    await this.page
      .getByRole("button", { name: "画面与区域", exact: true })
      .click();
    await expect(this.sidebar).toBeVisible();
  }
  async settingsTab() {
    await this.page
      .getByRole("button", { name: "检测设置", exact: true })
      .click();
    await expect(this.settings).toBeVisible();
  }
  async save() {
    const completed = this.page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === `/api/authoring/skills/${this.id}`,
    );
    await this.page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    expect((await completed).status()).toBe(200);
    await expect(
      this.page.getByRole("status").filter({ hasText: "已保存到服务器" }),
    ).toBeVisible();
    return getSaved(this.request, this.id);
  }
  async drawRegion() {
    await this.scene
      .getByRole("button", { name: "添加区域", exact: true })
      .click();
    await this.sidebar
      .getByLabel("资源名称", { exact: true })
      .fill("人工绘制区域");
    await expect(this.canvas).toHaveAttribute("data-drawing", "true");
    await this.image.scrollIntoViewIfNeeded();
    const box = await this.image.boundingBox();
    expect(box).not.toBeNull();
    const points = [
      [0.15, 0.15],
      [0.82, 0.15],
      [0.82, 0.85],
      [0.15, 0.85],
    ];
    for (const [x, y] of points)
      await this.image.click({
        position: { x: box!.width * x, y: box!.height * y },
      });
    await this.scene
      .getByRole("button", { name: "标注完成", exact: true })
      .click();
    await expect(this.canvas).toHaveAttribute("data-drawing", "false");
    await expect(
      this.sidebar.getByRole("button", {
        name: "选择资源：人工绘制区域",
        exact: true,
      }),
    ).toContainText("已绘制");
    return points;
  }
  async openSettingsDetail(name: string) {
    const summary = this.settings.getByText(name, { exact: true });
    const details = summary.locator("..");
    if ((await details.getAttribute("open")) === null) await summary.click();
  }
}

test.describe("real isolated media authoring without model calls", () => {
  test.skip(
    process.env.VSF_MEDIA_WORKFLOW_E2E !== "1",
    "Opt-in6175 → isolated6177; creates only new QA skills and never infers",
  );
  test.beforeEach(async ({ context }) => {
    expect(testOrigin).toBe("http://127.0.0.1:6175");
    await isolateWithoutInference(context);
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(modelCalls.get(context)).toEqual([]);
  });

  test("verification upload → explicit new annotation scene → draw → save → reload restores the same original and region", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const uploads: string[] = [];
    page.on("request", (req) => {
      if (
        req.method() === "POST" &&
        new URL(req.url()).pathname === "/api/authoring/media"
      )
        uploads.push(req.url());
    });
    const ui = new MediaWorkflowPage(page, request);
    const initial = await ui.create("QA图片转标注闭环");
    expect(initial.document.scene_profiles).toEqual([]);
    expect(initial.document.resources).toEqual([]);
    await page
      .getByRole("button", { name: "图片验证（真实）", exact: true })
      .click();
    let resolveUpload!: (value: {
      status: number;
      media: UploadedImage;
    }) => void;
    const uploaded = new Promise<{ status: number; media: UploadedImage }>(
      (resolve) => {
        resolveUpload = resolve;
      },
    );
    // Read the actual isolated response before forwarding it. Chromium may evict
    // routed upload bodies from the inspector cache even when read immediately.
    const captureUpload = async (route: Route) => {
      const response = await route.fetch({
        url: route
          .request()
          .url()
          .replace("/api/authoring", "/api/authoring-qa"),
      });
      const result = {
        status: response.status(),
        media: (await response.json()) as UploadedImage,
      };
      await route.fulfill({ response });
      resolveUpload(result);
    };
    await page.route("**/api/authoring/media", captureUpload);
    await page.getByLabel(/上传验证图片/).setInputFiles(imagePath);
    const result = await uploaded;
    await page.unroute("**/api/authoring/media", captureUpload);
    expect(result.status).toBe(201);
    const metadata = result.media;
    await expect(
      page.getByRole("img", {
        name: "本次上传并完成方向归一化的真实图片",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
    expect(await getSaved(request, initial.skill_id)).toEqual(initial);
    await page
      .getByRole("button", { name: "在这张图片上添加区域", exact: true })
      .click();
    await expect(ui.sidebar).toBeVisible();
    await expect(ui.image).toHaveAttribute("href", /^blob:/);
    await expect(
      ui.sidebar.getByRole("combobox", { name: "当前标注场景", exact: true }),
    ).toHaveValue(/scene_/);
    await expect(
      ui.scene.getByText("场景设置", { exact: true }).locator(".."),
    ).not.toHaveAttribute("open", "");
    await expect(ui.scene).toContainText("当前技能没有区域或方向要求");
    expect(await getSaved(request, initial.skill_id)).toEqual(initial);
    const expectedPoints = await ui.drawRegion();
    const saved = await ui.save();
    expect(saved.revision).toBe(initial.revision + 1);
    expect(saved.document.scene_profiles).toHaveLength(1);
    expect(saved.document.resources).toHaveLength(1);
    const scene = saved.document.scene_profiles[0];
    expect(saved.document.active_scene_profile_id).toBe(scene.scene_profile_id);
    const hash = createHash("sha256")
      .update(await readFile(imagePath))
      .digest("hex");
    expect(scene.source_image).toEqual({
      media_id: metadata.media_id,
      sha256: hash,
      pixel_image_sha256: metadata.pixel_image_sha256,
      width: metadata.width,
      height: metadata.height,
      name: basename(imagePath),
    });
    expect(scene.source_video).toBeFalsy();
    expect(scene.media_fingerprint).toBe(hash);
    const collection = scene.collections[0];
    expect(collection.requirement_id).toBe(saved.document.resources[0].key);
    expect(collection.completed).toBe(true);
    expect(collection.items).toHaveLength(1);
    const geometry = collection.items[0].geometry;
    expect(geometry.source_width).toBe(metadata.width);
    expect(geometry.source_height).toBe(metadata.height);
    const points = geometry.points as number[][];
    for (let index = 0; index < expectedPoints.length; index++) {
      expect(points[index][0]).toBeCloseTo(expectedPoints[index][0], 2);
      expect(points[index][1]).toBeCloseTo(expectedPoints[index][1], 2);
    }
    await page.reload();
    await ui.sceneTab();
    await expect(ui.image).toHaveAttribute("href", /^blob:/);
    await expect(
      ui.sidebar.getByRole("button", {
        name: "选择资源：人工绘制区域",
        exact: true,
      }),
    ).toContainText("已绘制");
    await expect(ui.canvas).toHaveAttribute("data-drawing", "false");
    expect(await getSaved(request, initial.skill_id)).toEqual(saved);
    expect(uploads).toHaveLength(1);
    const decoded = await ui.image.evaluate(
      async (element: SVGImageElement) => {
        const image = new Image();
        image.src = element.href.baseVal;
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight };
      },
    );
    expect(decoded).toEqual({ width: metadata.width, height: metadata.height });
    await page.evaluate(async () => document.fonts.ready);
    const imageBox = await ui.image.boundingBox(),
      sidebarBox = await ui.sidebar.boundingBox();
    expect(sidebarBox!.x).toBeGreaterThan(imageBox!.x + imageBox!.width);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: info.outputPath("scene-workspace-1513.png"),
      fullPage: true,
    });
    const uploadButton = await ui.scene
      .getByLabel("标注图片", { exact: true })
      .locator("..")
      .boundingBox();
    expect(uploadButton!.height).toBeLessThanOrEqual(44);
    await ui.scene
      .getByRole("button", { name: "继续标注", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      ui.scene.getByRole("button", { name: "继续标注", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("scene-workspace-lower-1513.png"),
      fullPage: false,
    });
    await page.setViewportSize({ width: 900, height: 1040 });
    await expect(ui.image).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: info.outputPath("scene-workspace-900.png"),
      fullPage: true,
    });
    expect(errors).toEqual([]);
    await info.attach("saved-scene-binding-and-geometry", {
      body: JSON.stringify(
        {
          saved,
          uploads: uploads.length,
          forbiddenModelCalls: modelCalls.get(page.context()),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });

  test("image/video execution settings use the same draft save and reload without changing rules or starting inference", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const ui = new MediaWorkflowPage(page, request);
    await ui.create("QA推理设置保存重载");
    const base = new UnifiedPage(page);
    await base.openSettings();
    await page
      .getByRole("combobox", { name: "媒体能力", exact: true })
      .selectOption("both");
    await base.closeSettings();
    await new AuthoringPage(page).addTargets("person, car");
    await new AuthoringPage(page).closeInspector();
    const rules = await ui.save();
    await ui.settingsTab();
    await ui.settings
      .getByLabel("图像清晰度（像素）", { exact: true })
      .fill("1536");
    await ui.openSettingsDetail("高级设置");
    await ui.openSettingsDetail("查看小目标（切片）");
    await ui.settings
      .getByRole("checkbox", { name: "启用切片增强", exact: true })
      .check();
    await ui.settings
      .getByLabel("切片宽度（像素）", { exact: true })
      .fill("640");
    await ui.settings
      .getByLabel("切片高度（像素）", { exact: true })
      .fill("480");
    await ui.settings.getByLabel("横向覆盖（%）", { exact: true }).fill("25");
    await ui.settings.getByLabel("纵向覆盖（%）", { exact: true }).fill("30");
    await ui.settings
      .getByRole("checkbox", { name: "同时保留整图检测", exact: true })
      .uncheck();
    await ui.openSettingsDetail("重复框处理");
    await ui.settings
      .getByRole("combobox", { name: "框去重方式", exact: true })
      .selectOption("ios");
    await ui.settings
      .getByLabel("去重阈值（0–1）", { exact: true })
      .fill("0.6");
    await ui.settings
      .getByRole("combobox", { name: "重复框保留方式", exact: true })
      .selectOption("first");
    await ui.openSettingsDetail("检测提示词");
    await expect(
      ui.settings.getByRole("textbox", {
        name: "当前检测目标短语",
        exact: true,
      }),
    ).toHaveValue("Detect person, car");
    await ui.settings
      .getByRole("textbox", {
        name: "自定义检测提示词（留空使用默认）",
        exact: true,
      })
      .fill("Detect car, person");
    await ui.settings.getByLabel("每秒检测几帧", { exact: true }).fill("2.5");
    await ui.settings
      .getByLabel("本次最多检测多久（秒）", { exact: true })
      .fill("12");
    await ui.openSettingsDetail("视频检测上限");
    await ui.settings.getByLabel("最多检测帧数", { exact: true }).fill("25");
    const saved = await ui.save();
    expect(saved.document.execution_settings).toEqual({
      sample_fps: 2.5,
      max_video_seconds: 12,
      max_frames: 25,
      max_side: 1536,
      tile_enabled: true,
      tile_width: 640,
      tile_height: 480,
      overlap_x: 0.25,
      overlap_y: 0.3,
      include_full_frame: false,
      dedup_metric: "ios",
      dedup_threshold: 0.6,
      dedup_keep: "first",
      prompt_override: "Detect car, person",
      repetition_penalty: 1.05,
    });
    expect(saved.document.branches).toEqual(rules.document.branches);
    expect(saved.document.results).toEqual(rules.document.results);
    await page.reload();
    await ui.settingsTab();
    await ui.openSettingsDetail("高级设置");
    await ui.openSettingsDetail("查看小目标（切片）");
    await expect(
      ui.settings.getByLabel("图像清晰度（像素）", { exact: true }),
    ).toHaveValue("1536");
    await expect(
      ui.settings.getByRole("checkbox", { name: "启用切片增强", exact: true }),
    ).toBeChecked();
    await expect(
      ui.settings.getByLabel("切片高度（像素）", { exact: true }),
    ).toHaveValue("480");
    await expect(
      ui.settings.getByLabel("横向覆盖（%）", { exact: true }),
    ).toHaveValue("25");
    await expect(
      ui.settings.getByLabel("纵向覆盖（%）", { exact: true }),
    ).toHaveValue("30");
    await ui.openSettingsDetail("重复框处理");
    await expect(
      ui.settings.getByRole("combobox", { name: "框去重方式", exact: true }),
    ).toHaveValue("ios");
    await expect(
      ui.settings.getByRole("combobox", {
        name: "重复框保留方式",
        exact: true,
      }),
    ).toHaveValue("first");
    await ui.openSettingsDetail("检测提示词");
    await expect(
      ui.settings.getByRole("textbox", {
        name: "自定义检测提示词（留空使用默认）",
        exact: true,
      }),
    ).toHaveValue("Detect car, person");
    await expect(
      ui.settings.getByLabel("每秒检测几帧", { exact: true }),
    ).toHaveValue("2.5");
    await expect(
      ui.settings.getByLabel("本次最多检测多久（秒）", { exact: true }),
    ).toHaveValue("12");
    await ui.openSettingsDetail("视频检测上限");
    await expect(
      ui.settings.getByLabel("最多检测帧数", { exact: true }),
    ).toHaveValue("25");
    expect(await getSaved(request, ui.id)).toEqual(saved);
    await page.evaluate(async () => document.fonts.ready);
    for (const name of ["启用切片增强", "同时保留整图检测"]) {
      const checkbox = ui.settings.getByRole("checkbox", { name, exact: true });
      const labelBox = await checkbox.locator("..").boundingBox();
      expect(labelBox!.height).toBeLessThanOrEqual(36);
    }
    await ui.settings
      .getByRole("heading", { name: "检测设置", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("execution-settings-upper.png"),
      fullPage: false,
    });
    await ui.settings
      .getByLabel("最多检测帧数", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("execution-settings-restored.png"),
      fullPage: true,
    });
    await info.attach("saved-execution-settings", {
      body: JSON.stringify(
        {
          skill_id: saved.skill_id,
          revision: saved.revision,
          execution_settings: saved.document.execution_settings,
          forbiddenModelCalls: modelCalls.get(page.context()),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });
});
