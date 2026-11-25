import { expect, test } from "@playwright/test";
import { UnifiedPage } from "./UnifiedPage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { ImageCasePage } from "./ImageCasePage";
import { RegionAuthoringPage } from "./RegionAuthoringPage";
import type { AuthoringCondition } from "../../src/data/authoringApi";

test.describe("road debris case acceptance", () => {
  test.beforeEach(async ({ context }) => isolateAuthoring(context));
  test.afterEach(async ({ context }) =>
    context.unrouteAll({ behavior: "wait" }),
  );

  test("live original description generates an independently saved image draft", async ({
    page,
    request,
  }, info) => {
    test.skip(
      process.env.VSF_P08_GENERATION_E2E !== "1",
      "Explicit one official planner request in isolated QA data only",
    );
    test.setTimeout(180000);
    let calls = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/authoring/generate") && r.method() === "POST")
        calls++;
    });
    const ui = new UnifiedPage(page);
    await ui.library();
    await ui.cases();
    await ui
      .case("P08_road_debris")
      .getByRole("button", { name: "按此描述新建", exact: true })
      .click();
    await expect(
      page.getByLabel("一句话任务描述", { exact: true }),
    ).toHaveValue("检测 02 标注道路区域内的抛洒物、掉落货物或障碍物。");
    await page
      .getByRole("combobox", { name: "生成媒体类型", exact: true })
      .selectOption("image");
    await page
      .getByLabel("生成技能名称", { exact: true })
      .fill(`QA道路案例-${crypto.randomUUID()}`);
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
      path: info.outputPath("p08-generated-preview.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "用此草稿新建技能并编辑", exact: true })
      .click();
    await expect(page).toHaveURL(/\/skills\/skill_[0-9a-f]{32}\/editor$/);
    const id = new URL(page.url()).pathname.split("/")[2];
    const row = await (await request.get(`${qaAuthoring}/skills/${id}`)).json();
    await info.attach("p08-original-generated-draft", {
      body: JSON.stringify(row, null, 2),
      contentType: "application/json",
    });
    expect(calls).toBe(1);
    expect(row.document.generation.model).toBe("deepseek-flash");
    expect(row.document.reference_example.id).toBe("P08_road_debris");
    expect(row.document.media_requirement).toBe("image");
    expect(
      row.document.resources.some((r: any) => r.resource_type === "region"),
    ).toBe(true);
    expect(row.document.scene_profiles).toEqual([]);
    // Inspect the actual returned AST before inference; do not replace it with a preset graph.
    await page.reload();
    await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
      row.document.display_name,
    );
    expect(
      (await (await request.get(`${qaAuthoring}/skills/${id}`)).json())
        .document,
    ).toEqual(row.document);
  });

  test("review saved positive localization and all three output images without new inference", async ({
    page,
    request,
  }, info) => {
    test.skip(
      process.env.VSF_P08_REVIEW_E2E !== "1",
      "Explicit immutable positive run selected for read-only review",
    );
    const runId = process.env.VSF_P08_REVIEW_RUN_ID;
    expect(runId).toMatch(/^run_[0-9a-f]{32}$/);
    const record = await (
      await request.get(`${qaAuthoring}/image-runs/${runId}`)
    ).json();
    expect(record.status).toBe("succeeded");
    expect(record.model_calls).toBe(1);
    const boxes: number[][] = record.results.flatMap((r: any) =>
      r.items.map((i: any) => i.bbox),
    );
    const iou = (a: number[], b: number[]) => {
      const overlap =
        Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
        Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
      return (
        overlap /
        ((a[2] - a[0]) * (a[3] - a[1]) +
          (b[2] - b[0]) * (b[3] - b[1]) -
          overlap)
      );
    };
    // Hand-reviewed QA anchors on the original 315×363 image, never runtime rules.
    const anchors = [
      [211, 172, 275, 234],
      [82, 154, 102, 167],
      [26, 267, 76, 282],
    ].map(([x0, y0, x1, y1]) => [x0 / 315, y0 / 363, x1 / 315, y1 / 363]);
    const coverage = anchors.map((a) =>
      Math.max(...boxes.map((b) => iou(a, b))),
    );
    for (const match of coverage) expect(match).toBeGreaterThanOrEqual(0.5);
    const car = [129 / 315, 65 / 363, 176 / 315, 100 / 363];
    expect(boxes.every((b) => iou(car, b) < 0.1)).toBe(true);
    await info.attach("three-anchor-localization-not-full-recall", {
      body: JSON.stringify(
        {
          anchors,
          coverage,
          car,
          boundary:
            "Three representative anchors, not complete per-instance precision/recall or cross-category unique counts",
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
    let starts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/image-runs")) starts++;
    });
    await page.goto(`/skills/${record.skill_id}/editor`);
    await new RegionAuthoringPage(page, request).imageTab();
    await page.getByRole("button", { name: /修订2 · 执行完成/ }).click();
    const result = page.getByRole("region", {
      name: "本次真实运行结果",
      exact: true,
    });
    for (const output of record.results) {
      const image = result.getByRole("img", {
        name: `${output.name}的真实业务输出标注`,
        exact: true,
      });
      await expect
        .poll(() =>
          image.evaluate(
            (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
          ),
        )
        .toBe(true);
      await image.scrollIntoViewIfNeeded();
      await image.screenshot({
        path: info.outputPath(`${output.key}-annotation.png`),
      });
    }
    expect(starts).toBe(0);
    expect(
      await (await request.get(`${qaAuthoring}/image-runs/${runId}`)).json(),
    ).toEqual(record);
  });

  const original =
    process.env.VSF_ORIGINAL_MEDIA_ROOT ??
    "C:/yhe_user/detection_project/vision_skill";
  for (const scenario of [
    {
      name: "positive",
      file: `${original}/imgs/P08_road_debris.jpg`,
      points: [
        [0.31, 0.04],
        [0.62, 0.04],
        [0.98, 0.48],
        [0.98, 0.98],
        [0.02, 0.98],
        [0.02, 0.45],
      ],
      minimum: 1,
    },
    {
      name: "normal",
      file: `${original}/data/acceptance_media/generated/shared_normal_highway.png`,
      points: [
        [0.88, 0.02],
        [0.93, 0.02],
        [0.92, 0.98],
        [0.01, 0.98],
        [0.01, 0.74],
      ],
      maximum: 0,
    },
    {
      name: "vehicle-confusion",
      file: `${original}/imgs/P07_illegal_parking.jpg`,
      points: [
        [0.08, 0.02],
        [0.24, 0.02],
        [0.98, 0.95],
        [0.98, 0.99],
        [0.06, 0.99],
        [0.04, 0.6],
      ],
      maximum: 0,
    },
    {
      name: "outside-region",
      file: `${original}/imgs/P08_road_debris.jpg`,
      points: [
        [0.32, 0.03],
        [0.6, 0.03],
        [0.75, 0.22],
        [0.1, 0.22],
      ],
      maximum: 0,
    },
  ])
    test(`real reviewed draft ${scenario.name} → annotation → save → run → reload`, async ({
      page,
      request,
    }, info) => {
      test.skip(
        process.env.VSF_P08_IMAGE_E2E !== "1",
        "Explicit real Rex calls on a previously reviewed LLM draft only",
      );
      test.setTimeout(180000);
      const sourceId = process.env.VSF_REVIEWED_SKILL_ID;
      expect(
        sourceId,
        "Select the exact reviewed QA draft; never auto-pick a latest draft",
      ).toMatch(/^skill_[0-9a-f]{32}$/);
      const source = await (
        await request.get(`${qaAuthoring}/skills/${sourceId}`)
      ).json();
      const doc = structuredClone(source.document);
      expect(doc.generation.prompt_version).toBe("business-authoring.6");
      expect(doc.scene_profiles).toEqual([]);
      const flatten = (ns: AuthoringCondition[]): AuthoringCondition[] =>
        ns.flatMap((n) => [n, ...flatten(n.children)]);
      const atoms = flatten(doc.branches.flatMap((b: any) => b.conditions));
      expect(
        atoms.filter((n) => n.capability_id === "target.detect"),
      ).toHaveLength(3);
      const filters = atoms.filter(
        (n) => n.capability_id === "spatial.membership",
      );
      expect(filters).toHaveLength(3);
      expect(
        doc.results.every((r: any) =>
          filters.some((n) => r.source_ref === `condition:${n.key}`),
        ),
      ).toBe(true);
      for (const b of doc.branches) {
        // Every alternative is a complete constrained chain, not raw detection OR its own filter.
        if (b.logic === "OR")
          expect(
            b.conditions.every((n: AuthoringCondition) => n.operator === "AND"),
          ).toBe(true);
      }
      doc.display_name = `QA-P08-${scenario.name}-${crypto.randomUUID()}`;
      const created = await request.post(`${qaAuthoring}/skills/from-draft`, {
        data: {
          creation_id: crypto.randomUUID().replaceAll("-", ""),
          document: doc,
        },
      });
      expect(created.status()).toBe(201);
      const row = await created.json();
      await page.goto(`/skills/${row.skill_id}/editor`);
      await page
        .getByRole("button", { name: "判定与输出", exact: true })
        .click();
      for (const output of doc.results) {
        const group = page.getByRole("group", {
          name: output.name,
          exact: true,
        });
        await expect(
          group.getByRole("combobox", { name: "结果保存方式", exact: true }),
        ).toHaveValue(output.save_policy);
        await group
          .getByRole("combobox", { name: "结果保存方式", exact: true })
          .selectOption("always");
      }
      const ui = new ImageCasePage(page, request);
      await ui.draw(scenario.file, doc.resources[0].key, scenario.points);
      const saved = await (
        await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
      ).json();
      expect(saved.document.results).toEqual(
        doc.results.map((r: any) => ({ ...r, save_policy: "always" })),
      );
      expect(saved.document.branches).toEqual(doc.branches);
      const report = await (
        await request.post(`${qaAuthoring}/compile`, { data: saved.document })
      ).json();
      expect(report.status).toBe("compiled");
      expect(
        report.artifact.spec.nodes.filter(
          (n: any) => n.op === "rex.ground@1.1",
        ),
      ).toHaveLength(1);
      await info.attach("saved-draft-and-effective-plan", {
        body: JSON.stringify({ saved, report }, null, 2),
        contentType: "application/json",
      });
      const result = await ui.compileAndRun(scenario.file);
      const history = await (
        await request.get(`${qaAuthoring}/image-runs?skill_id=${row.skill_id}`)
      ).json();
      expect(history).toHaveLength(1);
      const record = await (
        await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
      ).json();
      await info.attach("real-model-run", {
        body: JSON.stringify(record, null, 2),
        contentType: "application/json",
      });
      expect(record.model_calls).toBe(1);
      const annotations = result.getByRole("img", { name: /真实业务输出标注/ });
      for (const image of await annotations.all()) {
        await expect
          .poll(() =>
            image.evaluate(
              (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
            ),
          )
          .toBe(true);
      }
      await result.screenshot({
        path: info.outputPath(`${scenario.name}-result.png`),
      });
      await page.reload();
      await expect(page.getByLabel("技能名称", { exact: true })).toHaveValue(
        doc.display_name,
      );
      expect(
        (
          await (
            await request.get(`${qaAuthoring}/skills/${row.skill_id}`)
          ).json()
        ).document,
      ).toEqual(saved.document);
      await new RegionAuthoringPage(page, request).imageTab();
      await page.getByRole("button", { name: /修订2 · 执行完成/ }).click();
      const restored = page.getByRole("region", {
        name: "本次真实运行结果",
        exact: true,
      });
      await expect(restored).toContainText(record.run_id);
      for (const image of await restored
        .getByRole("img", { name: /真实业务输出标注/ })
        .all()) {
        await expect
          .poll(() =>
            image.evaluate(
              (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
            ),
          )
          .toBe(true);
      }
      expect(
        await (
          await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
        ).json(),
      ).toEqual(record);
      const count = record.results
        .filter((r: any) => r.result_kind === "entities")
        .reduce((n: number, r: any) => n + r.items.length, 0);
      if (scenario.minimum !== undefined)
        expect(count).toBeGreaterThanOrEqual(scenario.minimum);
      if (scenario.maximum !== undefined)
        expect(count).toBeLessThanOrEqual(scenario.maximum);
    });
});
