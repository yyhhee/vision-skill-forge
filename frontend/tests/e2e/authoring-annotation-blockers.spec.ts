import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { fileURLToPath } from "node:url";
import type {
  AuthoringCompilation,
  AuthoringScene,
  SavedAuthoring,
} from "../../src/data/authoringApi";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import { testOrigin } from "../testOrigin";

const testImage = fileURLToPath(
  new URL(
    "../../../data/acceptance_media/generated/P01_water_vapor_confusion.png",
    import.meta.url,
  ),
);
const blockedModelPosts = new WeakMap<BrowserContext, string[]>();
const regionName = "本次人员检查范围";
const otherResourceName = "保留的参考方向";
const regionConditionName = `${regionName} · 目标在区域内或外`;

function skillId(page: Page) {
  const value = new URL(page.url()).pathname.match(
    /\/skills\/(skill_[a-f0-9]{32})\/editor$/,
  )?.[1];
  expect(value).toBeTruthy();
  return value!;
}

function activeScene(saved: SavedAuthoring) {
  const scene = saved.document.scene_profiles.find(
    (entry) =>
      entry.scene_profile_id === saved.document.active_scene_profile_id,
  );
  expect(scene).toBeDefined();
  return scene!;
}

function collection(saved: SavedAuthoring, name: string) {
  const resource = saved.document.resources.find(
    (entry) => entry.name === name,
  );
  expect(resource).toBeDefined();
  const value = activeScene(saved).collections.find(
    (entry) => entry.requirement_id === resource!.key,
  );
  expect(value).toBeDefined();
  return value!;
}

/** All writes are UI actions routed by isolateAuthoring; reads use QA explicitly. */
class AnnotationFlow {
  constructor(
    readonly page: Page,
    readonly request: APIRequestContext,
  ) {}

  async create() {
    const common = new UnifiedPage(this.page);
    await common.library();
    await common.createBlank(`QA标注阻断闭环-${crypto.randomUUID()}`);
    await common.closeSettings();
    const editor = new AuthoringPage(this.page);
    await editor.addTargets("person");
    await editor.closeInspector();
    await this.page
      .getByRole("button", { name: "判定与输出", exact: true })
      .click();
    await this.page
      .getByRole("button", { name: "添加业务输出", exact: true })
      .click();
    const output = this.page.getByRole("group", {
      name: "新输出",
      exact: true,
    });
    await output.getByLabel("输出名称", { exact: true }).fill("人员检测结果");
    await this.page
      .getByRole("group", { name: "人员检测结果", exact: true })
      .getByRole("combobox", { name: "输出来源", exact: true })
      .selectOption({ label: "检测分支 1 / 检测目标" });
    await this.page
      .getByRole("group", { name: "人员检测结果", exact: true })
      .getByRole("combobox", { name: "业务结果类型", exact: true })
      .selectOption("entities");
  }

  async read(): Promise<SavedAuthoring> {
    const response = await this.request.get(
      `${qaAuthoring}/skills/${skillId(this.page)}`,
    );
    expect(response.status()).toBe(200);
    return response.json();
  }

