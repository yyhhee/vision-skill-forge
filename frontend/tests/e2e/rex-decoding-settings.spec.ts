import { expect, test, type Page } from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

class DecodingSettingsPage {
  constructor(
    readonly page: Page,
    readonly skillId: string,
  ) {}

  async open() {
    await this.page.goto(`/skills/${this.skillId}/editor`);
    await this.page
      .getByRole("button", { name: "检测设置", exact: true })
      .click();
    const settings = this.page.getByRole("region", {
      name: "检测设置",
      exact: true,
    });
    await expect(
      settings.getByRole("heading", { name: "检测设置", exact: true }),
    ).toBeVisible();
    return settings;
  }

  async edit(value: number) {
    const settings = await this.open();
    await settings.getByText("高级设置", { exact: true }).click();
    await settings.getByText("防止重复输出", { exact: true }).click();
    await settings
      .getByLabel("防重复强度（1–2）", { exact: true })
      .fill(String(value));
    return settings;
  }

  async saveAndCheck(value: number) {
    const saveResponse = this.page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname ===
          `/api/authoring/skills/${this.skillId}`,
    );
    await this.page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    const savedResponse = await saveResponse;
    expect(savedResponse.status()).toBe(200);
    const saved = await savedResponse.json();
    expect(saved.document.execution_settings.repetition_penalty).toBe(value);
    const compileResponse = this.page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/authoring/compile",
    );
    await this.page
      .getByRole("button", { name: "编译检查（不运行）", exact: true })
      .click();
    const checkedResponse = await compileResponse;
    expect(checkedResponse.status()).toBe(200);
    const checked = await checkedResponse.json();
    expect(checked.status).toBe("compiled");
    const groundNodes = checked.artifact.spec.nodes.filter(
      (node: { op: string }) => node.op.startsWith("rex.ground@"),
    );
    expect(groundNodes.length).toBeGreaterThan(0);
    for (const node of groundNodes)
      expect(node.params.repetition_penalty).toBe(value);
    return saved;
  }
}

test("explicit Rex repetition setting survives GUI save, compile and reload without inference", async ({
  page,
  context,
  request,
}, info) => {
  const skillId = process.env.VSF_REX_SETTINGS_SKILL_ID;
  test.skip(
    !skillId,
    "Opt-in existing isolated QA skill only; never uses normal user storage",
  );
  expect(skillId).toMatch(/^skill_[a-f0-9]+$/);
  await isolateAuthoring(context);
  const blocked: string[] = [];
  for (const endpoint of ["generate", "image-runs", "video-runs"])
    await context.route(`**/api/authoring/${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      blocked.push(endpoint);
      return route.abort();
    });
  const readSkill = async () => {
    const response = await request.get(`${qaAuthoring}/skills/${skillId}`);
    expect(response.status()).toBe(200);
    return response.json();
  };
  const readRuns = async () => {
    const response = await request.get(
      `${qaAuthoring}/video-runs?skill_id=${skillId}`,
    );
    expect(response.status()).toBe(200);
    return response.json();
  };
  const before = await readSkill();
  const runsBefore = await readRuns();
  const originalValue = before.document.execution_settings.repetition_penalty;
  expect(originalValue).toBe(1.15);
  const editor = new DecodingSettingsPage(page, skillId!);
  let changed = false;
  let modifiedRevision: number | undefined;
  try {
    const settings = await editor.edit(1.2);
    changed = true;
    await expect(settings.getByLabel("当前检测设置")).toContainText(
      "防重复强度 1.2",
    );
    const saved = await editor.saveAndCheck(1.2);
    modifiedRevision = saved.revision;
    expect(saved.document).toEqual({
      ...before.document,
      execution_settings: {
        ...before.document.execution_settings,
        repetition_penalty: 1.2,
      },
    });
    await page.reload();
    await page.getByRole("button", { name: "检测设置", exact: true }).click();
    await expect(settings.getByLabel("当前检测设置")).toContainText(
      "防重复强度 1.2",
    );
    await settings.getByText("高级设置", { exact: true }).click();
    await settings.getByText("防止重复输出", { exact: true }).click();
    await expect(
      settings.getByLabel("防重复强度（1–2）", { exact: true }),
    ).toHaveValue("1.2");
    expect((await readSkill()).document).toEqual(saved.document);
    await settings.screenshot({
      path: info.outputPath("repetition-settings-saved-reloaded.png"),
    });
  } finally {
    if (changed) {
      await editor.edit(originalValue);
      const restored = await editor.saveAndCheck(originalValue);
      expect(restored.document).toEqual(before.document);
      await page.reload();
      await page.getByRole("button", { name: "检测设置", exact: true }).click();
      const settings = page.getByRole("region", {
        name: "检测设置",
        exact: true,
      });
      await expect(settings.getByLabel("当前检测设置")).toContainText(
        "防重复强度 1.15",
      );
      await settings.getByText("高级设置", { exact: true }).click();
      await settings.getByText("防止重复输出", { exact: true }).click();
      await settings.screenshot({
        path: info.outputPath("repetition-settings-restored-115.png"),
      });
    }
  }
  expect((await readSkill()).document).toEqual(before.document);
  expect(await readRuns()).toEqual(runsBefore);
  expect(blocked).toEqual([]);
  await info.attach("settings-save-check-reload-no-inference", {
    body: JSON.stringify({
      skillId,
      originalValue,
      modifiedValue: 1.2,
      modifiedRevision,
      restoredValue: originalValue,
      runJournalsUnchanged: true,
      blocked,
    }),
    contentType: "application/json",
  });
});

test.afterEach(async ({ context }) => context.unrouteAll({ behavior: "wait" }));
