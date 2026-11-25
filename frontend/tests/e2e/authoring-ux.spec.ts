import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { SavedAuthoring } from "../../src/data/authoringApi";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

const scopes = [
  "条件与画布",
  "画面与区域",
  "分支编排",
  "判定与输出",
  "检测设置",
  "图片验证",
];
const sourceImage = fileURLToPath(
  new URL(
    "../../../data/acceptance_media/generated/shared_normal_highway.png",
    import.meta.url,
  ),
);
const forbidden = new WeakMap<BrowserContext, string[]>();

async function createDraft(
  request: APIRequestContext,
): Promise<SavedAuthoring> {
  const targets = [
    ["collision", "检测碰撞车辆", "vehicle collision"],
    ["overturned", "检测侧翻车辆", "overturned vehicle"],
    ["damaged", "检测受损车辆", "damaged vehicle"],
  ];
  const response = await request.post(`${qaAuthoring}/skills/from-draft`, {
    data: {
      creation_id: crypto.randomUUID().replaceAll("-", ""),
      document: {
        display_name: `车辆异常检查 · QA${crypto.randomUUID().slice(0, 8)}`,
        description: "识别碰撞、侧翻或受损的车辆，分别输出目标及综合判断。",
        source_type: "manual",
        media_requirement: "image",
        resources: [],
        branches: [
          {
            key: "vehicle_abnormal",
            name: "车辆异常检查",
            media_type: "image",
            logic: "AND",
            conditions: [
              {
                key: "any_abnormal",
                name: "任一车辆异常",
                operator: "OR",
                children: targets.map(([key, name, phrase]) => ({
                  key,
                  name,
                  capability_id: "target.detect",
                  parameters: { targets: [phrase] },
                })),
              },
            ],
          },
        ],
        results: [
          ...targets.map(([key, name]) => ({
            key: `${key}_output`,
            name: `${name}结果`,
            source_ref: `condition:${key}`,
            result_kind: "entities",
          })),
          {
            key: "abnormal_decision",
            name: "车辆异常综合判断",
            source_ref: "branch:vehicle_abnormal",
            result_kind: "boolean",
          },
        ],
      },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const saved = (await response.json()) as SavedAuthoring;
  expect(saved.document.branches).toHaveLength(1);
  expect(saved.document.branches[0].conditions[0].operator).toBe("OR");
  expect(saved.document.branches[0].conditions[0].children).toHaveLength(3);
  expect(saved.document.results).toHaveLength(4);
  expect(saved.validation.draft_valid).toBe(true);
  return saved;
}

async function getDraft(request: APIRequestContext, id: string) {
  const response = await request.get(`${qaAuthoring}/skills/${id}`);
  expect(response.status()).toBe(200);
  return response.json() as Promise<SavedAuthoring>;
}

function canvas(page: Page) {
  return page.getByRole("region", { name: "服务端技能画布", exact: true });
}
function navigation(page: Page) {
  return page.getByRole("navigation", { name: "服务端编辑范围", exact: true });
}
async function scope(page: Page, label: string) {
  await navigation(page)
    .getByRole("button", { name: label, exact: true })
    .click();
}
async function screenshot(page: Page, path: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.screenshot({ path, fullPage: false });
}
async function viewport(page: Page) {
  return canvas(page)
    .locator(".react-flow__viewport")
    .evaluate((element) => {
      const matrix = new DOMMatrix(getComputedStyle(element).transform);
      return { zoom: matrix.a, x: matrix.e, y: matrix.f };
    });
}

test.describe("human authoring layout and explicit validation on real isolated storage", () => {
  test.skip(
    process.env.VSF_AUTHORING_UX_E2E !== "1",
    "Opt-in6175 → isolated6177, no model calls or normal-library writes",
  );
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
    const calls: string[] = [];
    forbidden.set(context, calls);
    for (const endpoint of ["generate", "image-runs"])
      await context.route(`**/api/authoring/${endpoint}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        calls.push(route.request().url());
        return route.abort();
      });
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(forbidden.get(context)).toEqual([]);
  });

  for (const width of [1513, 900, 760])
    test(`${width}px: one edit navigation precedes panels; first branch stays readable and view changes restore native scale`, async ({
      page,
      request,
    }, info) => {
      test.setTimeout(45000);
      await page.setViewportSize({ width, height: 1040 });
      const saved = await createDraft(request);
      const writes: string[] = [];
      page.on("request", (request) => {
        if (
          ["POST", "PUT", "DELETE"].includes(request.method()) &&
          new URL(request.url()).pathname.startsWith("/api/authoring/")
        )
          writes.push(request.url());
      });
      await page.goto(`/skills/${saved.skill_id}/editor`);
      const tabs = navigation(page);
      await expect(tabs).toHaveCount(1);
      await expect(tabs.getByRole("button")).toHaveText(scopes);
      await expect(
        page.getByRole("navigation", { name: "技能创建步骤", exact: true }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("navigation", { name: "技能创建步骤" })
          .getByRole("button", { name: /编排/ }),
      ).toHaveAttribute("aria-current", "step");
      expect(
        await tabs.evaluate((element) => {
          const panels = document.querySelector(
            '[data-testid="workspace-panels"]',
          );
          return (
            !!panels &&
            !!(
              element.compareDocumentPosition(panels) &
              Node.DOCUMENT_POSITION_FOLLOWING
            )
          );
        }),
      ).toBe(true);
      const branch = canvas(page).getByRole("article", {
        name: "分支：车辆异常检查",
        exact: true,
      });
      const condition = canvas(page).getByRole("button", {
        name: "编辑条件：检测碰撞车辆",
        exact: true,
      });
      await expect(branch).toBeInViewport();
      await expect(condition).toBeInViewport();
      await expect(condition).toBeEnabled();
      const nativeViewport = await viewport(page);
      expect(nativeViewport.zoom).toBeCloseTo(1, 2);
      const scene = page.getByRole("region", { name: "场景预览", exact: true });
      const sceneBox = await scene.boundingBox();
      expect(sceneBox!.height).toBeLessThan(330);
      const branchBox = await branch.boundingBox();
      expect(branchBox!.y).toBeLessThan(760);
      if (width <= 950) expect(branchBox!.y).toBeLessThan(sceneBox!.y);
      await screenshot(page, info.outputPath(`editor-${width}-initial.png`));
      await condition.click();
      await expect(page.getByLabel("条件名称", { exact: true })).toHaveValue(
        "检测碰撞车辆",
      );
      await page
        .getByRole("button", { name: "关闭编辑面板", exact: true })
        .click();
      const views = page.getByRole("group", {
        name: "工作区视图",
        exact: true,
      });
      for (const name of ["联动编排", "仅画布", "仅画面"]) {
        const button = views.getByRole("button", { name, exact: true });
        await expect(button).toBeVisible();
        const overflow = await button.evaluate((element) => {
          const button = element.getBoundingClientRect();
          return Math.max(
            0,
            ...Array.from(element.children)
              .filter((child) => getComputedStyle(child).display !== "none")
              .flatMap((child) => {
                const content = child.getBoundingClientRect();
                return [
                  button.left - content.left,
                  content.right - button.right,
                ];
              }),
          );
        });
        expect(
          overflow,
          `${width}px ${name} 的图标和文字必须留在按钮内`,
        ).toBeLessThanOrEqual(1);
      }
      await canvas(page)
        .getByRole("button", { name: "Zoom Out", exact: true })
        .click();
      await expect
        .poll(async () => (await viewport(page)).zoom)
        .toBeLessThan(0.99);
      await views.getByRole("button", { name: "仅画布", exact: true }).click();
      await expect.poll(() => viewport(page)).toEqual(nativeViewport);
      await expect(condition).toBeInViewport();
      await views.getByRole("button", { name: "仅画面", exact: true }).click();
      await expect(canvas(page)).toBeHidden();
      await views
        .getByRole("button", { name: "联动编排", exact: true })
        .click();
      await expect.poll(() => viewport(page)).toEqual(nativeViewport);
      await expect(condition).toBeInViewport();
      expect(writes).toEqual([]);
      expect(await getDraft(request, saved.skill_id)).toEqual(saved);
      await screenshot(
        page,
        info.outputPath(`editor-${width}-restored-view.png`),
      );
    });

  test("opening a known skill does not depend on listing the whole library", async ({
    page,
    request,
  }, info) => {
    const saved = await createDraft(request);
    let libraryReads = 0;
    const writes: string[] = [];
    await page.route("**/api/authoring/skills", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      libraryReads++;
      return route.fulfill({
        status: 503,
        json: { detail: "测试技能库列表暂不可读" },
      });
    });
    page.on("request", (request) => {
      if (
        ["POST", "PUT", "DELETE"].includes(request.method()) &&
        new URL(request.url()).pathname.startsWith("/api/authoring/")
      )
        writes.push(request.url());
    });
    const loaded = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().endsWith(`/api/authoring/skills/${saved.skill_id}`),
    );
    await page.goto(`/skills/${saved.skill_id}/editor`);
    expect((await loaded).status()).toBe(200);
    await expect(
      canvas(page).getByRole("article", {
        name: "分支：车辆异常检查",
        exact: true,
      }),
    ).toBeVisible();
    for (const name of ["检测碰撞车辆", "检测侧翻车辆", "检测受损车辆"])
      await expect(
        canvas(page).getByRole("button", {
          name: `编辑条件：${name}`,
          exact: true,
        }),
      ).toBeVisible();
    await expect(navigation(page).getByRole("button")).toHaveText(scopes);
    expect(libraryReads).toBe(0);
    expect(writes).toEqual([]);
    expect(await getDraft(request, saved.skill_id)).toEqual(saved);
    await screenshot(
      page,
      info.outputPath("known-skill-without-library-read.png"),
    );
  });

  test("settings and start prerequisites remain visible and do not alter saved rules", async ({
    page,
    request,
  }) => {
    const saved = await createDraft(request);
    await page.goto(`/skills/${saved.skill_id}/editor`);
    await page.getByRole("button", { name: "技能设置", exact: true }).click();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      saved.document.display_name,
    );
    await expect(
      page.getByText("技能设置与更多操作", { exact: true }),
    ).toHaveCount(0);
    await page.getByText("备份与更多操作", { exact: true }).click();
    await expect(
      page.getByRole("button", { name: "导出当前输入备份", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "重新加载服务器", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "关闭技能设置", exact: true })
      .click();
    // This scope initializes both reads. Finish the actual browser responses
    // before teardown removes the QA proxy while a route.fetch is in flight.
    const initialization = Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === "/api/authoring/vision",
      ),
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          url.pathname === "/api/authoring/image-runs" &&
          url.searchParams.get("skill_id") === saved.skill_id
        );
      }),
    ]);
    await page.getByRole("button", { name: "图片验证", exact: true }).click();
    for (const response of await initialization) {
      expect(response.status()).toBe(200);
      expect(await response.finished()).toBeNull();
    }
    const run = page.getByRole("region", { name: "真实图片验证", exact: true });
    await expect(
      run.getByText("当前配置尚未检查。", { exact: true }),
    ).toBeVisible();
    await expect(
      run.getByText("选择一张测试图片。", { exact: true }),
    ).toBeVisible();
    await expect(
      run.getByText("勾选上方确认。", { exact: true }),
    ).toBeVisible();
    await expect(
      run.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
    expect(await getDraft(request, saved.skill_id)).toEqual(saved);
  });

  test("manual edit → explicit save/check → saved-source reuse → reload preserves full rules without model calls", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const saved = await createDraft(request);
    const actions: { method: string; path: string }[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        ["POST", "PUT"].includes(request.method()) &&
        path.startsWith("/api/authoring/")
      )
        actions.push({ method: request.method(), path });
    });
    await page.goto(`/skills/${saved.skill_id}/editor`);
    await canvas(page)
      .getByRole("button", { name: "编辑条件：检测碰撞车辆", exact: true })
      .click();
    const renamed = "碰撞车辆（人工确认）";
    await page.getByLabel("条件名称", { exact: true }).fill(renamed);
    await page
      .getByRole("button", { name: "关闭编辑面板", exact: true })
      .click();
    const uploaded = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/authoring/media"),
    );
    await page
      .getByLabel("标注图片", { exact: true })
      .setInputFiles(sourceImage);
    expect((await uploaded).status()).toBe(201);
    await expect(
      page.getByRole("region", { name: "场景预览", exact: true }),
    ).toContainText("原图已关联到草稿");
    await scope(page, "图片验证（真实）");
    const validation = page.getByRole("region", {
      name: "真实图片验证",
      exact: true,
    });
    await expect(
      validation.getByRole("region", { name: "验证配置准备", exact: true }),
    ).toBeVisible();
    await expect(
      validation.getByRole("region", { name: "选择测试图片", exact: true }),
    ).toBeVisible();
    await expect(
      validation.getByRole("region", { name: "确认开始检测", exact: true }),
    ).toBeVisible();
    expect(actions.filter((item) => item.path.endsWith("/compile"))).toEqual(
      [],
    );
    await validation
      .getByRole("button", { name: "保存并检查配置", exact: true })
      .click();
    await expect(
      validation.getByRole("button", { name: "重新检查配置", exact: true }),
    ).toBeVisible();
    const current = await getDraft(request, saved.skill_id);
    expect(current.revision).toBe(2);
    const expected = structuredClone(saved.document);
    expected.branches[0].conditions[0].children[0].name = renamed;
    expect(current.document.branches).toEqual(expected.branches);
    expect(current.document.results).toEqual(expected.results);
    expect(current.document.resources).toEqual([]);
    expect(current.document.scene_profiles).toHaveLength(1);
    expect(current.document.scene_profiles[0].collections).toEqual([]);
    expect(actions.map((item) => item.path)).toEqual([
      "/api/authoring/media",
      `/api/authoring/skills/${saved.skill_id}`,
      "/api/authoring/compile",
    ]);
    await validation
      .getByRole("button", { name: "使用已保存场景图片", exact: true })
      .click();
    const selectedImage = validation.getByRole("img", {
      name: "本次选用的已保存场景图片",
      exact: true,
    });
    await expect(selectedImage).toBeVisible();
    expect(
      await selectedImage.evaluate(async (image: HTMLImageElement) => {
        await image.decode();
        return image.naturalWidth > 0 && image.naturalHeight > 0;
      }),
    ).toBe(true);
    await expect(validation).toContainText("沿用已保存原图，未重复上传");
    expect(actions.filter((item) => item.path.endsWith("/media"))).toHaveLength(
      1,
    );
    await expect(
      validation.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
    await screenshot(page, info.outputPath("validation-prepared-no-model.png"));
    await page.reload();
    await expect(
      canvas(page).getByRole("button", {
        name: `编辑条件：${renamed}`,
        exact: true,
      }),
    ).toBeVisible();
    expect(await getDraft(request, saved.skill_id)).toEqual(current);
    await scope(page, "图片验证（真实）");
    await expect(
      validation.getByRole("button", { name: "检查配置", exact: true }),
    ).toBeVisible();
    expect(
      actions.filter((item) => item.path.endsWith("/compile")),
    ).toHaveLength(1);
    const history = await request.get(
      `${qaAuthoring}/image-runs?skill_id=${saved.skill_id}`,
    );
    expect(await history.json()).toEqual([]);
    await info.attach("explicit-actions-and-preserved-rules", {
      body: JSON.stringify({ saved, current, actions }, null, 2),
      contentType: "application/json",
    });
  });
});
