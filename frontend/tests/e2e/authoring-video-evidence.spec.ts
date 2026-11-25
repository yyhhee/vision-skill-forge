import { test, expect } from "@playwright/test";
import { isolateAuthoring } from "./authoringIsolation";

test.afterEach(async ({ context }) => {
  await context.unrouteAll({ behavior: "wait" });
});

test("saved real H264 evidence plays and seeks without another inference", async ({
  page,
  context,
}, info) => {
  test.skip(
    !process.env.VSF_REAL_VIDEO_RUN_ID,
    "Explicit saved QA run required",
  );
  await isolateAuthoring(context);
  const calls: string[] = [];
  await context.route("**/api/authoring/video-runs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    calls.push("unexpected inference");
    return route.abort();
  });
  await page.goto(`/runs/${process.env.VSF_REAL_VIDEO_RUN_ID}?media=video`);
  const player = page.locator("video").first();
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
    path: info.outputPath("actual-H264-event-frame.png"),
  });
  await page.screenshot({
    path: info.outputPath("actual-video-history-detail.png"),
    fullPage: true,
  });
  expect(calls).toEqual([]);
});
