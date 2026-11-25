import {
  expect,
  test,
  type BrowserContext,
  type Locator,
} from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import {
  allAuthoringConditions,
  type AuthoringCapability,
  type AuthoringDraft,
  type AuthoringCondition,
  type SavedAuthoring,
} from "../../src/data/authoringApi";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

type Workflow = {
  id: string;
  media_kind: "image" | "video";
  media_source_case: string;
  document: AuthoringDraft;
};
const forbidden = new WeakMap<BrowserContext, string[]>();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const prefix = (label: string) => new RegExp(`^${escape(label)}(?:（必填）)?`);

async function useParameter(
  inspector: Locator,
  capability: AuthoringCapability,
  condition: AuthoringCondition,
) {
  // A person must see controlled source names, never be asked to type condition IDs.
  for (const parameter of capability.parameters.filter(
    (item) => item.editor === "source_select",
  )) {
    const value =
      condition.parameters[parameter.parameter_id] ?? parameter.default;
    if (Array.isArray(value)) {
      const group = inspector.getByRole("group", {
        name: prefix(parameter.label),
      });
      if (!(await group.isVisible())) continue;
      await expect(group).toBeVisible();
      expect(await group.getByRole("checkbox").count()).toBeGreaterThan(0);
      await expect(group).not.toContainText(/condition:|branch:|pattern:/);
      const selected = group.getByRole("checkbox", { checked: true });
      if (await selected.count()) {
        // First checked item is meaningful: remove and restore one user-visible source.
        const choice = selected.first();
        const name = await choice.evaluate(
          (element) => element.closest("label")?.textContent?.trim() ?? "",
        );
        expect(name).not.toBe("");
        await group.getByRole("checkbox", { name, exact: true }).uncheck();
        await group.getByRole("checkbox", { name, exact: true }).check();
      }
    } else if (typeof value === "string" && value) {
      const select = inspector.getByRole("combobox", {
        name: prefix(parameter.label),
      });
      if (!(await select.isVisible())) continue;
      await expect(select).toHaveValue(value);
      const selectedName = await select.locator("option:checked").innerText();
      expect(selectedName).not.toMatch(/^(?:condition|branch|pattern):/);
      expect(selectedName).not.toMatch(/原来源不兼容|原来源不可用/);
      await select.selectOption({ label: selectedName });
    }
  }
  let chosen: AuthoringCapability["parameters"][number] | undefined;
  for (const item of capability.parameters) {
    if (
      ["number", "percentage", "angle_degrees", "frames", "duration"].includes(
        item.editor,
      ) &&
      typeof (condition.parameters[item.parameter_id] ?? item.default) ===
        "number" &&
      (await inspector
        .getByRole("spinbutton", { name: prefix(item.label) })
        .isVisible())
    ) {
      chosen = item;
      break;
    }
  }
  if (chosen) {
    const original = Number(
      condition.parameters[chosen.parameter_id] ?? chosen.default,
    );
    const value =
      original +
      (chosen.parameter_id === "threshold" &&
      condition.capability_id === "attribute.geometry"
        ? 0.1
        : 1);
    const safeValue =
      chosen.maximum === null ? value : Math.min(value, chosen.maximum);
    const input = inspector.getByRole("spinbutton", {
      name: prefix(chosen.label),
    });
    await input.fill(String(safeValue));
    return { parameter: chosen.parameter_id, value: safeValue };
  }
  const categorical = capability.parameters.find(
    (item) => item.choices.length && item.editor === "select",
  );
  if (categorical) {
    const value =
      condition.parameters[categorical.parameter_id] ?? categorical.default;
    await inspector
      .getByRole("combobox", { name: prefix(categorical.label) })
      .selectOption(String(value));
    return { parameter: categorical.parameter_id, value };
  }
  const targets = capability.parameters.find(
    (item) => item.editor === "multi_select",
  );
  if (targets) {
    const value = condition.parameters[targets.parameter_id];
    expect(Array.isArray(value)).toBe(true);
    await inspector
      .getByRole("textbox", { name: prefix(targets.label) })
      .fill((value as string[]).join("，"));
    await inspector.getByLabel("条件名称", { exact: true }).click();
    return { parameter: targets.parameter_id, value };
  }
  return {
    parameter: "controlled_sources",
    value: "selected by visible names",
  };
}

