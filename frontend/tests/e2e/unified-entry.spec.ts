import { expect, test } from "@playwright/test";
import { UnifiedPage } from "./UnifiedPage";
import { AuthoringPage } from "./AuthoringPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test.describe("unified entry", () => {
  test.skip(
    process.env.VSF_UNIFIED_E2E !== "1",
    "Opt-in normal unified frontend with separate6177; not prototype rollback mode",
  );
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
    // Ordinary runs permit only the test's controlled generation response.
    // The separately named paid planner test needs its existing explicit opt-in.
    for (const endpoint of [
      "image-runs",
      "video-runs",
      ...(process.env.VSF_REAL_GENERATION_E2E === "1" ? [] : ["generate"]),
    ])
      await context.route(`**/api/authoring/${endpoint}`, (route) =>
        route.request().method() === "POST"
          ? route.abort("blockedbyclient")
          : route.fallback(),
      );
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
  });

  test("blank creation uses canonical editor; save and reload same full AST without old cache changes", async ({
    page,
    request,
  }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = new UnifiedPage(page);
    await page.goto("/skills");
    await page.evaluate(() =>
      localStorage.setItem(
        "vsf-frontend-workspace-v1",
        "preserve-existing-raw-cache",
      ),
    );
    await ui.library();
    const name = `QA统一空白-${crypto.randomUUID()}`;
    await ui.createBlank(name);
    await ui.closeSettings();
    await expect(
      page.getByRole("button", { name: "真实技能工作台", exact: true }),
    ).toHaveCount(0);
    const editor = new AuthoringPage(page);
    await editor.addTargets("sofa,chair");
    await editor.save();
    const url = page.url();
    const row = (
      await (await request.get(`${qaAuthoring}/skills`)).json()
    ).find((r: any) => r.document.display_name === name);
    expect(row.document.branches[0].conditions[0].parameters.targets).toEqual([
      "sofa",
      "chair",
    ]);
    await page.reload();
    await ui.openSettings();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    await ui.closeSettings();
    await page.getByRole("button", { name: "技能库", exact: true }).click();
    await page
      .getByRole("article", { name: `技能：${name}`, exact: true })
      .getByRole("button", { name: "打开编辑", exact: true })
      .click();
    await expect(page).toHaveURL(url);
    expect(
      (
        await (
          await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
        ).json()
      ).document,
    ).toEqual(row.document);
    expect(
      await page.evaluate(() =>
        localStorage.getItem("vsf-frontend-workspace-v1"),
      ),
    ).toBe("preserve-existing-raw-cache");
    await page.screenshot({
      path: info.outputPath("canonical-editor.png"),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });

  test("all13 saved cases load editable configuration without source-package UI or regeneration", async ({
    page,
    request,
  }, info) => {
    let generations = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/authoring/generate") && r.method() === "POST")
        generations++;
    });
    const ui = new UnifiedPage(page);
    await ui.library();
    await ui.cases();
    await page.screenshot({
      path: info.outputPath("new-case-catalog.png"),
      fullPage: true,
    });
    const p09 = ui.case("P09_no_helmet");
    await expect(page.getByRole("article", { name: /^案例：P/ })).toHaveCount(
      13,
    );
    await expect(
      page.getByRole("button", {
        name: /查看原执行包|查看原编辑文档|下载原资料备份/,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "原配置只读预览", exact: true }),
    ).toHaveCount(0);
    await p09.getByRole("button", { name: /^(加载技能|继续编辑)$/ }).click();
    const original = await (
      await request.get(`${qaAuthoring}/examples/P09_no_helmet`)
    ).json();
    await expect(page).toHaveURL(/\/skills\/skill_[0-9a-f]{32}\/editor$/);
    const id = new URL(page.url()).pathname.split("/")[2];
    const loaded = await (
      await request.get(`${qaAuthoring}/skills/${id}`)
    ).json();
    expect(loaded.document.reuse_origin.kind).toBe("bundled_example");
    expect(loaded.document.reuse_origin.source_id).toBe(original.id);
    expect(loaded.document.branches.length).toBeGreaterThan(0);
    expect(generations).toBe(0);
  });

  test("controlled case generation saves independent lineage and enters same editor (not accuracy proof)", async ({
    page,
    request,
  }, info) => {
    const original = await (
      await request.get(`${qaAuthoring}/examples/P01_fire_smoke`)
    ).json();
    const canonical = await (
      await request.post(`${qaAuthoring}/preview`, {
        data: {
          display_name: "受控案例编排",
          source_type: "natural_language",
          media_requirement: "image",
          generation: {
            generation_id: `generation_${"a".repeat(32)}`,
            original_instruction: original.instruction,
            model: "controlled-test",
            prompt_version: "test",
            registry_hash: "a".repeat(64),
            response_hash: "b".repeat(64),
            generated_document_hash: "c".repeat(64),
            generated_at: "2026-10-25T12:00:00Z",
          },
          branches: [
            {
              key: "fire_smoke",
              name: "烟火",
              media_type: "image",
              conditions: [
                {
                  key: "detect",
                  name: "检测烟火",
                  capability_id: "target.detect",
                  parameters: { targets: ["smoke", "fire"] },
                },
              ],
            },
          ],
          results: [
            {
              key: "out",
              name: "烟火目标",
              source_ref: "condition:detect",
              result_kind: "entities",
            },
          ],
        },
      })
    ).json();
    const compilation = await (
      await request.post(`${qaAuthoring}/compile`, { data: canonical.document })
    ).json();
    let calls = 0;
    await page.route("**/api/authoring/generation-model", (route) =>
      route.fulfill({
        json: {
          configured: true,
          model: "controlled-test",
          connection_checked: false,
          message: "受控响应，不是模型效果",
        },
      }),
    );
    await page.route("**/api/authoring/generate", async (route) => {
      calls++;
      expect(route.request().postDataJSON().instruction).toBe(
        original.instruction,
      );
      await route.fulfill({
        json: {
          ...canonical,
          compilation,
          model_calls: 1,
          elapsed_ms: 1,
          boundary: "受控测试",
        },
      });
    });
    await page.goto("/skills/new?example=P01_fire_smoke");
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue(original.instruction);
    await page
      .getByRole("combobox", { name: "生成媒体类型", exact: true })
      .selectOption("image");
    await page.getByRole("checkbox").check();
    await page
      .getByRole("button", { name: "生成待审核草稿", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "生成完成 · 请审核业务含义",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "用此草稿新建技能并编辑", exact: true })
      .click();
    await expect(page).toHaveURL(/\/skills\/skill_[0-9a-f]{32}\/editor$/);
    const ui = new UnifiedPage(page);
    await ui.openSettings();
    await page.getByText("备份与更多操作", { exact: true }).click();
    await expect(page.getByText(/参考案例：烟火检测/)).toBeVisible();
    const id = new URL(page.url()).pathname.split("/")[2];
    const row = await (await request.get(`${qaAuthoring}/skills/${id}`)).json();
    expect(row.document.reference_example.source_sha256).toBe(
      original.source_sha256,
    );
    await page.reload();
    await ui.openSettings();
    await page.getByText("备份与更多操作", { exact: true }).click();
    await page.getByText(/参考案例：烟火检测/).click();
    await expect(
      page.getByText(new RegExp(original.source_sha256)),
    ).toBeVisible();
    expect(calls).toBe(1);
    await page.screenshot({
      path: info.outputPath("case-editor.png"),
      fullPage: true,
    });
  });

  test("creation edits are guarded; failed library and missing IDs never fall back to demos", async ({
    page,
  }) => {
    await page.goto("/skills/new");
    await page.getByRole("button", { name: "空白创建", exact: true }).click();
    await page.getByLabel("技能名称", { exact: true }).fill("保留此输入");
    await page.getByRole("button", { name: "一句话创建", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "继续填写", exact: true }).click();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      "保留此输入",
    );
    await page.getByRole("button", { name: "返回技能库", exact: true }).click();
    await page
      .getByRole("button", { name: "放弃输入并继续", exact: true })
      .click();
    await page.route("**/api/authoring/skills", (route) =>
      route.fulfill({ status: 503, json: { message: "受控断开" } }),
    );
    await page.reload();
    await expect(page.getByRole("alert")).toContainText("不会回退为演示技能");
    await expect(page.getByRole("article", { name: /^技能：/ })).toHaveCount(0);
    await page.goto(`/skills/skill_${"0".repeat(32)}/editor`);
    await expect(page.getByRole("alert")).toContainText(
      "不会替换为其它技能或演示",
    );
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveCount(0);
  });

  test("task templates enter new creation and never read or rewrite damaged local archives", async ({
    page,
  }) => {
    const ui = new UnifiedPage(page);
    await ui.library();
    const damaged = "preserve-unreadable-local-archive";
    await page.evaluate(
      (raw) => localStorage.setItem("vsf-frontend-workspace-v1", raw),
      damaged,
    );
    await page.reload();
    await ui.cases();
    await expect(page.getByRole("article", { name: /^案例：P/ })).toHaveCount(
      13,
    );
    await expect(
      page.getByRole("article", { name: /^案例：template:/ }),
    ).toHaveCount(0);
    await expect(
      page.getByText("前端旧资料与本机技能（原配置保留）", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /查看完整旧配置|根据旧描述新建/ }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "新建技能", exact: true }).click();
    await page.getByText("任务描述参考", { exact: true }).click();
    await page
      .getByRole("button", { name: "黄色沙发与白色椅子", exact: true })
      .click();
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue("检测画面中是否同时出现黄色沙发和白色椅子。");
    expect(
      await page.evaluate(() =>
        localStorage.getItem("vsf-frontend-workspace-v1"),
      ),
    ).toBe(damaged);
  });

  test("live official planner recreates a legacy example through normal new skill entry", async ({
    page,
    request,
  }, info) => {
    test.skip(
      process.env.VSF_REAL_GENERATION_E2E !== "1",
      "Explicit one paid planner request; separate QA data only",
    );
    test.setTimeout(180000);
    let calls = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/authoring/generate") && r.method() === "POST")
        calls++;
    });
    const ui = new UnifiedPage(page);
    // The normal case entry loads its saved skill. Explicit regeneration is a
    // separate opt-in planner test using the preserved description URL.
    await page.goto("/skills/new?example=P13_bridge_damage");
    await expect(
      page.getByRole("combobox", { name: "生成媒体类型", exact: true }),
    ).toHaveValue("both");
    await page
      .getByRole("combobox", { name: "生成媒体类型", exact: true })
      .selectOption("image");
    const name = `QA真实旧案例-${crypto.randomUUID()}`;
    await page.getByLabel("生成技能名称", { exact: true }).fill(name);
    await page.getByRole("checkbox").check();
    await page
      .getByRole("button", { name: "生成待审核草稿", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "生成完成 · 请审核业务含义",
        exact: true,
      }),
    ).toBeVisible({ timeout: 140000 });
    await page.screenshot({
      path: info.outputPath("live-p13-preview.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "用此草稿新建技能并编辑", exact: true })
      .click();
    await expect(page).toHaveURL(/\/skills\/skill_[0-9a-f]{32}\/editor$/);
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    const id = new URL(page.url()).pathname.split("/")[2];
    const row = await (await request.get(`${qaAuthoring}/skills/${id}`)).json();
    expect(row.document.reference_example.id).toBe("P13_bridge_damage");
    expect(row.document.generation.model).toBe("deepseek-flash");
    expect(row.document.generation.original_instruction).toBe(
      "识别桥梁病害露筋、裂纹、锈蚀、渗水、混凝土剥落。",
    );
    await page.reload();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    expect(
      (await (await request.get(`${qaAuthoring}/skills/${id}`)).json())
        .document,
    ).toEqual(row.document);
    expect(calls).toBe(1);
    await info.attach("real-p13-generated-draft-not-accuracy-proof", {
      body: JSON.stringify(row, null, 2),
      contentType: "application/json",
    });
  });
  for (const width of [1366, 760])
    test(`normal creation and cases remain operable at ${width}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 900 });
      const ui = new UnifiedPage(page);
      await ui.library();
      await ui.cases();
      await expect(
        ui
          .case("P01_fire_smoke")
          .getByRole("button", { name: /^(加载技能|继续编辑)$/ }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page
            .getByRole("main")
            .evaluate((el) => el.scrollWidth - el.clientWidth),
        )
        .toBeLessThanOrEqual(1);
      await page.getByRole("button", { name: "新建技能", exact: true }).click();
      await expect(
        page.getByLabel("一句话任务描述", { exact: true }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page
            .getByRole("main")
            .evaluate((el) => el.scrollWidth - el.clientWidth),
        )
        .toBeLessThanOrEqual(1);
      await page.screenshot({
        path: info.outputPath(`normal-create-${width}.png`),
        fullPage: true,
      });
    });
});
