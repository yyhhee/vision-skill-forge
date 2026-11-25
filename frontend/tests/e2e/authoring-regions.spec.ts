import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { RegionAuthoringPage, regionPhoto } from "./RegionAuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { AuthoringPage } from "./AuthoringPage";

test.describe("exact image regions", () => {
  test.skip(
    process.env.VSF_REGION_E2E !== "1",
    "Requires new6175 + isolated6177; no normal data",
  );
  test.beforeEach(async ({ context }) => isolateAuthoring(context));
  // Let aborted scene-image proxy requests finish before the browser context
  // closes. Do not ignore handler errors or leave fetches running after a test.
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
  });
  test("draw → save → compile shared detector → wrong image blocked → reload intact", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const ui = new RegionAuthoringPage(page, request);
    const row = await ui.createAndDraw();
    expect(
      row.document.scene_profiles[0].collections[0].items[0].geometry.points,
    ).toHaveLength(4);
    await ui.compile();
    const report = await (
      await request.post(`${qaAuthoring}/compile`, { data: row.document })
    ).json();
    expect(report.compiler_version).toBe("authoring-media.14");
    expect(
      report.artifact.spec.nodes.filter((n: any) => n.op === "rex.ground@1.1"),
    ).toHaveLength(1);
    expect(
      report.artifact.spec.nodes.some(
        (n: any) => n.op === "measure.region_count@1.2",
      ),
    ).toBe(true);
    await ui.imageTab();
    await page
      .getByLabel(/上传验证图片/)
      .setInputFiles(resolve("public/assets/media/construction-clean.png"));
    await expect(page.getByRole("alert")).toContainText(
      "验证图片与标注原图不一致",
    );
    await page.getByRole("checkbox", { name: /确认将所选图片发送/ }).check();
    await expect(
      page.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
    expect(
      await (
        await request.get(`${qaAuthoring}/image-runs?skill_id=${row.skill_id}`)
      ).json(),
    ).toEqual([]);
    await page.screenshot({
      path: info.outputPath("wrong-image-blocked.png"),
      fullPage: true,
    });
    await page.reload();
    const workspace = new AuthoringPage(page);
    await workspace.openSettings();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      row.document.display_name,
    );
    expect(
      (
        await (
          await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
        ).json()
      ).document,
    ).toEqual(row.document);
  });
  test("multiple scenes require a saved explicit choice; viewing alone does not switch runtime", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(60000);
    const ui = new RegionAuthoringPage(page, request);
    const row = await ui.createAndDraw();
    const second = structuredClone(row.document.scene_profiles[0]);
    second.scene_profile_id = "second_scene";
    second.display_name = "第二个标注场景";
    second.collections[0].items[0].resource_id = "second_region";
    row.document.scene_profiles.push(second);
    // Upload binds the first source. This fixture explicitly tests no saved selection.
    row.document.active_scene_profile_id = null;
    const saved = await request.put(`${qaAuthoring}/skills/${row.skill_id}`, {
      data: { expected_revision: row.revision, document: row.document },
    });
    expect(saved.ok()).toBe(true);
    await page.reload();
    await page.getByRole("button", { name: "画面与区域", exact: true }).click();
    await expect(
      page.getByText(/尚未选择，多个场景不会自动合并/),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "当前标注场景", exact: true })
      .selectOption("second_scene");
    expect(
      (
        await (
          await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
        ).json()
      ).document.active_scene_profile_id,
    ).toBeNull();
    const blocked = await (
      await request.post(`${qaAuthoring}/compile`, { data: row.document })
    ).json();
    expect(blocked.status).toBe("blocked");
    await page
      .getByRole("button", { name: "将当前场景用于图片运行", exact: true })
      .click();
    await new AuthoringPage(page).save();
    await ui.compile();
    const changed = await (
      await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
    ).json();
    expect(changed.document.active_scene_profile_id).toBe("second_scene");
    expect(changed.document.scene_profiles[0]).toEqual(
      row.document.scene_profiles[0],
    );
    await page.screenshot({
      path: info.outputPath("explicit-runtime-scene.png"),
      fullPage: true,
    });
  });
  test("real Rex uses the annotated image, filtered entities and per-region counts", async ({
    page,
    request,
  }, info) => {
    test.skip(
      process.env.VSF_REAL_REGION_E2E !== "1",
      "Explicit real Rex request on QA data only; not P09 no-helmet accuracy",
    );
    test.setTimeout(180000);
    const ui = new RegionAuthoringPage(page, request);
    const row = await ui.createAndDraw();
    await ui.compile();
    await ui.imageTab();
    await page.getByLabel(/上传验证图片/).setInputFiles(regionPhoto);
    await expect(
      page.getByAltText("本次上传并完成方向归一化的真实图片"),
    ).toBeVisible();
    await expect(page.getByText(/验证图片与标注原图不一致/)).toHaveCount(0);
    await page.getByRole("checkbox", { name: /确认将所选图片发送/ }).check();
    await page
      .getByRole("button", { name: "开始真实图片检测", exact: true })
      .click();
    const result = page.getByRole("region", {
      name: "本次真实运行结果",
      exact: true,
    });
    await expect(
      result.getByRole("heading", {
        name: "执行完成（效果仍需人工确认）",
        exact: true,
      }),
    ).toBeVisible({ timeout: 120000 });
    const history = await (
      await request.get(`${qaAuthoring}/image-runs?skill_id=${row.skill_id}`)
    ).json();
    const record = await (
      await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
    ).json();
    expect(record.model_calls).toBe(1);
    expect(record.results[0].items.length).toBeGreaterThan(0);
    expect(record.results[1].items[0].value).toBe(
      record.results[0].items.length,
    );
    await info.attach("real-region-run", {
      body: JSON.stringify(record, null, 2),
      contentType: "application/json",
    });
    const annotation = result.getByRole("img", { name: /真实业务输出标注/ });
    await annotation.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        annotation.evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath("real-region-annotation.png"),
      fullPage: true,
    });
    await page.reload();
    await ui.imageTab();
    await page.getByRole("button", { name: /修订2 · 执行完成/ }).click();
    await expect(
      page.getByRole("region", { name: "本次真实运行结果", exact: true }),
    ).toContainText("实际模型请求：1次");
    expect(
      await (
        await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
      ).json(),
    ).toEqual(record);
  });
});
