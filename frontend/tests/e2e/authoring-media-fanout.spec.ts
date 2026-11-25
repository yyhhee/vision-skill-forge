import { expect, test, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import type { SavedAuthoring } from "../../src/data/authoringApi";

async function panToCard(page: Page, flow: Locator, name: string) {
  const card = flow.getByRole("article", {
    name: `分支：${name}`,
    exact: true,
  });
  const pane = flow.locator(".react-flow__viewport");
  for (let index = 0; index < 5; index += 1) {
    const area = (await flow.boundingBox())!;
    const item = (await card.boundingBox())!;
    const delta = area.y + 95 - item.y;
    if (Math.abs(delta) < 15) break;
    const shift = Math.max(
      -area.height / 2 + 40,
      Math.min(area.height / 2 - 40, delta),
    );
    const before = await pane.getAttribute("style");
    await page.mouse.move(area.x + area.width - 80, area.y + area.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      area.x + area.width - 80,
      area.y + area.height / 2 + shift,
      { steps: 20 },
    );
    await page.mouse.up();
    await expect(pane).not.toHaveAttribute("style", before!);
  }
  const area = (await flow.boundingBox())!;
  const item = (await card.boundingBox())!;
  expect(item.y).toBeGreaterThanOrEqual(area.y + 50);
  expect(item.y + item.height).toBeLessThan(area.y + area.height);
}

test("saved multi-class branches share one picture without visual sequence or draft changes", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    process.env.VSF_MEDIA_FANOUT_E2E !== "1",
    "Explicit QA6177-only browser validation; no models",
  );
  await isolateAuthoring(context);
  const denied: string[] = [];
  for (const endpoint of ["generate", "image-runs", "video-runs"])
    await context.route(`**/api/authoring/${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      denied.push(endpoint);
      return route.abort("blockedbyclient");
    });
  const response = await request.post(
    `${qaAuthoring}/examples/P13_bridge_damage/load`,
    {
      data: {
        mode: "copy",
        request_id: crypto.randomUUID().replaceAll("-", ""),
      },
    },
  );
  expect(response.status()).toBe(200);
  const original = (await response.json()) as SavedAuthoring;
  expect(original.document.branches).toHaveLength(5);
  expect(original.document.patterns).toEqual([]);
  await page.goto(`/skills/${original.skill_id}/editor`);
  await page.getByRole("button", { name: "仅画布", exact: true }).click();
  const canvas = page.getByRole("region", {
    name: "服务端技能画布",
    exact: true,
  });
  const flow = canvas.getByTestId("authoring-workbench-flow");
  await expect(canvas.getByLabel("画布连线说明")).toContainText(
    "卡片上下位置不代表发生顺序",
  );
  await expect(flow.locator(".react-flow__edge-mediaInput")).toHaveCount(5);
  await canvas
    .getByRole("button", { name: "重置视图布局", exact: true })
    .click();
  await expect(flow.locator(".react-flow__viewport")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, 56, 24)",
  );
  await page.evaluate(async () => document.fonts.ready);
  await expect
    .poll(
      async () =>
        (
          await flow
            .getByRole("article", {
              name: `分支：${original.document.branches[0].name}`,
              exact: true,
            })
            .boundingBox()
        )?.width ?? 0,
    )
    .toBeGreaterThan(280);
  const geometry = await flow.evaluate((element) => {
    const longVerticals = (path: SVGPathElement) => {
      const tokens = path
        .getAttribute("d")!
        .match(/[MLQ]|-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi)!;
      const segments: { x: number; top: number; bottom: number }[] = [];
      let index = 0,
        x = 0,
        y = 0;
      while (index < tokens.length) {
        const command = tokens[index++];
        if (command === "Q") {
          index += 2;
          x = Number(tokens[index++]);
          y = Number(tokens[index++]);
          continue;
        }
        const nextX = Number(tokens[index++]);
        const nextY = Number(tokens[index++]);
        if (
          command === "L" &&
          Math.abs(nextX - x) < 0.01 &&
          Math.abs(nextY - y) > 30
        )
          segments.push({
            x,
            top: Math.min(y, nextY),
            bottom: Math.max(y, nextY),
          });
        x = nextX;
        y = nextY;
      }
      return segments;
    };
    const cards = [
      ...element.querySelectorAll<HTMLElement>('[data-id^="branch:"]'),
    ].map((card) => ({
      id: card.dataset.id!,
      box: card.getBoundingClientRect(),
    }));
    const hits: { edge: string; card: string }[] = [];
    const sources: { source: string; target: string }[] = [];
    const mediaRails: ReturnType<typeof longVerticals> = [];
    const mediaStyles: { stroke: string; dash: string }[] = [];
    for (const edge of element.querySelectorAll<SVGGElement>(
      ".react-flow__edge-mediaInput",
    )) {
      const edgeId = edge.getAttribute("data-id")!;
      const [source, target] = JSON.parse(edgeId) as string[];
      sources.push({ source, target });
      const path = edge.querySelector<SVGPathElement>(
        ".react-flow__edge-path",
      )!;
      mediaRails.push(...longVerticals(path));
      mediaStyles.push({
        stroke: getComputedStyle(path).stroke,
        dash: getComputedStyle(path).strokeDasharray,
      });
      const transform = path.getScreenCTM()!;
      const length = path.getTotalLength();
      for (let offset = 0; offset <= length; offset += 3) {
        const point = path.getPointAtLength(offset);
        const absolute = new DOMPoint(point.x, point.y).matrixTransform(
          transform,
        );
        for (const card of cards) {
          if (card.id === target) continue;
          if (
            absolute.x > card.box.left + 2 &&
            absolute.x < card.box.right - 2 &&
            absolute.y > card.box.top + 2 &&
            absolute.y < card.box.bottom - 2
          )
            hits.push({ edge: edgeId, card: card.id });
        }
      }
    }
    const resultPaths = [
      ...element.querySelectorAll<SVGPathElement>(
        ".react-flow__edge-connection .react-flow__edge-path",
      ),
    ];
    const resultRails = resultPaths.flatMap(longVerticals);
    const resultStyles = resultPaths.map((path) => ({
      stroke: getComputedStyle(path).stroke,
      dash: getComputedStyle(path).strokeDasharray,
    }));
    const overlappingChannels = mediaRails.flatMap((media) =>
      resultRails.filter(
        (result) =>
          Math.abs(media.x - result.x) < 2 &&
          Math.min(media.bottom, result.bottom) -
            Math.max(media.top, result.top) >
            10,
      ),
    );
    const sequencePaths = [
      ...element.querySelectorAll<SVGPathElement>(".react-flow__edge-path"),
    ].filter((path) =>
      ["6px,4px", "6,4"].includes(
        getComputedStyle(path).strokeDasharray.replaceAll(" ", ""),
      ),
    ).length;
    const viewport = element.querySelector<HTMLElement>(
      ".react-flow__viewport",
    )!;
    return {
      sources,
      hits,
      sequencePaths,
      mediaRails,
      resultRails,
      overlappingChannels,
      mediaStyles,
      resultStyles,
      transform: viewport.style.transform,
    };
  });
  expect(geometry.sources).toHaveLength(5);
  expect(
    geometry.sources.every((source) => source.source === "media:input"),
  ).toBe(true);
  expect(new Set(geometry.sources.map((source) => source.target)).size).toBe(5);
  expect(geometry.sequencePaths).toBe(0);
  expect(geometry.hits).toEqual([]);
  expect(geometry.mediaRails.length).toBeGreaterThanOrEqual(3);
  expect(geometry.resultRails.length).toBeGreaterThan(0);
  expect(geometry.overlappingChannels).toEqual([]);
  expect(
    geometry.mediaStyles.every(
      (style) => style.stroke === "rgb(15, 153, 148)" && style.dash !== "none",
    ),
  ).toBe(true);
  expect(
    geometry.resultStyles.every(
      (style) => style.stroke !== "rgb(15, 153, 148)" && style.dash === "none",
    ),
  ).toBe(true);
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: info.outputPath("01-shared-input-native-upper.png"),
    fullPage: true,
  });
  await panToCard(page, flow, original.document.branches[2].name);
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: info.outputPath("02-shared-input-native-middle.png"),
    fullPage: true,
  });
  await panToCard(page, flow, original.document.branches[4].name);
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: info.outputPath("03-shared-input-native-lower.png"),
    fullPage: true,
  });
  const after = await request.get(`${qaAuthoring}/skills/${original.skill_id}`);
  expect(after.status()).toBe(200);
  expect(await after.json()).toEqual(original);
  expect(denied).toEqual([]);
  await writeFile(
    info.outputPath("fanout-geometry-and-preservation.json"),
    JSON.stringify(
      {
        skill_id: original.skill_id,
        ...geometry,
        ast_unchanged: true,
        model_posts: denied,
      },
      null,
      2,
    ),
  );
});
test.afterEach(async ({ context }) => context.unrouteAll({ behavior: "wait" }));