  async save() {
    const id = skillId(this.page);
    const done = this.page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === `/api/authoring/skills/${id}`,
    );
    await this.page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    expect((await done).status()).toBe(200);
    await expect(
      this.page.getByRole("status").filter({ hasText: "已保存到服务器" }),
    ).toBeVisible();
    return this.read();
  }

  async validation() {
    await this.page
      .getByRole("button", { name: "图片验证（真实）", exact: true })
      .click();
    return this.page.getByRole("region", { name: "真实图片验证", exact: true });
  }

  async check(): Promise<AuthoringCompilation> {
    const run = await this.validation();
    const done = this.page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/authoring/compile",
    );
    await run
      .getByRole("button", {
        name: /^(保存并检查配置|检查配置|重新检查配置)$/,
      })
      .click();
    const response = await done;
    expect(response.status()).toBe(200);
    const compilation: AuthoringCompilation = await response.json();
    expect(compilation.models_called).toBe(false);
    return compilation;
  }

  async scene() {
    await this.page
      .getByRole("button", { name: "画面与区域", exact: true })
      .click();
    const canvas = this.canvas();
    await expect(canvas.locator("image")).toHaveAttribute("href", /^blob:/);
    return canvas;
  }

  canvas() {
    return this.page.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
  }

  async addResource(kind: "区域" | "方向", name: string) {
    await this.page
      .getByRole("region", { name: "服务端场景标注", exact: true })
      .getByRole("button", { name: `添加${kind}`, exact: true })
      .click();
    await this.page.getByLabel("资源名称", { exact: true }).fill(name);
  }

  async draw(points: [number, number][]) {
    const canvas = this.canvas();
    await expect(canvas).toHaveAttribute("data-drawing", "true");
    const image = canvas.locator("image");
    await image.scrollIntoViewIfNeeded();
    const bounds = await image.boundingBox();
    expect(bounds).not.toBeNull();
    for (const [x, y] of points)
      await image.click({
        position: { x: bounds!.width * x, y: bounds!.height * y },
      });
    await this.page
      .getByRole("button", { name: "标注完成", exact: true })
      .click();
    await expect(canvas).toHaveAttribute("data-drawing", "false");
  }

  async consent() {
    const start = this.page.getByRole("region", {
      name: "确认开始检测",
      exact: true,
    });
    await start
      .getByRole("checkbox", {
        name: "确认将所选图片发送给上述模型，并在本机保存输入、计划、原始响应及结果用于验证。",
        exact: true,
      })
      .check();
    return start;
  }
}