test.describe("generic image/video capability workflows are editable through human controls", () => {
  test.skip(
    !process.env.VSF_CAPABILITY_WORKFLOW_MATRIX,
    "Explicit isolated QA workflow matrix required",
  );
  test.beforeEach(async ({ context }) => {
    await isolateAuthoring(context);
    const attempts: string[] = [];
    forbidden.set(context, attempts);
    for (const endpoint of ["generate", "image-runs", "video-runs"])
      await context.route(`**/api/authoring/${endpoint}`, (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        attempts.push(endpoint);
        return route.abort("blockedbyclient");
      });
  });
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
    expect(forbidden.get(context)).toEqual([]);
  });

  for (const media of ["image", "video"] as const)
    test(`${media}: inspect and edit every supported condition and time mode, compile, save and reload without a model`, async ({
      page,
      request,
    }, info) => {
      test.setTimeout(180000);
      const workflows = JSON.parse(
        await readFile(process.env.VSF_CAPABILITY_WORKFLOW_MATRIX!, "utf8"),
      ) as Workflow[];
      const entry = workflows.find((item) => item.media_kind === media)!;
      const created = await request.post(`${qaAuthoring}/skills/from-draft`, {
        data: {
          creation_id: crypto.randomUUID().replaceAll("-", ""),
          document: {
            ...entry.document,
            display_name: `${entry.document.display_name} · UI${crypto.randomUUID().slice(0, 6)}`,
          },
        },
      });
      expect(created.status()).toBe(201);
      const initial: SavedAuthoring = await created.json();
      const catalogResponse = await request.get(`${qaAuthoring}/capabilities`);
      const catalog: AuthoringCapability[] = (await catalogResponse.json())
        .items;
      await page.goto(`/skills/${initial.skill_id}/editor`);
      await expect(
        page.getByRole("button", { name: "编译检查（不运行）", exact: true }),
      ).toBeVisible();
      const checked = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/authoring/compile",
      );
      await page
        .getByRole("button", { name: "编译检查（不运行）", exact: true })
        .click();
      const report = await (await checked).json();
      expect(report.status, JSON.stringify(report.issues)).toBe("compiled");
      const inspector = page.getByRole("complementary", {
        name: "编辑配置与待办",
        exact: true,
      });
      await expect(inspector).toBeVisible();
      const unique = new Map<string, AuthoringCondition>();
      for (const condition of allAuthoringConditions(initial.document.branches))
        if (condition.capability_id && !unique.has(condition.capability_id))
          unique.set(condition.capability_id, condition);
      const operations = [];
      for (const [id, condition] of unique) {
        const capability = catalog.find((item) => item.capability_id === id);
        expect(
          capability,
          `${id} must have a real condition editor`,
        ).toBeDefined();
        await inspector
          .getByRole("combobox", { name: "当前编辑对象", exact: true })
          .selectOption({ label: `条件 / ${condition.name}` });
        await expect(
          inspector.getByRole("combobox", { name: "业务能力", exact: true }),
        ).toHaveValue(id);
        const edit = await useParameter(inspector, capability!, condition);
        await inspector
          .getByLabel("条件名称", { exact: true })
          .fill(`${condition.name} · 人工复核`);
        operations.push({
          capability: id,
          condition_key: condition.key,
          control_edit: edit,
          visible_source_choices: true,
        });
        if (
          [
            "subject.same_attributes",
            "spatial.association",
            "state.transition",
          ].includes(id)
        )
          await inspector.screenshot({
            path: info.outputPath(
              `${media}-${id.replaceAll(".", "-")}-human-controls.png`,
            ),
          });
      }
      if (media === "image") {
        for (const [name, operator] of [
          ["两种证据任选其一", "OR"],
          ["未发现散落物", "NOT"],
        ]) {
          await inspector
            .getByRole("combobox", { name: "当前编辑对象", exact: true })
            .selectOption({ label: `条件 / ${name}` });
          await expect(
            inspector.getByRole("combobox", {
              name: "括号内如何组合",
              exact: true,
            }),
          ).toHaveValue(operator);
          await inspector
            .getByRole("combobox", { name: "括号内如何组合", exact: true })
            .selectOption(operator);
        }
      } else {
        for (const key of ["continuous", "cumulative", "ratio"]) {
          const condition = allAuthoringConditions(
            initial.document.branches,
          ).find((item) => item.key === key)!;
          await inspector
            .getByRole("combobox", { name: "当前编辑对象", exact: true })
            .selectOption({ label: `条件 / ${condition.name}` });
          const timing = inspector.getByText(
            `时间与有效期 · ${condition.name}`,
            { exact: true },
          );
          if ((await timing.locator("..").getAttribute("open")) === null)
            await timing.click();
          await expect(
            inspector.getByRole("combobox", {
              name: "满足多久才成立",
              exact: true,
            }),
          ).toHaveValue(key);
          await expect(
            inspector.getByRole("combobox", {
              name: "计时对象或区域",
              exact: true,
            }),
          ).toHaveValue("condition:tracks");
          if (key === "ratio") {
            await expect(
              inspector.getByRole("spinbutton", {
                name: "持续或累计时长（秒）",
                exact: true,
              }),
            ).toHaveCount(0);
            await inspector
              .getByRole("spinbutton", {
                name: "窗口满足比例（%）",
                exact: true,
              })
              .fill("60");
          } else
            await inspector
              .getByRole("spinbutton", {
                name: "持续或累计时长（秒）",
                exact: true,
              })
              .fill("1.5");
          if (key !== "continuous")
            await expect(
              inspector.getByRole("spinbutton", {
                name: "允许短暂中断（秒）",
                exact: true,
              }),
            ).toHaveCount(0);
          operations.push({
            capability: "temporal.persist",
            ui_entry: "native_condition_time",
            mode: key,
          });
          await inspector.screenshot({
            path: info.outputPath(`native-time-${key}-human-controls.png`),
          });
        }
      }
      await inspector
        .getByRole("button", { name: "关闭编辑面板", exact: true })
        .click();
      const save = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          new URL(response.url()).pathname ===
            `/api/authoring/skills/${initial.skill_id}`,
      );
      await page
        .getByRole("button", { name: "保存草稿到服务器", exact: true })
        .click();
      expect((await save).status()).toBe(200);
      const read = await request.get(
        `${qaAuthoring}/skills/${initial.skill_id}`,
      );
      const saved: SavedAuthoring = await read.json();
      const finalCheck = await request.post(
        `${qaAuthoring}/compile?media_kind=${media}`,
        { data: saved.document },
      );
      expect(finalCheck.status()).toBe(200);
      const compiled = await finalCheck.json();
      expect(compiled.status, JSON.stringify(compiled.issues)).toBe("compiled");
      expect(compiled.models_called).toBe(false);
      await page.reload();
      await expect(
        page.getByRole("button", { name: "技能设置", exact: true }),
      ).toBeVisible();
      expect(
        await (
          await request.get(`${qaAuthoring}/skills/${initial.skill_id}`)
        ).json(),
      ).toEqual(saved);
      await writeFile(
        info.outputPath(`${media}-edited-saved.json`),
        JSON.stringify(
          {
            saved,
            operations,
            media_source_case: entry.media_source_case,
            models_called: 0,
          },
          null,
          2,
        ),
      );
      await info.attach("capability-ui-operations", {
        body: JSON.stringify(
          { skill_id: saved.skill_id, operations, models_called: 0 },
          null,
          2,
        ),
        contentType: "application/json",
      });
      expect(forbidden.get(page.context())).toEqual([]);
    });
});
