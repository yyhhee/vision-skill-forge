import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import type { SavedAuthoring } from "../../src/data/authoringApi";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import { testOrigin } from "../testOrigin";

type Example = {
  id: string;
  display_name: string;
  saved_template: {
    existing_skill_id: string | null;
    configuration_status: string;
    known_limits: string[];
  };
};
const deniedModels = new WeakMap<BrowserContext, string[]>();

class SavedExamplePage {
  constructor(
    readonly page: Page,
    readonly request: APIRequestContext,
  ) {}
  id() {
    const id = new URL(this.page.url()).pathname.match(
      /\/skills\/(skill_[a-f0-9]{32})\/editor$/,
    )?.[1];
    expect(id).toBeTruthy();
    return id!;
  }
  async examples(): Promise<Example[]> {
    const response = await this.request.get(`${qaAuthoring}/examples`);
    expect(response.status()).toBe(200);
    return (await response.json()).items;
  }
  async read(id = this.id()): Promise<SavedAuthoring> {
    const response = await this.request.get(`${qaAuthoring}/skills/${id}`);
    expect(response.status()).toBe(200);
    return response.json();
  }
  async library() {
    await new UnifiedPage(this.page).library();
  }
  async cases() {
    await this.library();
    await new UnifiedPage(this.page).cases();
  }
  async openExample(id: string, copy = false) {
    await this.cases();
    const card = new UnifiedPage(this.page).case(id);
    const initial = (await this.examples()).find((entry) => entry.id === id)!;
    await card
      .getByRole("button", {
        name: copy
          ? "新建副本"
          : initial.saved_template.existing_skill_id
            ? "继续编辑"
            : "加载技能",
        exact: true,
      })
      .click();
    await expect(this.page).toHaveURL(/\/skills\/skill_[a-f0-9]{32}\/editor$/);
    await expect(
      this.page.getByRole("button", { name: "画面与区域", exact: true }),
    ).toBeVisible();
    return this.read();
  }
  async save() {
    const id = this.id();
    const response = this.page.waitForResponse(
      (row) =>
        row.request().method() === "PUT" &&
        new URL(row.url()).pathname === `/api/authoring/skills/${id}`,
    );
    await this.page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    expect((await response).status()).toBe(200);
    await expect(
      this.page.getByRole("status").filter({ hasText: "已保存到服务器" }),
    ).toBeVisible();
    return this.read();
  }
  async check(media: "image" | "video") {
    await this.page
      .getByRole("button", {
        name: media === "image" ? "图片验证（真实）" : "视频验证（真实）",
        exact: true,
      })
      .click();
    const response = this.page.waitForResponse(
      (row) =>
        row.request().method() === "POST" &&
        new URL(row.url()).pathname === "/api/authoring/compile",
    );
    await this.page
      .getByRole("button", { name: /^(检查配置|重新检查配置|保存并检查配置)$/ })
      .click();
    const row = await response;
    expect(row.status()).toBe(200);
    const report = await row.json();
    expect(report.models_called).toBe(false);
    return report;
  }
  async rename(name: string) {
    const common = new UnifiedPage(this.page);
    await common.openSettings();
    await this.page.getByLabel("技能名称", { exact: true }).fill(name);
    await common.closeSettings();
  }
  async assertFits(width: number) {
    await this.page.setViewportSize({ width, height: 1040 });
    expect(
      await this.page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const create = await this.page
      .getByRole("banner")
      .getByRole("button", { name: "新建技能", exact: true })
      .boundingBox();
    expect(create).not.toBeNull();
    expect(create!.x).toBeGreaterThanOrEqual(0);
    expect(create!.x + create!.width).toBeLessThanOrEqual(width);
  }
}

test.describe("saved example reuse is a human operation, not regeneration", () => {
  test.skip(
    process.env.VSF_SAVED_EXAMPLES_E2E !== "1",
    "Explicit QA6177-only opt-in",
  );
  test.beforeEach(async ({ context }) => {
    expect(testOrigin).toBe("http://127.0.0.1:6175");
    await isolateAuthoring(context);
    const blocked: string[] = [];
    deniedModels.set(context, blocked);
    for (const endpoint of ["generate", "image-runs", "video-runs"])
      await context.route(`**/api/authoring/${endpoint}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        blocked.push(endpoint);
        return route.abort("blockedbyclient");
      });
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(deniedModels.get(context)).toEqual([]);
  });

  test("13 examples load complete saved rules, save human edits, reload and continue the same skill without calling an LLM", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(300000);
    const flow = new SavedExamplePage(page, request);
    const examples = await flow.examples();
    expect(examples).toHaveLength(13);
    const operations = [];
    for (const entry of examples) {
      expect(entry.saved_template).toBeTruthy();
      const initial = await flow.openExample(entry.id);
      expect(initial.document.reuse_origin).toMatchObject({
        kind: "bundled_example",
        source_id: entry.id,
      });
      expect(initial.document.branches.length).toBeGreaterThan(0);
      expect(initial.document.results.length).toBeGreaterThan(0);
      expect(
        initial.document.scene_profiles.some(
          (scene) => scene.source_image || scene.source_video,
        ),
      ).toBe(true);
      const media =
        initial.document.media_requirement === "video" ? "video" : "image";
      const compiled = await flow.check(media);
      expect(compiled.status, JSON.stringify(compiled.issues)).toBe("compiled");
      await flow.rename(
        `${initial.document.display_name.replace(/ · 复用审核$/, "")} · 复用审核`,
      );
      const edited = await flow.save();
      expect(edited.document.branches).toEqual(initial.document.branches);
      expect(edited.document.scene_profiles).toEqual(
        initial.document.scene_profiles,
      );
      expect(edited.document.execution_settings).toEqual(
        initial.document.execution_settings,
      );
      await page.reload();
      await expect(
        page.getByRole("button", { name: "技能设置", exact: true }),
      ).toBeVisible();
      expect(await flow.read()).toEqual(edited);
      const continued = await flow.openExample(entry.id);
      expect(continued).toEqual(edited);
      if (
        ["P01_fire_smoke", "P07_illegal_parking", "P08_road_debris"].includes(
          entry.id,
        )
      ) {
        await page
          .getByRole("button", { name: "画面与区域", exact: true })
          .click();
        await expect(
          page
            .getByRole("img", { name: "原图归一化标注画布", exact: true })
            .locator("image"),
        ).toHaveAttribute("href", /^blob:/);
        await page.screenshot({
          path: info.outputPath(`${entry.id}-loaded-and-reused.png`),
          fullPage: true,
        });
      }
      operations.push({
        case_id: entry.id,
        skill_id: edited.skill_id,
        revision: edited.revision,
        compile_status: compiled.status,
        complete_document_preserved: true,
      });
    }
    await flow.cases();
    for (const width of [1513, 900, 303]) {
      await flow.assertFits(width);
      await page.screenshot({
        path: info.outputPath(`saved-example-library-${width}.png`),
        fullPage: true,
      });
    }
    await info.attach("all-saved-example-roundtrips", {
      body: JSON.stringify(
        { operations, model_posts: deniedModels.get(page.context()) },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });

  test("P08 copy edits region, detector, output and settings through the UI, then reloads exactly while the original stays intact", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(120000);
    const flow = new SavedExamplePage(page, request);
    const original = await flow.openExample("P08_road_debris");
    const copy = await flow.openExample("P08_road_debris", true);
    expect(copy.skill_id).not.toBe(original.skill_id);
    expect(copy.document.branches).toEqual(original.document.branches);
    await flow.rename(`道路异物 · 手动复用 ${crypto.randomUUID().slice(0, 8)}`);
    await page.getByRole("button", { name: "画面与区域", exact: true }).click();
    const scene = page.getByRole("region", {
      name: "服务端场景标注",
      exact: true,
    });
    const canvas = scene.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    const image = canvas.locator("image");
    await expect(image).toHaveAttribute("href", /^blob:/);
    const resource = copy.document.resources.find(
      (entry) => entry.resource_type === "region",
    )!;
    await scene
      .getByRole("button", { name: `选择资源：${resource.name}`, exact: true })
      .click();
    await scene
      .getByRole("button", { name: "清空当前实例重画", exact: true })
      .click();
    await expect(canvas).toHaveAttribute("data-drawing", "true");
    const box = await image.boundingBox();
    expect(box).not.toBeNull();
    for (const [x, y] of [
      [0.12, 0.15],
      [0.88, 0.15],
      [0.88, 0.88],
      [0.12, 0.88],
    ])
      await image.click({
        position: { x: box!.width * x, y: box!.height * y },
      });
    await scene.getByRole("button", { name: "标注完成", exact: true }).click();
    await page.getByRole("button", { name: "检测设置", exact: true }).click();
    await page.getByLabel("图像清晰度（像素）", { exact: true }).fill("960");
    await page.getByRole("button", { name: "判定与输出", exact: true }).click();
    const output = copy.document.results[0];
    const outputGroup = page.getByRole("group", {
      name: output.name,
      exact: true,
    });
    await outputGroup
      .getByRole("textbox", { name: "输出名称", exact: true })
      .fill("道路范围内结果 · 人工复用");
    await page.getByRole("button", { name: "条件与画布", exact: true }).click();
    const detector = copy.document.branches
      .flatMap((branch) => branch.conditions)
      .find((condition) => condition.capability_id === "target.detect")!;
    await page
      .getByRole("button", { name: `编辑条件：${detector.name}`, exact: true })
      .click();
    await page
      .getByLabel("条件名称", { exact: true })
      .fill(`${detector.name} · 人工检查`);
    await page
      .getByRole("button", { name: "关闭编辑面板", exact: true })
      .click();
    const saved = await flow.save();
    expect(saved.document.execution_settings?.max_side).toBe(960);
    expect(saved.document.results[0].name).toBe("道路范围内结果 · 人工复用");
    expect(saved.document.scene_profiles).not.toEqual(
      copy.document.scene_profiles,
    );
    expect((await flow.check("image")).status).toBe("compiled");
    await page.reload();
    await expect(
      page.getByRole("button", { name: "技能设置", exact: true }),
    ).toBeVisible();
    expect(await flow.read()).toEqual(saved);
    expect(await flow.read(original.skill_id)).toEqual(original);
    await flow.library();
    const card = page.getByRole("article", {
      name: `技能：${saved.document.display_name}`,
      exact: true,
    });
    await card.getByRole("button", { name: "另存副本", exact: true }).click();
    const dialog = page.getByRole("dialog", {
      name: "另存技能副本",
      exact: true,
    });
    await dialog
      .getByLabel("副本名称", { exact: true })
      .fill("道路异物 · 下一现场复用");
    await dialog.getByRole("button", { name: "保存副本", exact: true }).click();
    await expect(page).toHaveURL(/\/skills\/skill_[a-f0-9]{32}\/editor$/);
    const second = await flow.read();
    expect(second.skill_id).not.toBe(saved.skill_id);
    expect(second.document.branches).toEqual(saved.document.branches);
    expect(second.document.scene_profiles).toEqual(
      saved.document.scene_profiles,
    );
    expect(second.document.execution_settings).toEqual(
      saved.document.execution_settings,
    );
    expect(await flow.read(saved.skill_id)).toEqual(saved);
    await page.screenshot({
      path: info.outputPath("P08-saved-skill-copy-restored.png"),
      fullPage: true,
    });
    await info.attach("P08-edit-save-copy-roundtrip", {
      body: JSON.stringify(
        {
          original,
          copy,
          saved,
          second,
          model_posts: deniedModels.get(page.context()),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });

  test("saved example library keeps the real primary actions visible at desktop and narrow widths", async ({
    page,
    request,
  }, info) => {
    const flow = new SavedExamplePage(page, request);
    await flow.cases();
    for (const width of [1513, 900, 303]) {
      await flow.assertFits(width);
      await page.screenshot({
        path: info.outputPath(`saved-example-library-final-${width}.png`),
        fullPage: true,
      });
    }
  });
});
