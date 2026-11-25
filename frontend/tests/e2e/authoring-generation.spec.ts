import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { AuthoringPage } from "./AuthoringPage";
import { UnifiedPage } from "./UnifiedPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

async function openGeneration(page: Page) {
  await new UnifiedPage(page).library();
  await expect(
    page.getByRole("status").filter({ hasText: "正在读取已保存技能…" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "新建技能", exact: true }).click();
  await expect(page).toHaveURL(/\/skills\/new$/);
  await expect(
    page.getByRole("heading", { name: "新建视觉技能", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "一句话创建", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
}

async function controlledPreview(request: APIRequestContext, name: string) {
  const previewResponse = await request.post(`${qaAuthoring}/preview`, {
    data: {
      display_name: name,
      source_type: "natural_language",
      description: "识别人。",
      generation: {
        generation_id: "generation_" + "a".repeat(32),
        original_instruction: "识别人。",
        model: "controlled-protocol-test",
        prompt_version: "test.1",
        registry_hash: "f".repeat(64),
        response_hash: "e".repeat(64),
        generated_document_hash: "d".repeat(64),
        generated_at: "2026-10-21T08:00:00Z",
      },
      branches: [
        {
          key: "person_branch",
          name: "人员检测",
          media_type: "image",
          conditions: [
            {
              key: "person_detect",
              name: "检测人员",
              capability_id: "target.detect",
              parameters: { targets: ["person"], business_label: "人" },
            },
          ],
        },
      ],
      results: [
        {
          key: "people",
          name: "人员列表",
          source_ref: "condition:person_detect",
          result_kind: "entities",
        },
      ],
    },
  });
  expect(previewResponse.ok()).toBe(true);
  const canonical = await previewResponse.json();
  const compileResponse = await request.post(`${qaAuthoring}/compile`, {
    data: canonical.document,
  });
  expect(compileResponse.ok()).toBe(true);
  const compiled = await compileResponse.json();
  expect(compiled.status).toBe("compiled");
  return {
    ...canonical,
    compilation: compiled,
    model_calls: 1,
    elapsed_ms: 1,
    boundary: "受控响应，不代表真实LLM",
  };
}

async function fillGeneration(
  page: Page,
  name: string,
  instruction = "识别人。",
) {
  await page.getByLabel("生成技能名称", { exact: true }).fill(name);
  await page.getByLabel("一句话任务描述", { exact: true }).fill(instruction);
  await page
    .getByRole("combobox", { name: "生成媒体类型", exact: true })
    .selectOption("image");
  await expect(
    page.getByRole("button", { name: "生成待审核草稿", exact: true }),
  ).toBeDisabled();
  await page.getByRole("checkbox", { name: /同意将任务描述发送/ }).check();
  await expect(
    page.getByRole("button", { name: "生成待审核草稿", exact: true }),
  ).toBeEnabled();
}

test.describe("generation UI protocol with controlled LLM response and real isolated storage", () => {
  test.skip(
    process.env.VSF_AUTHORING_E2E !== "1",
    "Requires isolated6177 API; never normal data",
  );
  test.beforeEach(async ({ context, page }) => {
    await isolateAuthoring(context);
    await page.route("**/api/authoring/generation-model", (route) =>
      route.fulfill({
        json: {
          configured: true,
          model: "controlled-protocol-test",
          connection_checked: false,
          message: "受控测试响应，不是真实LLM",
        },
      }),
    );
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
  });
  test("preview → explicit independent adoption → edit → save → reload same full AST", async ({
    page,
    request,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const name = `QA生成交互-${crypto.randomUUID()}`;
    const canonical = await controlledPreview(request, name);
    const existingResponse = await request.post(
      `${qaAuthoring}/skills/from-draft`,
      {
        data: {
          document: { display_name: `QA独立采用保护-${crypto.randomUUID()}` },
          creation_id: crypto.randomUUID().replaceAll("-", ""),
        },
      },
    );
    expect(existingResponse.ok()).toBe(true);
    const existing = await existingResponse.json();
    let calls = 0;
    let adoptions = 0;
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/authoring/skills/from-draft"
      )
        adoptions++;
    });
    await page.route("**/api/authoring/generate", async (route) => {
      calls++;
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({
        display_name: name,
        instruction: "识别人。",
        media_requirement: "image",
        consent: true,
      });
      await route.fulfill({ json: canonical });
    });
    const ui = new AuthoringPage(page);
    await openGeneration(page);
    await fillGeneration(page, name);
    expect(calls).toBe(0);
    await page
      .getByRole("button", { name: "生成待审核草稿", exact: true })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "生成完成 · 请审核业务含义",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByLabel("生成草稿预览", { exact: true }),
    ).toContainText("人员检测");
    await expect(
      page.getByLabel("生成草稿预览", { exact: true }),
    ).toContainText("人员列表");
    expect(adoptions).toBe(0);
    expect(
      (await (await request.get(`${qaAuthoring}/skills`)).json()).some(
        (r: any) => r.document.display_name === name,
      ),
    ).toBe(false);
    await page
      .getByRole("button", { name: "用此草稿新建技能并编辑", exact: true })
      .click();
    await expect(page).toHaveURL(/\/skills\/skill_[a-f0-9]{32}\/editor$/);
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    await ui.closeSettings();
    await page
      .getByRole("button", { name: "编辑条件：检测人员", exact: true })
      .click();
    await page
      .getByLabel("条件名称", { exact: true })
      .fill("人工确认后的人员检测");
    await ui.save();
    const row = (
      await (await request.get(`${qaAuthoring}/skills`)).json()
    ).find((r: any) => r.document.display_name === name);
    expect(row.revision).toBe(2);
    expect(row.document.generation.original_instruction).toBe("识别人。");
    expect(row.document.branches[0].conditions[0].name).toBe(
      "人工确认后的人员检测",
    );
    const expectedDocument = structuredClone(canonical.document);
    expectedDocument.branches[0].conditions[0].name = "人工确认后的人员检测";
    expect(row.document).toEqual(expectedDocument);
    expect(row.skill_id).not.toBe(existing.skill_id);
    expect(
      await (
        await request.get(`${qaAuthoring}/skills/${existing.skill_id}`)
      ).json(),
    ).toEqual(existing);
    expect(adoptions).toBe(1);
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/skills/${row.skill_id}/editor$`));
    await ui.openSettings();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    await ui.closeSettings();
    await expect(
      page.getByRole("region", { name: "服务端技能画布", exact: true }),
    ).toContainText("人工确认后的人员检测");
    expect(
      await (await request.get(`${qaAuthoring}/skills/${row.skill_id}`)).json(),
    ).toEqual(row);
    expect(calls).toBe(1);
    await page.screenshot({
      path: testInfo.outputPath("generated-editor.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 760, height: 1040 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("generated-editor-narrow.png"),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
  test("changing name, instruction or media invalidates the old preview without saving or invoking a model implicitly", async ({
    page,
    request,
  }) => {
    const name = `QA预览失效-${crypto.randomUUID()}`;
    const canonical = await controlledPreview(request, name);
    let calls = 0;
    let adoptions = 0;
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/authoring/skills/from-draft"
      )
        adoptions++;
    });
    await page.route("**/api/authoring/generate", async (route) => {
      calls++;
      expect(route.request().postDataJSON()).toEqual({
        display_name: name,
        instruction: "识别人。",
        media_requirement: "image",
        consent: true,
      });
      await route.fulfill({ json: canonical });
    });
    await openGeneration(page);
    await fillGeneration(page, name);
    const inputs = [
      {
        field: page.getByLabel("生成技能名称", { exact: true }),
        changed: `${name}（已修改）`,
        original: name,
      },
      {
        field: page.getByLabel("一句话任务描述", { exact: true }),
        changed: "识别车辆。",
        original: "识别人。",
      },
      {
        field: page.getByRole("combobox", {
          name: "生成媒体类型",
          exact: true,
        }),
        changed: "video",
        original: "image",
      },
    ];
    for (const [index, input] of inputs.entries()) {
      await page
        .getByRole("button", { name: "生成待审核草稿", exact: true })
        .click();
      await expect(
        page.getByLabel("生成草稿预览", { exact: true }),
      ).toBeVisible();
      expect(calls).toBe(index + 1);
      if (index === 2) await input.field.selectOption(input.changed);
      else await input.field.fill(input.changed);
      await expect(
        page.getByLabel("生成草稿预览", { exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", {
          name: "用此草稿新建技能并编辑",
          exact: true,
        }),
      ).toHaveCount(0);
      expect(calls).toBe(index + 1);
      if (index === 2) await input.field.selectOption(input.original);
      else await input.field.fill(input.original);
    }
    await page
      .getByRole("button", { name: "清空生成输入", exact: true })
      .click();
    await expect(page.getByLabel("生成技能名称", { exact: true })).toHaveValue(
      "",
    );
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue("");
    await expect(
      page.getByRole("checkbox", { name: /同意将任务描述发送/ }),
    ).not.toBeChecked();
    expect(calls).toBe(3);
    expect(adoptions).toBe(0);
    expect(
      (await (await request.get(`${qaAuthoring}/skills`)).json()).some(
        (row: any) => row.document.display_name === name,
      ),
    ).toBe(false);
  });
  test("an adoption connection failure retains the reviewed preview and retries the same creation request exactly once", async ({
    page,
    request,
  }) => {
    const name = `QA采用重试-${crypto.randomUUID()}`;
    const canonical = await controlledPreview(request, name);
    let modelCalls = 0;
    const adoptionRequests: any[] = [];
    await page.route("**/api/authoring/generate", async (route) => {
      modelCalls++;
      await route.fulfill({ json: canonical });
    });
    await page.route("**/api/authoring/skills/from-draft", async (route) => {
      adoptionRequests.push(route.request().postDataJSON());
      if (adoptionRequests.length === 1) {
        await route.fulfill({
          status: 503,
          json: { detail: "受控测试：暂时无法保存，未创建技能。" },
        });
      } else {
        await route.fulfill({
          response: await route.fetch({
            url: `${qaAuthoring}/skills/from-draft`,
          }),
        });
      }
    });
    await openGeneration(page);
    await fillGeneration(page, name);
    await page
      .getByRole("button", { name: "生成待审核草稿", exact: true })
      .click();
    const adopt = page.getByRole("button", {
      name: "用此草稿新建技能并编辑",
      exact: true,
    });
    await adopt.click();
    await expect(page.getByRole("alert")).toContainText(
      "受控测试：暂时无法保存",
    );
    await expect(page).toHaveURL(/\/skills\/new$/);
    await expect(
      page.getByLabel("生成草稿预览", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue("识别人。");
    expect(adoptionRequests).toHaveLength(1);
    expect(modelCalls).toBe(1);
    expect(
      (await (await request.get(`${qaAuthoring}/skills`)).json()).some(
        (row: any) => row.document.display_name === name,
      ),
    ).toBe(false);
    await adopt.click();
    await expect(page).toHaveURL(/\/skills\/skill_[a-f0-9]{32}\/editor$/);
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
    expect(adoptionRequests).toHaveLength(2);
    expect(adoptionRequests[1]).toEqual(adoptionRequests[0]);
    expect(adoptionRequests[0].document).toEqual(canonical.document);
    const rows = (
      await (await request.get(`${qaAuthoring}/skills`)).json()
    ).filter((row: any) => row.document.display_name === name);
    expect(rows).toHaveLength(1);
    const repeated = await request.post(`${qaAuthoring}/skills/from-draft`, {
      data: adoptionRequests[0],
    });
    expect(repeated.ok()).toBe(true);
    expect(await repeated.json()).toEqual(rows[0]);
    expect(modelCalls).toBe(1);
  });
  test("HTTP402 keeps description; no adoption, no implicit retry, navigation guarded", async ({
    page,
  }) => {
    let calls = 0;
    await page.route("**/api/authoring/generate", async (route) => {
      calls++;
      await route.fulfill({
        status: 502,
        json: {
          detail: "模型服务返回 HTTP 402，请检查账户额度或该模型的使用权限。",
        },
      });
    });
    await openGeneration(page);
    await fillGeneration(page, "未保存任务", "识别未带安全帽的人。");
    await page
      .getByRole("button", { name: "生成待审核草稿", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText("402");
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue("识别未带安全帽的人。");
    await expect(
      page.getByRole("button", { name: "用此草稿新建技能并编辑", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "返回技能库", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("有未保存的创建输入");
    await page.getByRole("button", { name: "继续填写", exact: true }).click();
    await expect(page).toHaveURL(/\/skills\/new$/);
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue("识别未带安全帽的人。");
    expect(calls).toBe(1);
    await page.getByRole("button", { name: "返回技能库", exact: true }).click();
    await page
      .getByRole("button", { name: "放弃输入并继续", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "我的视觉技能", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "正在读取已保存技能…" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("article", { name: "技能：未保存任务", exact: true }),
    ).toHaveCount(0);
    expect(calls).toBe(1);
  });
});

test("real official LLM → editable saved draft → real Rex image → immutable reload", async ({
  page,
  context,
  request,
}, testInfo) => {
  test.skip(
    process.env.VSF_REAL_GENERATION_E2E !== "1" ||
      !process.env.VSF_REAL_IMAGE_PATH,
    "Explicit opt-in; one real LLM and one real Rex request required",
  );
  test.setTimeout(180000);
  await isolateAuthoring(context);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const name = `QA官方闭环-${crypto.randomUUID()}`;
  await openGeneration(page);
  await expect(page.getByText(/deepseek-flash · 已配置/)).toBeVisible();
  await page.getByLabel("生成技能名称", { exact: true }).fill(name);
  await page.getByLabel("一句话任务描述", { exact: true }).fill("识别人。");
  await page.getByRole("checkbox", { name: /同意将任务描述发送/ }).check();
  await page
    .getByRole("button", { name: "生成待审核草稿", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "生成完成 · 请审核业务含义",
      exact: true,
    }),
  ).toBeVisible({ timeout: 130000 });
  await expect(
    page.getByRole("heading", {
      name: "原子计划编译通过 · 尚未运行",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("live-generation-preview.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "用此草稿新建技能并编辑", exact: true })
    .click();
  await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(name);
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
  await expect
    .poll(() =>
      photo.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      ),
    )
    .toBe(true);
  const row = (await (await request.get(`${qaAuthoring}/skills`)).json()).find(
    (r: any) => r.document.display_name === name,
  );
  const history = await (
    await request.get(`${qaAuthoring}/image-runs?skill_id=${row.skill_id}`)
  ).json();
  const record = await (
    await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
  ).json();
  expect(row.document.source_type).toBe("natural_language");
  expect(row.document.generation.model).toBe("deepseek-flash");
  expect(row.document.generation.original_instruction).toBe("识别人。");
  expect(record.model_calls).toBe(1);
  expect(record.results[0].items.length).toBeGreaterThan(0);
  await testInfo.attach("live-saved-document", {
    body: JSON.stringify(row, null, 2),
    contentType: "application/json",
  });
  await testInfo.attach("live-run-record", {
    body: JSON.stringify(record, null, 2),
    contentType: "application/json",
  });
  await page.screenshot({
    path: testInfo.outputPath("live-generation-image-result.png"),
    fullPage: true,
  });
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/skills/${row.skill_id}/editor$`));
  await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(name);
  await page
    .getByRole("button", { name: "图片验证（真实）", exact: true })
    .click();
  await page.getByRole("button", { name: /修订1 · 执行完成/ }).click();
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
