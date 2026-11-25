import { expect, test } from "@playwright/test";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

test("settings save pending edits before copying; cancel keeps settings and saved copy preserves source", async ({
  page,
  context,
  request,
}, info) => {
  test.skip(
    process.env.VSF_WORKSPACE_COPY_E2E !== "1",
    "Isolated QA only; no models",
  );
  await isolateAuthoring(context);
  const forbidden: string[] = [];
  for (const endpoint of ["generate", "image-runs", "video-runs"])
    await context.route(`**/api/authoring/${endpoint}`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      forbidden.push(endpoint);
      return route.abort();
    });
  const response = await request.post(`${qaAuthoring}/skills/from-draft`, {
    data: {
      creation_id: crypto.randomUUID().replaceAll("-", ""),
      document: {
        display_name: "设置副本回归",
        source_type: "manual",
        media_requirement: "image",
        branches: [
          {
            key: "targets",
            name: "物品检测",
            media_type: "image",
            conditions: [
              {
                key: "detect",
                name: "检测目标",
                capability_id: "target.detect",
                parameters: { targets: ["person"] },
              },
            ],
          },
        ],
        results: [
          {
            key: "objects",
            name: "检测目标结果",
            source_ref: "condition:detect",
            result_kind: "entities",
          },
        ],
      },
    },
  });
  expect(response.status()).toBe(201);
  const initial = await response.json();
  await page.goto(`/skills/${initial.skill_id}/editor`);
  await page.getByRole("button", { name: "技能设置", exact: true }).click();
  let settings = page.getByRole("dialog", { name: "技能设置", exact: true });
  await settings
    .getByLabel("技能名称", { exact: true })
    .fill("已修改待保存技能");
  await expect(
    settings.getByRole("button", { name: "另存副本", exact: true }),
  ).toBeDisabled();
  await expect(settings).toContainText("先保存当前修改，再另存副本。");
  const saving = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname === `/api/authoring/skills/${initial.skill_id}`,
  );
  await settings.getByRole("button", { name: "保存修改", exact: true }).click();
  expect((await saving).status()).toBe(200);
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "技能设置", exact: true }).click();
  settings = page.getByRole("dialog", { name: "技能设置", exact: true });
  await settings.getByRole("button", { name: "另存副本", exact: true }).click();
  let copy = page.getByRole("dialog", { name: "另存技能副本", exact: true });
  await copy.getByRole("button", { name: "取消", exact: true }).click();
  await expect(copy).toBeHidden();
  await expect(settings).toBeVisible();
  const source = await (
    await request.get(`${qaAuthoring}/skills/${initial.skill_id}`)
  ).json();
  await settings.getByRole("button", { name: "另存副本", exact: true }).click();
  copy = page.getByRole("dialog", { name: "另存技能副本", exact: true });
  await copy.getByLabel("副本名称", { exact: true }).fill("可独立复用的技能");
  const copied = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname ===
        `/api/authoring/skills/${initial.skill_id}/copy`,
  );
  await copy.getByRole("button", { name: "保存副本", exact: true }).click();
  const savedResponse = await copied;
  expect(savedResponse.status()).toBe(201);
  const saved = await savedResponse.json();
  await expect(page).toHaveURL(new RegExp(`/skills/${saved.skill_id}/editor$`));
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "可独立复用的技能",
      exact: true,
    }),
  ).toBeVisible();
  expect(saved.skill_id).not.toBe(source.skill_id);
  const { display_name: _, reuse_origin: __, ...newContents } = saved.document;
  const {
    display_name: ___,
    reuse_origin: ____,
    ...sourceContents
  } = source.document;
  expect(newContents).toEqual(sourceContents);
  expect(
    await (
      await request.get(`${qaAuthoring}/skills/${initial.skill_id}`)
    ).json(),
  ).toEqual(source);
  await page.reload();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "可独立复用的技能",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "判定与输出", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "结果保存方式", exact: true }),
  ).toHaveCount(0);
  await page.getByText("验证结果保存设置", { exact: true }).click();
  const policy = page.getByRole("combobox", {
    name: "结果保存方式",
    exact: true,
  });
  await expect(policy).toHaveValue("always");
  await expect(policy.locator('option[value="on_match"]')).toHaveJSProperty(
    "disabled",
    true,
  );
  await page.getByText("验证结果保存设置", { exact: true }).click();
  await page.screenshot({
    path: info.outputPath("workspace-copy-reloaded.png"),
    fullPage: true,
  });
  expect(forbidden).toEqual([]);
});
test.afterEach(async ({ context }) => context.unrouteAll({ behavior: "wait" }));
