import { describe, expect, it } from "vitest";
import {
  authoringPageUrl,
  prototypeQaAllowed,
} from "../../src/data/newNavigation";
import {
  descriptionTemplates,
  descriptionTemplate,
} from "../../src/data/descriptionTemplates";

describe("new-only routing and description examples", () => {
  it("never grants prototype UI through user queries or rollback flag alone", () => {
    for (const fixture of ["", "04", "models"])
      for (const legacy of [null, "1"]) {
        expect(prototypeQaAllowed(undefined, "0", fixture, legacy)).toBe(false);
        expect(prototypeQaAllowed("0", "0", fixture, legacy)).toBe(false);
      }
    expect(prototypeQaAllowed("1", "1", "04", null)).toBe(true);
    expect(prototypeQaAllowed("1", "0", "", null)).toBe(true);
    expect(prototypeQaAllowed("1", undefined, "", null)).toBe(false);
  });
  it("maps every primary navigation to new API-backed pages", () => {
    expect(
      ["技能库", "模型接入", "能力管理", "运行记录"].map(authoringPageUrl),
    ).toEqual([
      "/skills",
      "/settings/models",
      "/settings/capabilities",
      "/runs",
    ]);
  });
  it("only offers explicit descriptions and does not read browser archives", async () => {
    expect(descriptionTemplates).toHaveLength(6);
    expect(new Set(descriptionTemplates.map((t) => t.id)).size).toBe(6);
    const example = await descriptionTemplate("template:sequence-demo");
    expect(example.instruction).toBe(
      "（分支A → 分支B）AND 分支C，触发组合事件。",
    );
    expect(example.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(example).toEqual(
      await descriptionTemplate("template:sequence-demo"),
    );
    await expect(descriptionTemplate("local:regional-alert")).rejects.toThrow(
      "未找到",
    );
  });
});
