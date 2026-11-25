import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import type { SavedAuthoring } from "../../src/data/authoringApi";

async function read(
  request: APIRequestContext,
  id: string,
): Promise<SavedAuthoring> {
  const r = await request.get(`${qaAuthoring}/skills/${id}`);
  expect(r.status()).toBe(200);
  return r.json();
}
async function scene(page: Page) {
  await page.getByRole("button", { name: "画面与区域", exact: true }).click();
  const panel = page.getByRole("region", {
    name: "服务端场景标注",
    exact: true,
  });
  await expect(
    panel
      .getByRole("img", { name: "原图归一化标注画布", exact: true })
      .locator("image"),
  ).toHaveAttribute("href", /^blob:/);
  return panel;
}
async function draw(page: Page, coordinates: number[][], finish = true) {
  const panel = page.getByRole("region", {
    name: "服务端场景标注",
    exact: true,
  });
  const canvas = panel.getByRole("img", {
    name: "原图归一化标注画布",
    exact: true,
  });
  await expect(canvas).toHaveAttribute("data-drawing", "true");
  const image = canvas.locator("image");
  await image.scrollIntoViewIfNeeded();
  const bounds = await image.boundingBox();
  expect(bounds).not.toBeNull();
  for (const [x, y] of coordinates)
    await image.click({
      position: { x: x * bounds!.width, y: y * bounds!.height },
    });
  if (finish)
    await panel.getByRole("button", { name: "标注完成", exact: true }).click();
}
async function saveCheckReload(
  page: Page,
  request: APIRequestContext,
  id: string,
  expectedStatus = "compiled",
) {
  const write = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname === `/api/authoring/skills/${id}`,
  );
  await page
    .getByRole("button", { name: "保存草稿到服务器", exact: true })
    .click();
  expect((await write).status()).toBe(200);
  await expect(
    page.getByRole("status").filter({ hasText: "已保存到服务器" }),
  ).toBeVisible();
  const saved = await read(request, id);
  await page
    .getByRole("button", { name: "视频验证（真实）", exact: true })
    .click();
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/authoring/compile",
  );
  await page
    .getByRole("button", { name: /^(检查配置|重新检查配置|保存并检查配置)$/ })
    .click();
  const report = await (await response).json();
  expect(report.compiler_version).toBe("authoring-media.14");
  expect(report.status, JSON.stringify(report.issues)).toBe(expectedStatus);
  if (expectedStatus === "blocked") expect(report.artifact).toBeNull();
  expect(report.models_called).toBe(false);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "画面与区域", exact: true }),
  ).toBeVisible();
  expect(await read(request, id)).toEqual(saved);
  await scene(page);
  return { saved, report };
}

