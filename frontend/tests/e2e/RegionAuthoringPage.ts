import { expect, type Page, type APIRequestContext } from "@playwright/test";
import { AuthoringPage } from "./AuthoringPage";
import { qaAuthoring } from "./authoringIsolation";

export const regionPhoto =
  process.env.VSF_REAL_IMAGE_PATH ??
  "C:/yhe_user/detection_project/vision_skill/data/acceptance_media/generated/P09_helmet_in_hand_not_worn.png";

export class RegionAuthoringPage {
  constructor(
    readonly page: Page,
    readonly request: APIRequestContext,
  ) {}
  async createAndDraw() {
    const created = await this.request.post(
      `${qaAuthoring}/skills/from-draft`,
      {
        data: {
          creation_id: crypto.randomUUID().replaceAll("-", ""),
          document: {
            display_name: `QA区域图片-${crypto.randomUUID()}`,
            resources: [
              {
                key: "zones",
                name: "检查区域",
                resource_type: "region",
                semantic_role: "user_defined",
                media_types: ["image"],
                minimum_items: 1,
              },
            ],
            branches: [
              {
                key: "b",
                name: "区域人员",
                media_type: "image",
                conditions: [
                  {
                    key: "detect",
                    name: "检测人员",
                    capability_id: "target.detect",
                    parameters: { targets: ["person"] },
                  },
                  {
                    key: "inside",
                    name: "区域内人员",
                    capability_id: "spatial.membership",
                    parameters: {
                      source: "condition:detect",
                      scope: "resource:zones",
                    },
                  },
                  {
                    key: "count",
                    name: "区域人数",
                    capability_id: "measure.count",
                    parameters: {
                      source: "condition:inside",
                      scope: "resource:zones",
                      group_by: "region",
                      threshold: 1,
                    },
                  },
                ],
              },
            ],
            results: [
              {
                key: "people",
                name: "区域内人员",
                source_ref: "condition:inside",
                result_kind: "entities",
              },
              {
                key: "countout",
                name: "各区域人数",
                source_ref: "condition:count",
                result_kind: "count",
              },
            ],
          },
        },
      },
    );
    expect(created.status()).toBe(201);
    const row = await created.json();
    await this.page.goto(`/skills/${row.skill_id}/editor`);
    await this.page
      .getByRole("navigation", { name: "服务端编辑范围" })
      .getByRole("button", { name: "画面与区域", exact: true })
      .click();
    await this.page
      .getByLabel("标注图片", { exact: true })
      .setInputFiles(regionPhoto);
    await expect(
      this.page.getByText(
        "原图已关联到草稿；保存草稿后，重新打开可自动显示。",
        { exact: true },
      ),
    ).toBeVisible();
    const svg = this.page.getByRole("img", {
      name: "原图归一化标注画布",
      exact: true,
    });
    await svg.scrollIntoViewIfNeeded();
    const picture = svg.locator("image");
    await expect(picture).toHaveAttribute("href", /^blob:/);
    const rect = await picture.boundingBox();
    expect(rect).not.toBeNull();
    for (const [x, y] of [
      [0.05, 0.05],
      [0.95, 0.05],
      [0.95, 0.95],
      [0.05, 0.95],
    ])
      await picture.click({
        position: { x: rect!.width * x, y: rect!.height * y },
      });
    await this.page
      .getByRole("button", { name: "标注完成", exact: true })
      .click();
    await new AuthoringPage(this.page).save();
    return (
      await this.request.get(`${qaAuthoring}/skills/${row.skill_id}`)
    ).json();
  }
  async compile() {
    await this.page
      .getByRole("button", { name: "编译检查（不运行）", exact: true })
      .click();
    await expect(
      this.page.getByRole("heading", {
        name: "原子计划编译通过 · 尚未运行",
        exact: true,
      }),
    ).toBeVisible();
  }
  async imageTab() {
    await this.page
      .getByRole("button", { name: "图片验证（真实）", exact: true })
      .click();
  }
}
