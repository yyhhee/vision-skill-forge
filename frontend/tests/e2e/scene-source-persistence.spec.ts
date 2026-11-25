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
import { UnifiedPage } from "./UnifiedPage";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { testOrigin } from "../testOrigin";
import type { UploadedImage } from "../../src/data/imageRuns";

const sourceA =
  "C:/yhe_user/detection_project/vision_skill/data/acceptance_media/generated/P09_helmet_in_hand_not_worn.png";
const sourceB =
  "C:/yhe_user/detection_project/vision_skill/data/acceptance_media/generated/shared_normal_highway.png";
const forbiddenCalls = new WeakMap<BrowserContext, string[]>();

async function getSaved(request: APIRequestContext, id: string) {
  const response = await request.get(`${qaAuthoring}/skills/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function noModelCalls(context: BrowserContext, calls: string[]) {
  await isolateAuthoring(context);
  for (const path of ["generate", "image-runs"])
    await context.route(`**/api/authoring/${path}`, (route) => {
      if (route.request().method() === "POST") {
        calls.push(route.request().url());
        return route.abort();
      }
      return route.fallback();
    });
}

class SceneSourcePage {
  constructor(readonly page: Page) {}
  get scene() {
    return this.page.getByRole("region", { name: "场景预览", exact: true });
  }
  get image() {
    return this.scene
      .getByRole("img", { name: "原图归一化标注画布", exact: true })
      .locator("image");
  }
  get settings() {
    return this.scene.locator("details").filter({
      has: this.page.getByText("场景与标注设置", { exact: true }),
    });
  }
  async settingsOpen(open: boolean) {
    const isOpen = await this.settings.getAttribute("open");
    if ((isOpen !== null) !== open)
      await this.scene.getByText("场景与标注设置", { exact: true }).click();
  }
  async source(file: string) {
    const metadata = await this.upload(() =>
      this.page.getByLabel("标注图片", { exact: true }).setInputFiles(file),
    );
    await expect(this.scene).toContainText(basename(file));
    return metadata;
  }
  async upload(action: () => Promise<void>) {
    let complete!: (response: {
      status: number;
      metadata: UploadedImage;
    }) => void;
    const uploaded = new Promise<{
      status: number;
      metadata: UploadedImage;
    }>((resolve) => {
      complete = resolve;
    });
    // Capture the real APIResponse while passing it through unchanged. Browser
    // response bodies can be evicted from Chromium's inspector cache after routing.
    const forward = async (route: Route) => {
      const response = await route.fetch({ url: `${qaAuthoring}/media` });
      const metadata = await response.json();
      await route.fulfill({ response });
      complete({ status: response.status(), metadata });
    };
    await this.page.route("**/api/authoring/media", forward);
    await action();
    const { status, metadata } = await uploaded;
    await this.page.unroute("**/api/authoring/media", forward);
    expect(status, JSON.stringify(metadata)).toBe(201);
    await expect(this.image).toHaveAttribute(
      "href",
      /^(blob:|\/api\/authoring\/media\/)/,
    );
    return metadata;
  }
  async drawRegion() {
    await this.scene
      .getByRole("button", { name: "添加区域", exact: true })
      .click();
    await this.scene
      .getByRole("button", { name: "开始标注", exact: true })
      .click();
    const box = await this.image.boundingBox();
    expect(box).not.toBeNull();
    for (const [x, y] of [
      [0.12, 0.14],
      [0.84, 0.14],
      [0.84, 0.88],
      [0.12, 0.88],
    ])
      await this.image.click({
        position: { x: box!.width * x, y: box!.height * y },
      });
    await this.scene
      .getByRole("button", { name: "标注完成", exact: true })
      .click();
    await expect(this.scene).toContainText("已标记完成");
  }
  async saved() {
    const id = this.page
      .url()
      .match(/\/skills\/(skill_[0-9a-f]{32})\/editor/)?.[1];
    expect(id).toBeTruthy();
    const response = this.page.waitForResponse(
      (r) =>
        r.url().endsWith(`/api/authoring/skills/${id}`) &&
        r.request().method() === "PUT",
    );
    await new AuthoringPage(this.page).save();
    const saved = await response;
    expect(saved.status()).toBe(200);
    return getSaved(this.page.request, id!);
  }
  async restored(name: string, width: number, height: number) {
    await expect(this.scene).toContainText(name);
    await expect(this.image).toHaveAttribute(
      "href",
      /^(blob:|\/api\/authoring\/media\/)/,
    );
    const dimensions = await this.image.evaluate(
      async (element: SVGImageElement) => {
        const image = new Image();
        image.src = element.href.baseVal;
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight };
      },
    );
    expect(dimensions).toEqual({ width, height });
    await expect(this.scene).not.toContainText("重新选择标注原图");
  }
}

test.describe("saved scene source image on the real isolated backend", () => {
  test.skip(
    process.env.VSF_SCENE_SOURCE_E2E !== "1",
    "Opt-in6175 → isolated6177, no model inference",
  );
  test.beforeEach(async ({ context }) => {
    const calls: string[] = [];
    forbiddenCalls.set(context, calls);
    await noModelCalls(context, calls);
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(forbiddenCalls.get(context)).toEqual([]);
  });

  test("from blank: source upload + region + global save survive reload and a clean browser", async ({
    page,
    context,
    request,
  }, info) => {
    test.setTimeout(60000);
    const calls: string[] = [],
      errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        /\/api\/authoring\/(generate|image-runs)$/.test(
          new URL(r.url()).pathname,
        )
      )
        calls.push(r.url());
    });
    const uploadRequests: string[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "POST" &&
        new URL(r.url()).pathname === "/api/authoring/media"
      )
        uploadRequests.push(r.url());
    });
    const ui = new UnifiedPage(page);
    await ui.library();
    await ui.createBlank(`QA原图保存-${crypto.randomUUID()}`);
    await ui.closeSettings();
    const source = new SceneSourcePage(page);
    await expect(source.scene.locator("image,img,video")).toHaveCount(0);
    const metadata = await source.source(sourceA);
    await source.drawRegion();
    const saved = await source.saved();
    expect(saved.revision).toBe(2);
    expect(saved.document.scene_profiles).toHaveLength(1);
    const scene = saved.document.scene_profiles[0];
    const hash = createHash("sha256")
      .update(await readFile(sourceA))
      .digest("hex");
    expect(scene.media_fingerprint).toBe(hash);
    expect(scene.source_image).toEqual({
      media_id: metadata.media_id,
      sha256: hash,
      pixel_image_sha256: metadata.pixel_image_sha256,
      width: metadata.width,
      height: metadata.height,
      name: basename(sourceA),
    });
    expect(scene.collections[0].completed).toBe(true);
    expect(scene.collections[0].items[0].geometry.points).toHaveLength(4);
    const history = await request.get(
      `${qaAuthoring}/image-runs?skill_id=${saved.skill_id}`,
    );
    expect(await history.json()).toEqual([]);
    expect(uploadRequests).toHaveLength(1);
    await page.reload();
    await source.restored(basename(sourceA), metadata.width, metadata.height);
    await expect(source.scene).toContainText("已标记完成");
    expect(uploadRequests).toHaveLength(1);
    expect(await getSaved(request, saved.skill_id)).toEqual(saved);
    await page.evaluate(async () => document.fonts.ready);
    await page.screenshot({
      path: info.outputPath("saved-scene-source-reloaded.png"),
      fullPage: false,
    });
    const fresh = await context.browser()!.newContext({
      baseURL: testOrigin,
      viewport: { width: 1513, height: 1040 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
    });
    try {
      await noModelCalls(fresh, calls);
      const second = await fresh.newPage();
      await second.goto(`/skills/${saved.skill_id}/editor`);
      expect(await second.evaluate(() => Object.keys(localStorage))).toEqual(
        [],
      );
      await new SceneSourcePage(second).restored(
        basename(sourceA),
        metadata.width,
        metadata.height,
      );
      expect(await getSaved(request, saved.skill_id)).toEqual(saved);
      await second.screenshot({
        path: info.outputPath("saved-source-clean-context.png"),
        fullPage: false,
      });
    } finally {
      await fresh.unrouteAll({ behavior: "wait" });
      await fresh.close();
    }
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);
    await info.attach("unchanged-saved-scene-and-media", {
      body: JSON.stringify(
        {
          saved,
          metadata,
          sourceA,
          hash,
          uploadRequests: uploadRequests.length,
          modelCalls: calls.length,
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });

  test("different image blocks save until explicitly assigned to a new scene; both sources survive reload without changing the run choice", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const ui = new UnifiedPage(page);
    await ui.library();
    await ui.createBlank(`QA多场景原图-${crypto.randomUUID()}`);
    await ui.closeSettings();
    const source = new SceneSourcePage(page);
    const firstMedia = await source.source(sourceA);
    await source.drawRegion();
    const first = await source.saved();
    const originalScene = structuredClone(first.document.scene_profiles[0]);
    const subsequentSaves: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        request.url().endsWith(`/api/authoring/skills/${first.skill_id}`)
      )
        subsequentSaves.push(request.url());
    });
    const secondMedia = await source.source(sourceB);
    await expect(source.scene.getByRole("alert")).toContainText(
      "当前图片与此场景原图不一致",
    );
    expect(await getSaved(request, first.skill_id)).toEqual(first);
    await expect(
      source.scene.getByRole("button", { name: "继续标注", exact: true }),
    ).toBeDisabled();
    await page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    await expect(
      page.getByRole("alert").filter({ hasText: "当前技能未覆盖" }),
    ).toBeVisible();
    expect(subsequentSaves).toEqual([]);
    expect(await getSaved(request, first.skill_id)).toEqual(first);
    await source.settingsOpen(true);
    await source.settings
      .getByRole("button", { name: "新建标注场景", exact: true })
      .click();
    const second = await source.saved();
    expect(subsequentSaves).toHaveLength(1);
    expect(second.document.scene_profiles).toHaveLength(2);
    expect(second.document.scene_profiles[0]).toEqual(originalScene);
    const secondScene = second.document.scene_profiles[1];
    expect(secondScene.source_image.media_id).toBe(secondMedia.media_id);
    expect(secondScene.media_fingerprint).toBe(secondMedia.sha256);
    expect(secondScene.collections).toEqual([]);
    expect(second.document.active_scene_profile_id).toBe(
      first.document.active_scene_profile_id,
    );
    const choose = source.settings.getByRole("combobox", {
      name: "当前标注场景",
      exact: true,
    });
    await choose.selectOption(originalScene.scene_profile_id);
    await source.restored(
      basename(sourceA),
      firstMedia.width,
      firstMedia.height,
    );
    await expect(source.scene).toContainText("已标记完成");
    await choose.selectOption(secondScene.scene_profile_id);
    await source.restored(
      basename(sourceB),
      secondMedia.width,
      secondMedia.height,
    );
    await expect(source.scene).not.toContainText("已标记完成");
    expect(await getSaved(request, first.skill_id)).toEqual(second);
    await page.reload();
    await source.restored(
      basename(sourceA),
      firstMedia.width,
      firstMedia.height,
    );
    await expect(source.scene).toContainText("已标记完成");
    await source.settingsOpen(true);
    await choose.selectOption(secondScene.scene_profile_id);
    await source.restored(
      basename(sourceB),
      secondMedia.width,
      secondMedia.height,
    );
    await expect(source.scene).not.toContainText("已标记完成");
    expect(await getSaved(request, first.skill_id)).toEqual(second);
    expect(subsequentSaves).toHaveLength(1);
    await info.attach("two-independent-source-bindings", {
      body: JSON.stringify(second, null, 2),
      contentType: "application/json",
    });
  });

  test("unavailable saved source is explicit and retains the reference and geometry while an ordinary draft edit can still be saved", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const ui = new UnifiedPage(page);
    await ui.library();
    await ui.createBlank(`QA原图故障-${crypto.randomUUID()}`);
    await ui.closeSettings();
    const source = new SceneSourcePage(page);
    const uploaded = await source.source(sourceA);
    await source.drawRegion();
    const saved = await source.saved();
    await page.route(`**/api/authoring/media/${uploaded.media_id}`, (route) =>
      route.fulfill({ status: 404, json: { detail: "测试缺失原图" } }),
    );
    await page.reload();
    await expect(source.scene.getByRole("alert")).toContainText(
      "已保存原图无法读取",
    );
    await expect(source.scene.locator("image,img,video")).toHaveCount(0);
    expect(await getSaved(request, saved.skill_id)).toEqual(saved);
    await ui.openSettings();
    await page
      .getByLabel("说明（可留空）", { exact: true })
      .fill("原图缺失时保留标注与引用，不伪装成完成");
    const changed = await source.saved();
    expect(changed.document.scene_profiles).toEqual(
      saved.document.scene_profiles,
    );
    expect(changed.revision).toBe(3);
    await ui.closeSettings();
    await expect(source.scene.getByRole("alert")).toContainText(
      "已保存原图无法读取",
    );
    await page.unroute(`**/api/authoring/media/${uploaded.media_id}`);
    await source.scene
      .getByRole("button", { name: "重新读取已保存原图", exact: true })
      .click();
    await source.restored(basename(sourceA), uploaded.width, uploaded.height);
    expect(await getSaved(request, saved.skill_id)).toEqual(changed);
    await info.attach("missing-source-retains-geometry-and-can-recover", {
      body: JSON.stringify(changed, null, 2),
      contentType: "application/json",
    });
  });

  test("failed upload blocks save; retry retains the selected file, and cancel restores the saved source", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(45000);
    const ui = new UnifiedPage(page);
    await ui.library();
    await ui.createBlank(`QA原图重试-${crypto.randomUUID()}`);
    await ui.closeSettings();
    const source = new SceneSourcePage(page);
    const skillId = page
      .url()
      .match(/\/skills\/(skill_[0-9a-f]{32})\/editor/)![1];
    const before = await getSaved(request, skillId);
    const mutations: string[] = [];
    page.on("request", (r) => {
      if (
        r.method() === "PUT" &&
        r.url().endsWith(`/api/authoring/skills/${skillId}`)
      )
        mutations.push(r.url());
    });
    const failedBodies: Buffer[] = [];
    const failUpload = async (route: Route) => {
      failedBodies.push(route.request().postDataBuffer()!);
      await route.fulfill({
        status: 503,
        json: { detail: "测试上传暂不可用" },
      });
    };
    await page.route("**/api/authoring/media", failUpload);
    await page.getByLabel("标注图片", { exact: true }).setInputFiles(sourceA);
    await expect(source.scene.getByRole("alert")).toContainText(
      "原图尚未关联成功",
    );
    expect(failedBodies).toHaveLength(1);
    expect(failedBodies[0].includes(await readFile(sourceA))).toBe(true);
    await page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    await expect(
      page.getByRole("alert").filter({ hasText: "当前技能未覆盖" }),
    ).toBeVisible();
    expect(mutations).toEqual([]);
    expect(await getSaved(request, skillId)).toEqual(before);
    await page.unroute("**/api/authoring/media", failUpload);
    const uploaded = await source.upload(() =>
      source.scene
        .getByRole("button", { name: "重新上传原图", exact: true })
        .click(),
    );
    await expect(
      source.scene.getByRole("button", { name: "重新上传原图", exact: true }),
    ).toHaveCount(0);
    const saved = await source.saved();
    const originalHash = createHash("sha256")
      .update(await readFile(sourceA))
      .digest("hex");
    expect(saved.revision).toBe(2);
    expect(saved.document.scene_profiles).toHaveLength(1);
    expect(saved.document.scene_profiles[0].source_image).toEqual({
      media_id: uploaded.media_id,
      sha256: originalHash,
      pixel_image_sha256: uploaded.pixel_image_sha256,
      width: uploaded.width,
      height: uploaded.height,
      name: basename(sourceA),
    });
    expect(saved.document.scene_profiles[0].collections).toEqual([]);
    expect(mutations).toHaveLength(1);
    await page.route("**/api/authoring/media", failUpload);
    await page.getByLabel("标注图片", { exact: true }).setInputFiles(sourceB);
    await expect(
      source.scene.getByRole("alert").filter({ hasText: "原图尚未关联成功" }),
    ).toBeVisible();
    expect(failedBodies).toHaveLength(2);
    expect(failedBodies[1].includes(await readFile(sourceB))).toBe(true);
    expect(await getSaved(request, skillId)).toEqual(saved);
    await source.scene
      .getByRole("button", { name: "放弃本次图片选择", exact: true })
      .click();
    await source.restored(basename(sourceA), uploaded.width, uploaded.height);
    await expect(
      source.scene.getByRole("button", { name: "重新上传原图", exact: true }),
    ).toHaveCount(0);
    expect(await getSaved(request, skillId)).toEqual(saved);
    expect(mutations).toHaveLength(1);
    await page.unroute("**/api/authoring/media", failUpload);
    await info.attach("failed-upload-retry-and-cancel", {
      body: JSON.stringify(
        {
          before,
          saved,
          failedUploads: failedBodies.length,
          saveRequests: mutations.length,
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });
});
