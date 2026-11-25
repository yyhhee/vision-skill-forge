import { expect, test } from "@playwright/test";
import { ImageCasePage } from "./ImageCasePage";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";

const original =
  process.env.VSF_ORIGINAL_MEDIA_ROOT ??
  "C:/yhe_user/detection_project/vision_skill";
const cases = [
  {
    key: "accident-positive",
    source: "VSF_REAL_P02_SKILL_ID",
    file: `${original}/imgs/P02_traffic_accident.jpg`,
    positive: true,
  },
  {
    key: "accident-normal",
    source: "VSF_REAL_P02_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/shared_normal_highway.png`,
    positive: false,
  },
  {
    key: "garbage-positive",
    source: "VSF_REAL_P11_SKILL_ID",
    file: `${original}/imgs/P11.png`,
    positive: true,
  },
  {
    key: "garbage-normal",
    source: "VSF_REAL_P11_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/P11_clean_service_area.png`,
    positive: false,
    absentOutputs: ["垃圾堆标注", "散落垃圾标注", "溢出垃圾标注"],
  },
  {
    key: "garbage-packages-confusion",
    source: "VSF_REAL_P11_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/P11_ordered_packages_confusion.png`,
    positive: false,
    absentOutputs: ["垃圾堆标注", "散落垃圾标注", "溢出垃圾标注"],
  },
  {
    key: "fire-positive",
    source: "VSF_REAL_P01_SKILL_ID",
    file: `${original}/imgs/P01_fire_smoke.jpg`,
    positive: true,
  },
  {
    key: "fire-normal",
    source: "VSF_REAL_P01_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/shared_normal_highway.png`,
    positive: false,
  },
  {
    key: "fire-vapor-confusion",
    source: "VSF_REAL_P01_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/P01_water_vapor_confusion.png`,
    positive: false,
  },
  {
    key: "bridge-positive",
    source: "VSF_REAL_P13_SKILL_ID",
    file: `${original}/imgs/P13.png`,
    positive: true,
  },
  {
    key: "bridge-normal",
    source: "VSF_REAL_P13_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/P13_clean_bridge.png`,
    positive: false,
  },
  {
    key: "bridge-joints-confusion",
    source: "VSF_REAL_P13_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/P13_intact_bridge_with_joints.png`,
    positive: false,
  },
  {
    key: "road-positive",
    source: "VSF_REAL_P08_SKILL_ID",
    file: `${original}/imgs/P08_road_debris.jpg`,
    positive: true,
    points: [
      [0.31, 0.04],
      [0.62, 0.04],
      [0.98, 0.48],
      [0.98, 0.98],
      [0.02, 0.98],
      [0.02, 0.45],
    ],
  },
  {
    key: "road-normal",
    source: "VSF_REAL_P08_SKILL_ID",
    file: `${original}/data/acceptance_media/generated/shared_normal_highway.png`,
    positive: false,
    points: [
      [0.88, 0.02],
      [0.93, 0.02],
      [0.92, 0.98],
      [0.01, 0.98],
      [0.01, 0.74],
    ],
  },
  {
    key: "road-vehicle-confusion",
    source: "VSF_REAL_P08_SKILL_ID",
    file: `${original}/imgs/P07_illegal_parking.jpg`,
    positive: false,
    points: [
      [0.08, 0.02],
      [0.24, 0.02],
      [0.98, 0.95],
      [0.98, 0.99],
      [0.06, 0.99],
      [0.04, 0.6],
    ],
  },
  {
    key: "road-outside",
    source: "VSF_REAL_P08_SKILL_ID",
    file: `${original}/imgs/P08_road_debris.jpg`,
    positive: false,
    points: [
      [0.32, 0.03],
      [0.6, 0.03],
      [0.75, 0.22],
      [0.1, 0.22],
    ],
  },
];

