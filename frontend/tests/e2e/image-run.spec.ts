import { test, expect } from "@playwright/test";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test.describe("image input boundary on isolated real API", () => {
  test.skip(process.env.VSF_AUTHORING_E2E !== "1", "Requires isolated6177 API");
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
  });
  test("invalid image is rejected before model; missing compile and consent block start", async ({
    page,
    request,
  }) => {
    const ui = new AuthoringPage(page);
    await ui.goto();
    const name = `QA图片边界-${crypto.randomUUID()}`;
    await ui.create(name);
    await ui.closeSettings();
    await page
      .getByRole("button", { name: "图片验证（真实）", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
    await page.getByLabel(/上传验证图片/).setInputFiles({
      name: "corrupt.png",
      mimeType: "image/png",
      buffer: Buffer.from("this is not an image"),
    });
    await expect(page.getByRole("alert")).toContainText("图片内容无效");
    await expect(
      page.getByAltText("本次上传并完成方向归一化的真实图片"),
    ).toHaveCount(0);
    const rows = await (await request.get(`${qaAuthoring}/skills`)).json();
    const id = rows.find(
      (row: any) => row.document.display_name === name,
    ).skill_id;
    expect(
      await (
        await request.get(`${qaAuthoring}/image-runs?skill_id=${id}`)
      ).json(),
    ).toEqual([]);
  });

  test("real Rex image inference → annotations → reload immutable record", async ({
    page,
    request,
  }, testInfo) => {
    test.skip(
      process.env.VSF_REAL_IMAGE_E2E !== "1" ||
        !process.env.VSF_REAL_IMAGE_PATH,
      "Explicit opt-in and real input file required; no simulated success",
    );
    test.setTimeout(180000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = new AuthoringPage(page);
    await ui.goto();
    const name = `QA真实Rex-${crypto.randomUUID()}`;
    await ui.create(name);
    await ui.addTargets("safety helmet,person");
    await page
      .getByRole("group", { name: "分支：检测分支 1", exact: true })
      .click();
    await page
      .getByRole("button", { name: "添加本分支输出", exact: true })
      .click();
    await page
      .getByLabel("结果类型", { exact: false })
      .selectOption("entities");
    await ui.save();
    await page
      .getByRole("button", { name: "编译检查（不运行）", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "原子计划编译通过 · 尚未运行",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "图片验证（真实）", exact: true })
      .click();
    await expect(page.getByText(/当前：rex-omni-awq/)).toBeVisible();
    await page
      .getByLabel(/上传验证图片/)
      .setInputFiles(process.env.VSF_REAL_IMAGE_PATH!);
    await expect(
      page.getByAltText("本次上传并完成方向归一化的真实图片"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "开始真实图片检测", exact: true }),
    ).toBeDisabled();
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
    await expect(result).toContainText("实际模型请求：1次");
    const photo = result.getByRole("img", { name: /真实业务输出标注/ });
    await expect(photo).toBeVisible();
    await expect
      .poll(() =>
        photo.evaluate(
          (element: HTMLImageElement) =>
            element.complete && element.naturalWidth > 0,
        ),
      )
      .toBe(true);
    const rows = await (await request.get(`${qaAuthoring}/skills`)).json();
    const saved = rows.find((r: any) => r.document.display_name === name);
    const history = await (
      await request.get(`${qaAuthoring}/image-runs?skill_id=${saved.skill_id}`)
    ).json();
    const record = await (
      await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
    ).json();
    expect(record.model_calls).toBe(1);
    expect(record.model_responses.length).toBe(1);
    expect(
      record.results[0].items.some((item: any) => item.label === "person"),
    ).toBe(true);
    await testInfo.attach("real-run-record", {
      body: JSON.stringify(record, null, 2),
      contentType: "application/json",
    });
    await page.screenshot({
      path: testInfo.outputPath("real-image-result.png"),
      fullPage: true,
    });
    await page.reload();
    const skill = page.getByRole("listitem").filter({ hasText: name });
    await skill.getByRole("button").click();
    await page
      .getByRole("button", { name: "图片验证（真实）", exact: true })
      .click();
    await page.getByRole("button", { name: /修订2 · 执行完成/ }).click();
    await expect(
      page.getByRole("region", { name: "本次真实运行结果", exact: true }),
    ).toContainText("实际模型请求：1次");
    expect(
      await (
        await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
      ).json(),
    ).toEqual(record);
    expect(errors).toEqual([]);
  });
});
