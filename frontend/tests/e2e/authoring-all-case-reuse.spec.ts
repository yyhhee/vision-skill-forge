import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test.afterEach(async ({ context }) => {
  await context.unrouteAll({ behavior: "wait" });
});

test("all reviewed cases restore the same scene, runtime settings and media without inference", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    !process.env.VSF_REVIEWED_CASE_MATRIX,
    "Explicit isolated QA matrix required",
  );
  test.setTimeout(240000);
  const cases = JSON.parse(
    await readFile(process.env.VSF_REVIEWED_CASE_MATRIX!, "utf8"),
  ) as { case_id: string; skill_id: string; media_kind: "image" | "video" }[];
  await isolateAuthoring(context);
  const inferencePosts: string[] = [];
  for (const endpoint of ["generate", "image-runs", "video-runs"])
    await context.route(`**/api/authoring/${endpoint}`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      inferencePosts.push(endpoint);
      return route.abort("blockedbyclient");
    });
  for (const item of cases) {
    const before = await request.get(`${qaAuthoring}/skills/${item.skill_id}`);
    expect(before.ok()).toBe(true);
    const saved = await before.json();
    await page.goto(`/skills/${item.skill_id}/editor`);
    await expect(
      page.getByRole("button", { name: "画面与区域", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "画面与区域", exact: true }).click();
    const scene = page.getByRole("region", { name: "场景预览", exact: true });
    await expect(
      scene
        .getByRole("img", { name: "原图归一化标注画布", exact: true })
        .locator("image"),
    ).toHaveAttribute("href", /^blob:/);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (["P04_highway_congestion", "P08_road_debris"].includes(item.case_id))
      await scene.screenshot({
        path: info.outputPath(`${item.case_id}-scene.png`),
      });
    await page
      .getByRole("button", {
        name:
          item.media_kind === "image" ? "图片验证（真实）" : "视频验证（真实）",
        exact: true,
      })
      .click();
    await page.getByRole("button", { name: "检查配置", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "重新检查配置", exact: true }),
    ).toBeVisible();
    const useMedia =
      item.media_kind === "image" ? "使用已保存场景图片" : "使用已保存场景视频";
    await page.getByRole("button", { name: useMedia, exact: true }).click();
    await expect(
      page.getByText(
        item.media_kind === "image"
          ? /沿用已保存原图，未重复上传/
          : /沿用已保存原视频，未重复上传/,
      ),
    ).toBeVisible();
    if (item.case_id === "P07_illegal_parking")
      await page.screenshot({
        path: info.outputPath("P07-reused-video-ready.png"),
        fullPage: true,
      });
    await page.reload();
    await expect(
      page.getByRole("button", { name: "画面与区域", exact: true }),
    ).toBeVisible();
    const after = await request.get(`${qaAuthoring}/skills/${item.skill_id}`);
    expect(await after.json()).toEqual(saved);
  }
  expect(inferencePosts).toEqual([]);
});
