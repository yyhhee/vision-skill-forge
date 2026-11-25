import { expect, test } from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test("a saved real video restores in the editor, plays, seeks, survives scope changes and reload without another model call", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    process.env.VSF_VIDEO_RESTORE_E2E !== "1",
    "Read existing QA6177 evidence only",
  );
  await isolateAuthoring(context);
  const blocked: string[] = [];
  for (const endpoint of ["generate", "image-runs", "video-runs"])
    await context.route(`**/api/authoring/${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      blocked.push(endpoint);
      return route.abort();
    });
  const runId = "run_fd19f9f60fc54a47b596dd6da9415974";
  const response = await request.get(`${qaAuthoring}/video-runs/${runId}`);
  expect(response.status()).toBe(200);
  const original = await response.json();
  expect(original.status).toBe("succeeded");
  const skillResponse = await request.get(
    `${qaAuthoring}/skills/${original.skill_id}`,
  );
  expect(skillResponse.status()).toBe(200);
  const originalSkill = await skillResponse.json();
  const starts = await (
    await request.get(`${qaAuthoring}/video-runs?skill_id=${original.skill_id}`)
  ).json();
  await page.goto(`/skills/${original.skill_id}/editor`);
  await page
    .getByRole("button", { name: "视频验证（真实）", exact: true })
    .click();
  const record = page.getByRole("region", {
    name: "本次真实视频运行结果",
    exact: true,
  });
  await expect(
    record.getByRole("heading", { name: "视频分析完成（效果仍需人工确认）" }),
  ).toBeVisible();
  const picker = page.getByRole("combobox", {
    name: "选择视频运行记录",
    exact: true,
  });
  await expect(picker).toHaveValue(runId);
  const player = record.locator("video");
  await expect(player).toBeVisible();
  await expect
    .poll(() =>
      player.evaluate((node: HTMLVideoElement) => ({
        ready: node.readyState >= 2,
        width: node.videoWidth,
        error: node.error?.code ?? null,
      })),
    )
    .toEqual({ ready: true, width: 960, error: null });
  await player.evaluate(async (node: HTMLVideoElement) => {
    node.muted = true;
    await node.play();
    node.pause();
    node.currentTime = Math.min(10.2, node.duration - 0.1);
  });
  await expect
    .poll(() => player.evaluate((node: HTMLVideoElement) => node.currentTime))
    .toBeGreaterThan(9);
  await player.screenshot({
    path: info.outputPath("p07-actual-playing-result.png"),
  });
  await page.screenshot({
    path: info.outputPath("video-result-restored-desktop.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "新验证", exact: true }).click();
  await expect(page.getByLabel(/上传验证视频/)).toBeVisible();
  await expect(player).toBeHidden();
  await page.getByRole("button", { name: /^查看结果/ }).click();
  await expect(player).toBeVisible();
  await page.getByRole("button", { name: "画面与区域", exact: true }).click();
  await page
    .getByRole("button", { name: "视频验证（真实）", exact: true })
    .click();
  await expect(picker).toHaveValue(runId);
  await expect(player).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "视频验证（真实）", exact: true })
    .click();
  await expect(picker).toHaveValue(runId);
  await expect(player).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(picker).toBeVisible();
  await player.scrollIntoViewIfNeeded();
  const playerBounds = await player.boundingBox();
  expect(playerBounds).not.toBeNull();
  expect(playerBounds!.x).toBeGreaterThanOrEqual(0);
  expect(playerBounds!.x + playerBounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: info.outputPath("video-result-narrow.png"),
    fullPage: true,
  });
  expect(
    await (await request.get(`${qaAuthoring}/video-runs/${runId}`)).json(),
  ).toEqual(original);
  expect(
    await (
      await request.get(`${qaAuthoring}/skills/${original.skill_id}`)
    ).json(),
  ).toEqual(originalSkill);
  expect(
    await (
      await request.get(
        `${qaAuthoring}/video-runs?skill_id=${original.skill_id}`,
      )
    ).json(),
  ).toEqual(starts);
  expect(blocked).toEqual([]);
  await info.attach("recorded-video-only-no-inference", {
    body: JSON.stringify({
      runId,
      modelCallsBefore: original.model_calls,
      unchanged: true,
      blocked,
    }),
    contentType: "application/json",
  });
});

test.afterEach(async ({ context }) => context.unrouteAll({ behavior: "wait" }));
