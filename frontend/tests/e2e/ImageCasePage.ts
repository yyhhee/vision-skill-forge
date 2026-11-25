import { expect, type Page } from "@playwright/test";
import { AuthoringPage } from "./AuthoringPage";
import { RegionAuthoringPage } from "./RegionAuthoringPage";
import type { APIRequestContext } from "@playwright/test";

/** Real UI annotation/run actions; no generation, coordinate guessing or mocked results. */
export class ImageCasePage {
  constructor(
    readonly page: Page,
    readonly request: APIRequestContext,
  ) {}

  async draw(file: string, resource: string, points: number[][]) {
    await this.page
      .getByRole("button", { name: "画面与区域", exact: true })
      .click();
    await this.page.getByLabel("标注图片", { exact: true }).setInputFiles(file);
    await expect(
      this.page.getByText(
        "原图已关联到草稿；保存草稿后，重新打开可自动显示。",
        { exact: true },
      ),
    ).toBeVisible();
    await this.page
      .getByRole("combobox", { name: /^当前区域或方向/ })
      .selectOption(resource);
    const picture = this.page
      .getByRole("img", { name: "原图归一化标注画布", exact: true })
      .locator("image");
    await expect(picture).toHaveAttribute("href", /^blob:/);
    await picture.scrollIntoViewIfNeeded();
    const rect = await picture.boundingBox();
    if (!rect) throw Error("Annotation image has no visible bounds");
    for (const [x, y] of points)
      await picture.click({
        position: { x: rect.width * x, y: rect.height * y },
      });
    await this.page
      .getByRole("button", { name: "标注完成", exact: true })
      .click();
    await new AuthoringPage(this.page).save();
  }

  async compileAndRun(file: string) {
    const ui = new RegionAuthoringPage(this.page, this.request);
    await ui.compile();
    await ui.imageTab();
    await this.page.getByLabel(/上传验证图片/).setInputFiles(file);
    await expect(
      this.page.getByAltText("本次上传并完成方向归一化的真实图片"),
    ).toBeVisible();
    await this.page
      .getByRole("checkbox", { name: /确认将所选图片发送/ })
      .check();
    const accepted = this.page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/authoring/image-runs") &&
        response.request().method() === "POST",
    );
    await this.page
      .getByRole("button", { name: "开始真实图片检测", exact: true })
      .click();
    const started = await accepted;
    expect(started.status(), await started.text()).toBe(202);
    const result = this.page.getByRole("region", {
      name: "本次真实运行结果",
      exact: true,
    });
    const terminal = result.getByRole("heading", {
      name: /执行完成|执行失败|服务中断/,
    });
    await expect(terminal).toBeVisible({ timeout: 120000 });
    await expect(terminal).toHaveText("执行完成（效果仍需人工确认）");
    return result;
  }
}
