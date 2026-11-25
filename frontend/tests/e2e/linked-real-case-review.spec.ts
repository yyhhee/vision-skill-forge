import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

const runId =
  process.env.VSF_LINKED_REVIEW_RUN_ID ??
  "run_6cc3a8ce9f264bf4a6a7a378c65d16a7";
const sourcePath =
  "C:/yhe_user/detection_project/vision_skill/imgs/P08_road_debris.jpg";
async function getJson(request: APIRequestContext, path: string) {
  const response = await request.get(`${qaAuthoring}${path}`);
  expect(
    response.status(),
    `Existing QA record must be readable: ${path}`,
  ).toBe(200);
  return response.json();
}
async function captureReady(page: Page) {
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

test("read-only Prompt7 P08: linked original ROI, full graph and saved evidence remain immutable", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    process.env.VSF_LINKED_REAL_CASE_REVIEW_E2E !== "1",
    "Existing QA record only; no generation, upload API, save or inference",
  );
  test.setTimeout(60000);
  expect(runId).toMatch(/^run_[0-9a-f]{32}$/);
  const record = await getJson(request, `/image-runs/${runId}`);
  const saved = await getJson(request, `/skills/${record.skill_id}`);
  const history = await getJson(
    request,
    `/image-runs?skill_id=${record.skill_id}`,
  );
  expect(record.status).toBe("succeeded");
  expect(record.model_calls).toBe(1);
  expect(record.model_responses).toHaveLength(1);
  expect(record.results).toHaveLength(3);
  expect(
    record.results.reduce(
      (n: number, result: any) => n + result.items.length,
      0,
    ),
  ).toBeGreaterThan(0);
  expect(history.some((row: any) => row.run_id === runId)).toBe(true);
  expect(saved.revision).toBe(record.revision);
  expect(saved.document.source_type).toBe("natural_language");
  expect(saved.document.generation.model).toBe("deepseek-flash");
  expect(saved.document.generation.prompt_version).toBe("business-authoring.7");
  expect(saved.document.generation.original_instruction).toBe(
    "检测 02 标注道路区域内的抛洒物、掉落货物或障碍物。",
  );
  expect(saved.document.branches).toHaveLength(3);
  expect(saved.document.results).toHaveLength(3);
  expect(saved.document.scene_profiles).toHaveLength(1);
  const sourceHash = createHash("sha256")
    .update(await readFile(sourcePath))
    .digest("hex");
  const profile = saved.document.scene_profiles[0];
  expect(sourceHash).toBe(record.media.sha256);
  expect(profile.media_fingerprint).toBe(sourceHash);
  expect(profile.collections[0].completed).toBe(true);
  await isolateAuthoring(context);
  const writes: { method: string; url: string }[] = [];
  const reads: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/authoring/**", async (route) => {
    if (route.request().method() !== "GET") {
      writes.push({
        method: route.request().method(),
        url: route.request().url(),
      });
      return route.abort();
    }
    reads.push(new URL(route.request().url()).pathname);
    return route.fallback();
  });
  try {
    await page.goto(`/skills/${saved.skill_id}/editor`);
    const ui = new AuthoringPage(page);
    await ui.closeSettings();
    await ui.closeInspector();
    const scene = page.getByRole("region", { name: "场景预览", exact: true });
    const canvas = page.getByRole("region", {
      name: "服务端技能画布",
      exact: true,
    });
    await expect(scene).toContainText("重新选择标注原图");
    await expect(scene.locator("image, img, video")).toHaveCount(0);
    await expect(page.getByRole("banner")).toContainText(
      `已保存草稿 R${saved.revision}`,
    );
    await expect(
      page
        .getByRole("banner")
        .getByRole("button", { name: "保存草稿到服务器", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    for (const branch of saved.document.branches)
      await expect(
        canvas.getByRole("article", {
          name: `分支：${branch.name}`,
          exact: true,
        }),
      ).toBeVisible();
    for (const output of saved.document.results)
      await expect(
        canvas.getByRole("article", {
          name: `业务输出：${output.name}`,
          exact: true,
        }),
      ).toBeVisible();
    await expect(
      canvas.getByLabel("画布内容统计", { exact: true }),
    ).toContainText("共3个分支 · 0个编排组 · 3个输出");
    await page
      .getByLabel("标注图片", { exact: true })
      .setInputFiles(sourcePath);
    const drawing = scene.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    await expect(drawing.locator("image")).toHaveAttribute("href", /^blob:/);
    await expect(scene).toContainText("P08_road_debris.jpg");
    await expect(scene.getByRole("alert")).toHaveCount(0);
    const geometry = profile.collections[0].items[0].geometry;
    await expect(drawing).toHaveAttribute(
      "viewBox",
      `0 0 ${geometry.source_width} ${geometry.source_height}`,
    );
    await expect(drawing.locator("polygon").first()).toHaveAttribute(
      "points",
      geometry.points
        .map(
          ([x, y]: number[]) =>
            `${x * geometry.source_width},${y * geometry.source_height}`,
        )
        .join(" "),
    );
    await expect(scene).toContainText("已标记完成");
    await expect(page.getByRole("banner")).not.toContainText("有未保存修改");
    expect(await getJson(request, `/skills/${saved.skill_id}`)).toEqual(saved);
    expect(page.viewportSize()).toEqual({ width: 1513, height: 1040 });
    expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
    await captureReady(page);
    await page.screenshot({
      path: info.outputPath("p08-real-linked-native.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
    await canvas.getByRole("button", { name: "查看全图", exact: true }).click();
    for (const branch of saved.document.branches)
      await expect(
        canvas.getByRole("article", {
          name: `分支：${branch.name}`,
          exact: true,
        }),
      ).toBeInViewport();
    for (const output of saved.document.results)
      await expect(
        canvas.getByRole("article", {
          name: `业务输出：${output.name}`,
          exact: true,
        }),
      ).toBeInViewport();
    await captureReady(page);
    await page.screenshot({
      path: info.outputPath("p08-real-linked-whole-graph.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
    // Opening history uses GET only; it cannot upload or start another execution.
    await page.getByRole("button", { name: "图片验证", exact: true }).click();
    const panel = page.getByRole("region", {
      name: "真实图片验证",
      exact: true,
    });
    const date = new Date(record.created_at).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
    });
    await panel.getByRole("button").filter({ hasText: date }).click();
    const result = panel.getByRole("region", {
      name: "本次真实运行结果",
      exact: true,
    });
    await expect(result).toContainText(runId);
    await expect(result).toContainText("实际模型请求：1次");
    await expect(result).toContainText(`草稿修订${record.revision}`);
    const annotations = result.getByRole("img", { name: /真实业务输出标注/ });
    await expect(annotations).toHaveCount(
      record.results.filter((r: any) => r.render_node_id).length,
    );
    for (const image of await annotations.all())
      await expect
        .poll(() =>
          image.evaluate(
            (element: HTMLImageElement) =>
              element.complete && element.naturalWidth > 0,
          ),
        )
        .toBe(true);
    await result.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: info.outputPath("p08-real-saved-evidence.png"),
      fullPage: false,
      animations: "disabled",
      caret: "hide",
    });
    await page.reload();
    await expect(scene).toContainText("重新选择标注原图");
    await expect(scene.locator("image, img, video")).toHaveCount(0);
    await expect(page.getByRole("banner")).toContainText(
      `已保存草稿 R${saved.revision}`,
    );
    expect(await getJson(request, `/skills/${saved.skill_id}`)).toEqual(saved);
    expect(await getJson(request, `/image-runs/${runId}`)).toEqual(record);
    expect(
      await getJson(request, `/image-runs?skill_id=${saved.skill_id}`),
    ).toEqual(history);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    await info.attach("read-only-provenance", {
      body: JSON.stringify(
        {
          run_id: runId,
          skill_id: saved.skill_id,
          revision: saved.revision,
          generation: saved.document.generation,
          sourcePath,
          sourceHash,
          historical_model_calls: record.model_calls,
          new_model_calls: 0,
          apiWrites: writes,
          apiReads: reads,
          viewport: page.viewportSize(),
          dpr: await page.evaluate(() => devicePixelRatio),
          browser: context.browser()!.version(),
          boundary: "现有LLM生成与Rex结果的只读回看，不代表完整P08精度验收。",
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    await info.attach("unchanged-full-saved-skill", {
      body: JSON.stringify(saved, null, 2),
      contentType: "application/json",
    });
    await info.attach("unchanged-full-real-run", {
      body: JSON.stringify(record, null, 2),
      contentType: "application/json",
    });
  } finally {
    await context.unrouteAll({ behavior: "wait" });
  }
});
