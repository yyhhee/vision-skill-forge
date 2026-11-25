import { expect, type Page } from "@playwright/test";
export class UnifiedPage {
  constructor(readonly page: Page) {}
  async openSettings() {
    const name = this.page.getByLabel("技能名称", { exact: true });
    if (!(await name.isVisible()))
      await this.page
        .getByRole("button", { name: "编辑技能说明与基本设置", exact: true })
        .click();
    await expect(name).toBeVisible();
  }
  async closeSettings() {
    const close = this.page.getByRole("button", {
      name: "关闭技能设置",
      exact: true,
    });
    if (await close.isVisible()) await close.click();
    await expect(
      this.page.getByLabel("技能名称", { exact: true }),
    ).toBeHidden();
  }
  async library() {
    await this.page.goto("/skills");
    await expect(
      this.page.getByRole("heading", { name: "我的视觉技能", exact: true }),
    ).toBeVisible();
    await expect(
      this.page.getByRole("status").filter({ hasText: "正在读取已保存技能…" }),
    ).toHaveCount(0);
  }
  async createBlank(name: string) {
    await this.page
      .getByRole("button", { name: "新建技能", exact: true })
      .click();
    await this.page
      .getByRole("button", { name: "空白创建", exact: true })
      .click();
    await this.page.getByLabel("技能名称", { exact: true }).fill(name);
    await this.page
      .getByRole("button", { name: "新建并进入编辑器", exact: true })
      .click();
    await expect(this.page).toHaveURL(/\/skills\/skill_[0-9a-f]{32}\/editor$/);
    await this.openSettings();
    await expect(this.page.getByLabel("技能名称", { exact: true })).toHaveValue(
      name,
    );
  }
  case(id: string) {
    return this.page.getByRole("article", { name: `案例：${id}`, exact: true });
  }
  async cases() {
    await this.page
      .getByRole("button", { name: "示例技能", exact: true })
      .click();
    await expect(
      this.page.getByRole("article", { name: /^案例：P/ }),
    ).toHaveCount(13);
  }
}