for (const id of ["P04_highway_congestion", "P05_highway_wrong_way"]) {
  test(`${id} has a human editable one-two-three-region save/check/reload workflow`, async ({
    page,
    context,
    request,
  }, info) => {
    test.skip(
      process.env.VSF_TRAFFIC_REGIONS_E2E !== "1",
      "QA6177 only; no model requests",
    );
    test.setTimeout(180000);
    page.setDefaultTimeout(10000);
    await isolateAuthoring(context);
    const forbidden: string[] = [];
    for (const endpoint of ["generate", "image-runs", "video-runs"])
      await context.route(`**/api/authoring/${endpoint}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        forbidden.push(endpoint);
        return route.abort();
      });
    const common = new UnifiedPage(page);
    await common.library();
    await common.cases();
    await common
      .case(id)
      .getByRole("button", { name: "新建副本", exact: true })
      .click();
    await expect(page).toHaveURL(/\/skills\/skill_[a-f0-9]{32}\/editor$/);
    const skillId = new URL(page.url()).pathname.split("/")[2];
    const initial = await read(request, skillId);
    const region = initial.document.resources.find(
      (r) => r.resource_type === "region",
    )!;
    const direction = initial.document.resources.find(
      (r) => r.resource_type === "direction",
    );
    let panel = await scene(page);
    await panel
      .getByRole("button", { name: `选择资源：${region.name}`, exact: true })
      .click();
    const initialScene = initial.document.scene_profiles.find(
      (s) => s.scene_profile_id === initial.document.active_scene_profile_id,
    )!;
    const regions = initialScene.collections.find(
      (c) => c.requirement_id === region.key,
    )!;
    for (let remaining = regions.items.length; remaining > 1; remaining--) {
      await panel
        .getByRole("combobox", { name: "正在编辑哪一处", exact: true })
        .selectOption({
          label: `${region.name} · 第${remaining}块区域（已绘制）`,
        });
      await panel
        .getByRole("button", { name: "删除当前这块区域", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "删除当前标注", exact: true })
        .getByRole("button", { name: "仅删除这处标注", exact: true })
        .click();
    }
    // This is an editor/contract matrix, not traffic accuracy acceptance.
    // Draw the first area explicitly so later independent areas do not overlap
    // the preset's wide original polygon and acquire ambiguous direction owners.
    await panel
      .getByRole("button", { name: "清空当前实例重画", exact: true })
      .click();
    await draw(page, [
      [0.05, 0.2],
      [0.25, 0.2],
      [0.25, 0.8],
      [0.05, 0.8],
    ]);
    if (direction) {
      await panel
        .getByRole("button", {
          name: `选择资源：${direction.name}`,
          exact: true,
        })
        .click();
      await panel
        .getByRole("button", { name: "清空当前实例重画", exact: true })
        .click();
      await draw(page, [
        [0.15, 0.3],
        [0.15, 0.7],
      ]);
    }
    const matrix = [];
    for (let count = 1; count <= 3; count++) {
      panel = await scene(page);
      if (count > 1) {
        await panel
          .getByRole("button", {
            name: `选择资源：${region.name}`,
            exact: true,
          })
          .click();
        await panel
          .getByRole("button", { name: "再画一块区域", exact: true })
          .click();
        const left = 0.1 + 0.25 * (count - 1);
        await draw(page, [
          [left, 0.2],
          [left + 0.2, 0.2],
          [left + 0.2, 0.8],
          [left, 0.8],
        ]);
        if (direction) {
          await panel
            .getByRole("button", {
              name: `选择资源：${direction.name}`,
              exact: true,
            })
            .click();
          await panel
            .getByRole("button", { name: "再画一条方向", exact: true })
            .click();
          await draw(
            page,
            [
              [left + 0.1, 0.3],
              [left + 0.1, 0.7],
            ],
            false,
          );
          await expect(
            panel.getByRole("button", { name: "标注完成", exact: true }),
          ).toBeDisabled();
          await panel
            .getByRole("combobox", { name: "方向对应的区域组", exact: true })
            .selectOption({ label: region.name });
          await panel
            .getByRole("combobox", { name: "当前方向对应的区域", exact: true })
            .selectOption({ label: `${region.name} · 第${count}块区域` });
          await panel
            .getByRole("button", { name: "标注完成", exact: true })
            .click();
        }
      }
      const { saved, report } = await saveCheckReload(page, request, skillId);
      const active = saved.document.scene_profiles.find(
        (s) => s.scene_profile_id === saved.document.active_scene_profile_id,
      )!;
      const currentRegions = active.collections.find(
        (c) => c.requirement_id === region.key,
      )!;
      expect(currentRegions.items).toHaveLength(count);
      expect(saved.document.branches).toEqual(initial.document.branches);
      expect(saved.document.results).toEqual(initial.document.results);
      if (direction) {
        const currentDirections = active.collections.find(
          (c) => c.requirement_id === direction.key,
        )!;
        expect(currentDirections.items).toHaveLength(count);
        expect(
          new Set(currentDirections.items.map((i) => i.paired_resource_id)),
        ).toEqual(new Set(currentRegions.items.map((i) => i.resource_id)));
        await panel
          .getByRole("button", {
            name: `选择资源：${direction.name}`,
            exact: true,
          })
          .click();
      } else {
        const counter = saved.document.branches
          .flatMap((b) => b.conditions)
          .find((c) => c.capability_id === "measure.count")!;
        expect(counter.parameters).toMatchObject({
          group_by: "region",
          scope: `resource:${region.key}`,
          threshold: 4,
        });
        await expect(panel).toContainText("每块区域分别统计、分别比较数量阈值");
      }
      await page.screenshot({
        path: info.outputPath(`${id}-${count}-regions-saved.png`),
        fullPage: true,
      });
      if (direction) {
        if (count > 1)
          await panel
            .getByRole("combobox", { name: "正在编辑哪一处", exact: true })
            .selectOption({
              label: `${direction.name} · 第${count}条方向（已绘制）`,
            });
        const pairing = panel.getByRole("combobox", {
          name: "当前方向对应的区域",
          exact: true,
        });
        await expect(pairing).toHaveValue(
          currentRegions.items[count - 1].resource_id,
        );
        await pairing.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: info.outputPath(`${id}-${count}-pairing-controls.png`),
          fullPage: true,
        });
      }
      matrix.push({
        count,
        revision: saved.revision,
        compile_status: report.status,
        compiler_version: report.compiler_version,
        scene: active,
        branches_preserved: true,
        outputs_preserved: true,
      });
    }
    let overlapCheck: unknown = null;
    if (direction) {
      panel = await scene(page);
      await panel
        .getByRole("button", { name: `选择资源：${region.name}`, exact: true })
        .click();
      await panel
        .getByRole("combobox", { name: "正在编辑哪一处", exact: true })
        .selectOption({ label: `${region.name} · 第3块区域（已绘制）` });
      await panel
        .getByRole("button", { name: "清空当前实例重画", exact: true })
        .click();
      await draw(page, [
        [0.1, 0.3],
        [0.45, 0.3],
        [0.45, 0.7],
        [0.1, 0.7],
      ]);
      const blocked = await saveCheckReload(page, request, skillId, "blocked");
      expect(JSON.stringify(blocked.report.issues)).toContain("重叠");
      await page.screenshot({
        path: info.outputPath(`${id}-overlap-retained-after-block.png`),
        fullPage: true,
      });
      panel = await scene(page);
      await panel
        .getByRole("button", { name: `选择资源：${region.name}`, exact: true })
        .click();
      await panel
        .getByRole("combobox", { name: "正在编辑哪一处", exact: true })
        .selectOption({ label: `${region.name} · 第3块区域（已绘制）` });
      await panel
        .getByRole("button", { name: "清空当前实例重画", exact: true })
        .click();
      await draw(page, [
        [0.6, 0.2],
        [0.8, 0.2],
        [0.8, 0.8],
        [0.6, 0.8],
      ]);
      const restored = await saveCheckReload(page, request, skillId);
      overlapCheck = {
        status: blocked.report.status,
        compiler_version: blocked.report.compiler_version,
        issues: blocked.report.issues,
        saved_draft_retained: true,
        restored_revision: restored.saved.revision,
        restored_compile_status: restored.report.status,
      };
    }
    expect(forbidden).toEqual([]);
    await info.attach("traffic-region-gui-matrix", {
      body: JSON.stringify(
        { skillId, example: id, matrix, overlapCheck, model_posts: forbidden },
        null,
        2,
      ),
      contentType: "application/json",
    });
  });
}
test.afterEach(async ({ context }) => context.unrouteAll({ behavior: "wait" }));