test.describe("annotation completion only blocks explicitly used resources", () => {
  test.skip(
    process.env.VSF_ANNOTATION_BLOCKERS_E2E !== "1",
    "Explicit QA6177 opt-in only; no normal6176 writes or model execution",
  );
  test.beforeEach(async ({ context, page }) => {
    expect(testOrigin).toBe("http://127.0.0.1:6175");
    await page.setViewportSize({ width: 1513, height: 1040 });
    await isolateAuthoring(context);
    const blocked: string[] = [];
    blockedModelPosts.set(context, blocked);
    await context.route(
      /\/api\/authoring(?:-qa)?\/(?:generate|image-runs|video-runs)(?:\?|$)/,
      (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        blocked.push(route.request().url());
        return route.abort("blockedbyclient");
      },
    );
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(blockedModelPosts.get(context)).toEqual([]);
  });

  test("unused empty shape → runnable configuration; referenced empty shape → named blocker; delete one shape → save/reload without losing others", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(180000);
    const flow = new AnnotationFlow(page, request);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await flow.create();
    await flow.save();
    const validation = await flow.validation();
    await validation.getByLabel(/上传验证图片/).setInputFiles(testImage);
    await validation
      .getByRole("button", { name: "在这张图片上添加区域", exact: true })
      .click();

    await flow.addResource("区域", "历史留存区域");
    await flow.draw([
      [0.12, 0.15],
      [0.5, 0.15],
      [0.5, 0.55],
      [0.12, 0.55],
    ]);
    const historical = await flow.save();
    const historicalScene: AuthoringScene = activeScene(historical);
    await page
      .getByRole("button", { name: "新建标注场景", exact: true })
      .click();
    await flow.addResource("区域", regionName);
    await flow.draw([
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
    ]);
    await flow.addResource("方向", otherResourceName);
    await flow.draw([
      [0.25, 0.4],
      [0.7, 0.4],
    ]);
    await page
      .getByRole("button", { name: `选择资源：${regionName}`, exact: true })
      .click();
    await page
      .getByRole("button", { name: "再画一块区域", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "正在编辑哪一处", exact: true }),
    ).toHaveValue(/.+/);
    const unused = await flow.save();
    expect(unused.document.scene_profiles).toHaveLength(2);
    const unfinished = collection(unused, regionName);
    expect(unfinished.completed).toBe(false);
    expect(unfinished.items).toHaveLength(2);
    expect(unfinished.items[0].geometry.points).toHaveLength(4);
    expect(unfinished.items[1].geometry.points).toEqual([]);
    const keptGeometry = unfinished.items[0];
    const otherCollection = collection(unused, otherResourceName);
    const unusedCheck = await flow.check();
    expect(unusedCheck.status).toBe("compiled");
    expect(unusedCheck.issues).toEqual([]);
    let start = await flow.consent();
    await expect(
      start.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeEnabled();

    await flow.scene();
    await page
      .getByRole("button", { name: `选择资源：${regionName}`, exact: true })
      .click();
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
      regionConditionName,
    );
    await new AuthoringPage(page).closeInspector();
    await page.getByRole("button", { name: "判定与输出", exact: true }).click();
    await page
      .getByRole("group", { name: "人员检测结果", exact: true })
      .getByRole("combobox", { name: "输出来源", exact: true })
      .selectOption({ label: `${regionName}判断 / ${regionConditionName}` });
    const bound = await flow.save();
    const blocked = await flow.check();
    expect(blocked.status).toBe("blocked");
    expect(
      blocked.issues.some((issue) => issue.message.includes(regionName)),
    ).toBe(true);
    start = await flow.consent();
    await expect(
      start.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
    // The explanation must be beside Start, rather than only in another tab.
    const prerequisites = start.getByRole("group", {
      name: "开始检测前置条件",
      exact: true,
    });
    const issues = prerequisites.getByRole("list", {
      name: "阻断检测的配置问题",
      exact: true,
    });
    await expect(issues).toContainText(regionName);
    await expect(issues).toContainText(/第2块|实例\s*2/);
    await expect(issues).toContainText(
      /未完成|尚未绘制|至少.*3.*点|需要.*3.*点/,
    );
    for (const width of [1513, 900, 303]) {
      await page.setViewportSize({ width, height: 1040 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(1);
      await start.screenshot({
        path: info.outputPath(`named-start-blocker-${width}.png`),
      });
    }

    await page.setViewportSize({ width: 1513, height: 1040 });
    // Exercise the first visible remediation action, as a user would, rather
    // than bypassing issue navigation through the scene tab.
    await issues
      .getByRole("button", { name: "去处理", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("button", { name: "画面与区域", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("资源名称", { exact: true })).toHaveValue(
      regionName,
    );
    await expect(
      page.getByRole("button", {
        name: `选择资源：${regionName}`,
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await page
      .getByRole("combobox", { name: "正在编辑哪一处", exact: true })
      .selectOption(unfinished.items[1].resource_id);
    await page
      .getByRole("button", { name: "删除当前这块区域", exact: true })
      .click();
    const removal = page.getByRole("dialog", {
      name: "删除当前标注",
      exact: true,
    });
    await expect(removal).toContainText(`${regionName} · 第2块区域`);
    await expect(removal).toContainText("其他场景和检测条件均保留");
    await removal
      .getByRole("button", { name: "仅删除这处标注", exact: true })
      .click();
    await expect(removal).toBeHidden();
    await page.getByRole("button", { name: "标注完成", exact: true }).click();
    const repaired = await flow.save();
    expect(collection(repaired, regionName).completed).toBe(true);
    expect(collection(repaired, regionName).items).toEqual([keptGeometry]);
    expect(collection(repaired, otherResourceName)).toEqual(otherCollection);
    expect(
      repaired.document.scene_profiles.find(
        (entry) => entry.scene_profile_id === historicalScene.scene_profile_id,
      ),
    ).toEqual(historicalScene);
    expect(repaired.document.resources).toEqual(bound.document.resources);
    expect(repaired.document.branches).toEqual(bound.document.branches);
    expect(repaired.document.results).toEqual(bound.document.results);
    expect((await flow.check()).status).toBe("compiled");
    start = await flow.consent();
    await expect(
      start.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeEnabled();

    await page.reload();
    await flow.scene();
    await expect(
      page.getByRole("combobox", { name: "当前标注场景", exact: true }),
    ).toHaveValue(repaired.document.active_scene_profile_id!);
    await page
      .getByRole("button", { name: `选择资源：${regionName}`, exact: true })
      .click();
    expect(await flow.read()).toEqual(repaired);
    await page.screenshot({
      path: info.outputPath("single-instance-repair-restored.png"),
      fullPage: true,
    });
    await info.attach("isolated-annotation-blocker-roundtrip", {
      body: JSON.stringify(
        {
          historical,
          unused,
          unusedCheck,
          bound,
          blocked,
          repaired,
          forbiddenModelPosts: blockedModelPosts.get(page.context()),
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    expect(pageErrors).toEqual([]);
  });
});
