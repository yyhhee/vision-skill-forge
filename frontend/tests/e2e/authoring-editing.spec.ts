import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test.describe("full authoring structure with real isolated API", () => {
  test.skip(
    process.env.VSF_AUTHORING_E2E !== "1",
    "Requires the dedicated QA API on6177, never the user database",
  );
  test.beforeEach(async ({ context }) => isolateAuthoring(context));
  test("tree, condition time, sequence, scene, output, import and undo survive server reload", async ({
    page,
    request,
  }, info) => {
    test.setTimeout(90000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = new AuthoringPage(page);
    await ui.goto();
    const name = `QA完整编辑-${crypto.randomUUID()}`;
    await ui.create(name);
    await page
      .getByRole("combobox", { name: "媒体能力", exact: true })
      .selectOption("video");
    await ui.addTargets("car");
    await page.getByLabel("条件名称", { exact: true }).fill("车辆检测");
    await page
      .getByRole("button", { name: "加 AND 括号组", exact: true })
      .click();
    await page
      .getByRole("region", { name: "完整条件树", exact: true })
      .getByRole("button", { name: "待配置条件 · 条件", exact: true })
      .click();
    await page.getByLabel(/目标类别（必填）/).fill("truck");
    await page.getByLabel("条件名称", { exact: true }).fill("其它车辆");
    await page
      .getByRole("region", { name: "完整条件树", exact: true })
      .getByRole("button", { name: "车辆检测 · 条件", exact: true })
      .click();
    await page.getByText("时间与有效期 · 车辆检测", { exact: true }).click();
    await page
      .getByRole("combobox", { name: "满足多久才成立", exact: true })
      .selectOption("continuous");
    await page.getByLabel("持续或累计时长（秒）", { exact: true }).fill("2");
    await page
      .getByRole("combobox", { name: "按什么分别计时", exact: true })
      .selectOption("object");
    await page
      .getByRole("combobox", { name: "计时对象或区域", exact: true })
      .selectOption({ label: "检测分支 1 / 车辆检测" });
    await ui.addTargets("machine");
    await page.getByLabel("条件名称", { exact: true }).fill("设备检测");
    await page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "分支编排", exact: true })
      .click();
    await page.getByRole("button", { name: "新建编排组", exact: true }).click();
    await page.getByLabel("编排组名称", { exact: true }).fill("先后检查");
    await page
      .getByRole("combobox", { name: "分支之间的关系", exact: true })
      .selectOption("sequence");
    await page
      .getByRole("checkbox", { name: "检测分支 1", exact: true })
      .check();
    await page
      .getByRole("checkbox", { name: "检测分支 2", exact: true })
      .check();
    await page.getByRole("button", { name: "步骤2上移", exact: true }).click();
    await page
      .getByRole("combobox", {
        name: "从前一步什么时候开始计间隔",
        exact: true,
      })
      .selectOption("previous.end");
    await page
      .getByLabel("最长间隔（秒，留空不限制）", { exact: true })
      .fill("9");
    await page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "判定与输出", exact: true })
      .click();
    await page
      .getByRole("button", { name: "从首个分支或组建立最终判定", exact: true })
      .click();
    await page
      .getByRole("checkbox", { name: "编排组 / 先后检查", exact: true })
      .check();
    await page
      .getByRole("checkbox", { name: "检测分支 1", exact: true })
      .uncheck();
    await page
      .getByRole("button", { name: "添加业务输出", exact: true })
      .click();
    await page.getByLabel("输出名称", { exact: true }).fill("车辆列表");
    await page
      .getByRole("combobox", { name: "输出来源", exact: true })
      .selectOption({ label: "检测分支 1 / 车辆检测" });
    await page
      .getByRole("combobox", { name: "业务结果类型", exact: true })
      .selectOption("entities");
    await page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "画面与区域", exact: true })
      .click();
    await page
      .getByLabel("标注图片", { exact: true })
      .setInputFiles(resolve("public/assets/media/construction-clean.png"));
    await expect(
      page.getByText("原图已关联到草稿；保存草稿后，重新打开可自动显示。", {
        exact: true,
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: "添加区域", exact: true }).click();
    const svg = page.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    await svg.scrollIntoViewIfNeeded();
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    for (const [x, y] of [
      [0.25, 0.25],
      [0.75, 0.25],
      [0.75, 0.75],
      [0.25, 0.75],
    ])
      await svg.click({ position: { x: box!.width * x, y: box!.height * y } });
    await page.getByRole("button", { name: "标注完成", exact: true }).click();
    await ui.save();
    const rows = await (await request.get(`${qaAuthoring}/skills`)).json();
    const row = rows.find((r: any) => r.document.display_name === name);
    expect(row.document.branches[0].conditions[0].children).toHaveLength(2);
    expect(
      row.document.branches[0].conditions[0].children[0].time.duration_seconds,
    ).toBe(2);
    expect(row.document.patterns[0].branch_keys).toEqual([
      row.document.branches[1].key,
      row.document.branches[0].key,
    ]);
    expect(row.document.patterns[0].transition.maximum_seconds).toBe(9);
    expect(row.document.scene_profiles[0].collections[0].completed).toBe(true);
    expect(
      row.document.scene_profiles[0].collections[0].items[0].geometry.points,
    ).toHaveLength(4);
    expect(row.document.scene_profiles[0].media_fingerprint).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(row.validation.can_run).toBe(false);
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/skills/${row.skill_id}/editor$`));
    await ui.openSettings();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    await ui.closeSettings();
    await page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "分支编排", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "选择要编辑的组", exact: true })
      .selectOption({ label: "先后检查" });
    await expect(
      page.getByLabel("最长间隔（秒，留空不限制）", { exact: true }),
    ).toHaveValue("9");
    await ui.openSettings();
    await page.getByLabel("说明（可留空）", { exact: true }).fill("待保护输入");
    const backup = {
      format: "vision-forge-authoring-backup",
      schema_version: 1,
      document: { ...row.document, description: "导入后未保存" },
    };
    await page.getByLabel("导入草稿备份", { exact: true }).setInputFiles({
      name: "full.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await page
      .getByRole("button", { name: "放弃未保存修改并继续", exact: true })
      .click();
    await expect(
      page.getByLabel("说明（可留空）", { exact: true }),
    ).toHaveValue("导入后未保存");
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(
      page.getByLabel("说明（可留空）", { exact: true }),
    ).toHaveValue("待保护输入");
    await page.getByRole("button", { name: "重做", exact: true }).click();
    await expect(
      page.getByLabel("说明（可留空）", { exact: true }),
    ).toHaveValue("导入后未保存");
    const unchanged = await (
      await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
    ).json();
    expect(unchanged.document).toEqual(row.document);
    expect(unchanged.revision).toBe(row.revision);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: info.outputPath("full-editor-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 760, height: 1040 });
    await page.screenshot({
      path: info.outputPath("full-editor-narrow.png"),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
});