test.describe("new-only real case closure", () => {
  test.skip(
    process.env.VSF_REAL_NEW_CASES_E2E !== "1",
    "Explicit Rex requests on selected reviewed real LLM drafts, isolated QA only",
  );
  test.beforeEach(async ({ context }) => isolateAuthoring(context));
  test.afterEach(async ({ context }) =>
    context.unrouteAll({ behavior: "wait" }),
  );
  for (const scenario of cases)
    test(`${scenario.key}: actual editor → model → history → reload`, async ({
      page,
      request,
    }, info) => {
      test.setTimeout(180000);
      const sourceId = process.env[scenario.source];
      expect(
        sourceId,
        "Select exact reviewed draft, never latest or substituted fixture",
      ).toMatch(/^skill_[0-9a-f]{32}$/);
      const source = await (
        await request.get(`${qaAuthoring}/skills/${sourceId}`)
      ).json();
      const document = structuredClone(source.document);
      expect(document.source_type).toBe("natural_language");
      expect(document.generation.model).toBe("deepseek-flash");
      expect(document.scene_profiles).toEqual([]);
      document.display_name = `QA新界面-${scenario.key}-${crypto.randomUUID()}`;
      const response = await request.post(`${qaAuthoring}/skills/from-draft`, {
        data: {
          document,
          creation_id: crypto.randomUUID().replaceAll("-", ""),
        },
      });
      expect(response.status()).toBe(201);
      let saved = await response.json();
      await page.goto(`/skills/${saved.skill_id}/editor`);
      const ui = new ImageCasePage(page, request);
      if (scenario.points) {
        expect(document.resources).toHaveLength(1);
        await ui.draw(
          scenario.file,
          document.resources[0].key,
          scenario.points,
        );
        saved = await (
          await request.get(`${qaAuthoring}/skills/${saved.skill_id}`)
        ).json();
      }
      const report = await (
        await request.post(`${qaAuthoring}/compile`, { data: saved.document })
      ).json();
      await info.attach("reviewed-saved-draft-and-plan", {
        body: JSON.stringify({ saved, report }, null, 2),
        contentType: "application/json",
      });
      expect(report.status, JSON.stringify(report.issues)).toBe("compiled");
      expect(
        report.artifact.spec.nodes.filter(
          (n: any) => n.op === "rex.ground@1.1",
        ),
      ).toHaveLength(1);
      const result = await ui.compileAndRun(scenario.file);
      const history = await (
        await request.get(
          `${qaAuthoring}/image-runs?skill_id=${saved.skill_id}`,
        )
      ).json();
      expect(history).toHaveLength(1);
      const record = await (
        await request.get(`${qaAuthoring}/image-runs/${history[0].run_id}`)
      ).json();
      await info.attach("real-image-evidence", {
        body: JSON.stringify(record, null, 2),
        contentType: "application/json",
      });
      expect(record.model_calls).toBe(1);
      for (const image of await result
        .getByRole("img", { name: /真实业务输出标注/ })
        .all())
        await expect
          .poll(() =>
            image.evaluate(
              (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
            ),
          )
          .toBe(true);
      await page
        .getByRole("navigation", { name: "主导航", exact: true })
        .getByRole("button", { name: "运行记录", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "运行记录", level: 1, exact: true }),
      ).toBeVisible();
      await page
        .getByLabel("搜索运行", { exact: true })
        .fill(record.display_name);
      const row = page.getByRole("article", {
        name: `运行：${record.run_id}`,
        exact: true,
      });
      await row
        .getByRole("button", { name: "查看结果与证据", exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`/runs/${record.run_id}$`));
      const detail = page.getByRole("region", {
        name: "真实运行详情",
        exact: true,
      });
      await expect(detail).toContainText(record.display_name);
      for (const image of await detail
        .getByRole("img", { name: /真实业务输出标注/ })
        .all())
        await expect
          .poll(() =>
            image.evaluate(
              (el: HTMLImageElement) => el.complete && el.naturalWidth > 0,
            ),
          )
          .toBe(true);
      await page.screenshot({
        path: info.outputPath(`${scenario.key}-history.png`),
        fullPage: true,
      });
      await page.reload();
      await expect(
        page.getByRole("region", { name: "真实运行详情", exact: true }),
      ).toContainText(record.run_id);
      expect(
        await (
          await request.get(`${qaAuthoring}/image-runs/${record.run_id}`)
        ).json(),
      ).toEqual(record);
      expect(
        (
          await (
            await request.get(`${qaAuthoring}/skills/${saved.skill_id}`)
          ).json()
        ).document,
      ).toEqual(saved.document);
      const count = record.results
        .filter((r: any) => r.result_kind === "entities")
        .reduce((n: number, r: any) => n + r.items.length, 0);
      if (scenario.absentOutputs) {
        // Clean and package scenes contain legitimate containers; only the forbidden
        // waste categories must be absent. Container detections are not false alarms.
        for (const name of scenario.absentOutputs) {
          const output = record.results.find(
            (r: any) => r.name === name && r.result_kind === "entities",
          );
          expect(
            output,
            `Required semantic output ${name} must exist`,
          ).toBeTruthy();
          expect(output.items, name).toHaveLength(0);
        }
      } else if (scenario.positive) expect(count).toBeGreaterThan(0);
      else expect(count).toBe(0);
    });
});
