import { expect, type Page } from "@playwright/test";
import { UnifiedPage } from "./UnifiedPage";

export class AuthoringPage {
  constructor(readonly page: Page) {}
  async goto() {
    await new UnifiedPage(this.page).library();
  }
  async create(name: string) {
    await new UnifiedPage(this.page).createBlank(name);
  }
  async openSettings() {
    await new UnifiedPage(this.page).openSettings();
  }
  async closeSettings() {
    await new UnifiedPage(this.page).closeSettings();
  }
  async closeInspector() {
    const close = this.page.getByRole("button", {
      name: "关闭编辑面板",
      exact: true,
    });
    if (await close.isVisible()) await close.click();
    await expect(
      this.page.getByRole("complementary", {
        name: "编辑配置与待办",
        exact: true,
      }),
    ).toBeHidden();
  }
  async addTargets(targets: string) {
    await this.page
      .getByRole("button", { name: "添加分支", exact: true })
      .click();
    await this.page.getByLabel(/目标类别（必填）/).pressSequentially(targets);
    await this.page.getByLabel("条件名称", { exact: true }).click();
  }
  async save() {
    await this.page
      .getByRole("button", { name: "保存草稿到服务器", exact: true })
      .click();
    await expect(this.page.getByRole("status")).toContainText("已保存到服务器");
  }
}
