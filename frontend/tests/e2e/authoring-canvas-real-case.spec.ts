import { expect, test } from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { testOrigin } from "../testOrigin";
import type { SavedAuthoring } from "../../src/data/authoringApi";

test("existing case copy → canvas edit → save/reload → one real Rex run → immutable history", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    process.env.VSF_CANVAS_REAL_IMAGE_E2E !== "1" ||
      !process.env.VSF_CANVAS_SOURCE_SKILL_ID ||
      !process.env.VSF_REAL_IMAGE_PATH,
    "Explicit local case and real model opt-in required",
  );
  test.setTimeout(180000);
  await isolateAuthoring(context);
  const originalUrl = `${testOrigin}/api/authoring/skills/${process.env.VSF_CANVAS_SOURCE_SKILL_ID}`;
  const originalResponse = await request.get(originalUrl);
  expect(originalResponse.ok()).toBe(true);
  const original = (await originalResponse.json()) as SavedAuthoring;
  const document = structuredClone(original.document);
  document.display_name = `QA画布已有案例-${crypto.randomUUID()}`;
  const created = await request.post(`${qaAuthoring}/skills/from-draft`, {
    data: { creation_id: crypto.randomUUID().replaceAll("-", ""), document },
  });
  expect(created.ok()).toBe(true);
  const copy = (await created.json()) as SavedAuthoring;
  const output = copy.document.results[0];
  expect(output).toBeTruthy();
  await page.goto(`/skills/${copy.skill_id}/editor`);
  await page.getByRole("button", { name: "仅画布", exact: true }).click();
  const canvas = page.getByRole("region", {
    name: "服务端技能画布",
    exact: true,
  });
  await canvas.getByRole("button", { name: "查看全图", exact: true }).click();
  await canvas
    .getByRole("button", { name: `编辑业务输出：${output.name}`, exact: true })
    .click();
  const inspector = page.getByRole("complementary", { name: "编辑配置与待办" });
  await inspector
    .getByRole("group", { name: output.name, exact: true })
    .getByRole("textbox", { name: "输出名称", exact: true })
    .fill(`${output.name} · 画布验证`);
  await inspector
    .getByRole("button", { name: "关闭编辑面板", exact: true })
    .click();
  await page
    .getByRole("button", { name: "保存草稿到服务器", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "已保存到服务器" }),
  ).toBeVisible();
  const saved = (await (
    await request.get(`${qaAuthoring}/skills/${copy.skill_id}`)
  ).json()) as SavedAuthoring;
  const expected = structuredClone(copy.document);
  expected.results[0].name = `${output.name} · 画布验证`;
  expect(saved.document).toEqual(expected);
  await page.reload();
  await expect(
    canvas.getByRole("button", { name: "设置输入画面", exact: true }),
  ).toBeVisible();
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
  await page
    .getByLabel(/上传验证图片/)
    .setInputFiles(process.env.VSF_REAL_IMAGE_PATH!);
  await expect(
    page.getByAltText("本次上传并完成方向归一化的真实图片"),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: /确认将所选图片发送/ }).check();
  const started = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/authoring/image-runs" &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "开始真实图片检测", exact: true })
    .click();
  expect((await started).status()).toBe(202);
  const result = page.getByRole("region", {
    name: "本次真实运行结果",
    exact: true,
  });
  await expect(
    result.getByRole("heading", { name: /执行完成|执行失败|服务中断/ }),
  ).toBeVisible({ timeout: 120000 });
  const history = await (
    await request.get(`${qaAuthoring}/image-runs?skill_id=${copy.skill_id}`)
  ).json();
  expect(history).toHaveLength(1);
  const record = await (
    await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
  ).json();
  await info.attach("real-canvas-case-run", {
    body: JSON.stringify(
      { source_revision: original.revision, record },
      null,
      2,
    ),
    contentType: "application/json",
  });
  await page.screenshot({
    path: info.outputPath("real-canvas-case-result.png"),
    fullPage: true,
    animations: "disabled",
    caret: "hide",
  });
  expect(record.model_calls).toBe(1);
  expect(record.status).toBe("succeeded");
  expect(record.results).toHaveLength(saved.document.results.length);
  await page.reload();
  expect(
    await (
      await request.get(`${qaAuthoring}/image-runs/${record.run_id}`)
    ).json(),
  ).toEqual(record);
  expect(await (await request.get(originalUrl)).json()).toEqual(original);
});
