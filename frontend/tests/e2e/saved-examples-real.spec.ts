import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import type {
  AuthoringCompilation,
  SavedAuthoring,
} from "../../src/data/authoringApi";
import type { AuthoringExample } from "../../src/data/authoringExamples";
import type { ImageRun } from "../../src/data/imageRuns";
import type { VideoRun } from "../../src/data/videoRuns";
import { isolateAuthoring, qaAuthoring } from "./authoringIsolation";
import { UnifiedPage } from "./UnifiedPage";
import { readFileSync } from "node:fs";

// Explicit opt-in only. Run this file with --workers=1; never retry a failed
// model response. Each case is independent so a UX defect cannot skip later cases.
const caseIds = (
  JSON.parse(
    readFileSync(
      new URL("../../../examples/authoring/manifest.json", import.meta.url),
      "utf8",
    ),
  ) as { items: { id: string }[] }
).items.map((item) => item.id);

async function readSaved(
  request: APIRequestContext,
  id: string,
): Promise<SavedAuthoring> {
  const response = await request.get(`${qaAuthoring}/skills/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function validateSaved(
  page: Page,
  media: "image" | "video",
): Promise<AuthoringCompilation> {
  await page
    .getByRole("button", {
      name: media === "image" ? "图片验证（真实）" : "视频验证（真实）",
      exact: true,
    })
    .click();
  const initialized = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/authoring/compile",
  );
  await page
    .getByRole("button", { name: /^(检查配置|重新检查配置|保存并检查配置)$/ })
    .click();
  const response = await initialized;
  expect(response.status()).toBe(200);
  const report: AuthoringCompilation = await response.json();
  expect(report.status, JSON.stringify(report.issues)).toBe("compiled");
  expect(report.models_called).toBe(false);
  return report;
}

async function attachOutcome(info: TestInfo, value: unknown) {
  await info.attach("actual-model-outcome-not-accuracy-acceptance", {
    body: JSON.stringify(value, null, 2),
    contentType: "application/json",
  });
}

test.describe("saved examples through the real user-operated model workflow", () => {
  test.describe.configure({ mode: "default", retries: 0 });
  test.skip(
    process.env.VSF_SAVED_EXAMPLES_REAL_E2E !== "1",
    "Explicit Rex inference opt-in required; isolated QA6177 via6175 only",
  );
  test.afterEach(async ({ context }) => {
    await context.unrouteAll({ behavior: "wait" });
  });

  for (const caseId of caseIds)
    test(`${caseId}: load saved copy → check → one Start → retain actual outcome → save/reload/history`, async ({
      page,
      context,
      request,
    }, info) => {
      test.setTimeout(1_200_000);
      await isolateAuthoring(context);
      const forbiddenGeneration: string[] = [],
        startPosts: string[] = [],
        pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await context.route("**/api/authoring/generate", (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        forbiddenGeneration.push(route.request().url());
        return route.abort("blockedbyclient");
      });
      page.on("request", (row) => {
        if (
          row.method() === "POST" &&
          /^\/api\/authoring\/(image|video)-runs$/.test(
            new URL(row.url()).pathname,
          )
        )
          startPosts.push(row.url());
      });
      const metadataResponse = await request.get(
        `${qaAuthoring}/examples/${caseId}`,
      );
      expect(metadataResponse.status()).toBe(200);
      const metadata: AuthoringExample = await metadataResponse.json();
      expect(
        metadata.saved_template,
        `${caseId} has no saved editable template`,
      ).toBeTruthy();
      const media = metadata.saved_template!.media_kind;
      const endpoint = media === "image" ? "image-runs" : "video-runs";
      const ui = new UnifiedPage(page);
      await ui.library();
      await ui.cases();
      const loadedResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/api/authoring/examples/${caseId}/load`,
      );
      await ui
        .case(caseId)
        .getByRole("button", { name: "新建副本", exact: true })
        .click();
      const copied = await loadedResponse;
      expect(copied.status()).toBe(200);
      const saved: SavedAuthoring = await copied.json();
      await expect(page).toHaveURL(
        new RegExp(`/skills/${saved.skill_id}/editor$`),
      );
      expect(saved.document.reuse_origin?.kind).toBe("bundled_example");
      expect(saved.document.reuse_origin?.source_id).toBe(caseId);
      expect(saved.document.branches.length).toBeGreaterThan(0);
      const compiled = await validateSaved(page, media);
      const runRegion = page.getByRole("region", {
        name: media === "image" ? "真实图片验证" : "真实视频验证",
        exact: true,
      });
      await runRegion
        .getByRole("button", {
          name: media === "image" ? "使用已保存场景图片" : "使用已保存场景视频",
          exact: true,
        })
        .click();
      await expect(
        runRegion.getByText(
          media === "image"
            ? /沿用已保存原图，未重复上传/
            : /沿用已保存原视频，未重复上传/,
        ),
      ).toBeVisible();
      const start = runRegion.getByRole("button", {
        name: media === "image" ? "开始真实图片检测" : "开始真实视频分析",
        exact: true,
      });
      await expect(start).toBeDisabled();
      await runRegion
        .getByRole("checkbox", {
          name:
            media === "image"
              ? /确认将所选图片发送/
              : /确认将所选视频的采样画面发送/,
        })
        .check();
      await expect(start).toBeEnabled();
      const acceptedResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/authoring/${endpoint}`,
      );
      await start.click(); // The only inference submission in this case.
      const accepted = await acceptedResponse;
      expect(accepted.status()).toBe(202);
      const initial: ImageRun | VideoRun = await accepted.json();
      expect(initial.skill_id).toBe(saved.skill_id);
      expect(initial.revision).toBe(saved.revision);
      expect(initial.artifact.document_hash).toBe(compiled.document_hash);
      let recorded = initial;
      await expect
        .poll(
          async () => {
            const response = await request.get(
              `${qaAuthoring}/${endpoint}/${initial.run_id}`,
            );
            expect(response.status()).toBe(200);
            recorded = await response.json();
            return recorded.status;
          },
          {
            timeout: 1_080_000,
            intervals: [1000, 2000, 5000, 10000],
            message: `${caseId}: wait for the one submitted real run`,
          },
        )
        .toMatch(/^(succeeded|failed|interrupted)$/);
      const outcome = {
        case_id: caseId,
        skill_id: saved.skill_id,
        run_id: recorded.run_id,
        media_kind: media,
        execution_status: recorded.status,
        effect_status:
          recorded.status === "succeeded"
            ? "needs_human_review"
            : "not_assessed_execution_failed",
        actual_model_calls: recorded.model_calls,
        elapsed_ms: recorded.elapsed_ms,
        error: recorded.error,
        known_limits: metadata.saved_template!.known_limits,
        outputs: recorded.results.map((result) => ({
          name: result.name,
          kind: result.result_kind,
          entry_count: result.items.length,
          values:
            result.result_kind === "count" || result.result_kind === "value"
              ? result.items.map((item) => item.value)
              : undefined,
          labels:
            result.result_kind === "entities"
              ? [...new Set(result.items.map((item) => item.label))]
              : undefined,
          has_annotation: !!result.render_node_id,
        })),
        atomic_steps: recorded.trace.map((step) => ({
          operator: step.operator,
          status: step.status,
        })),
        snapshot_plan_hash: recorded.artifact.plan_hash,
        models_generated_on_load: forbiddenGeneration.length,
        note: "Entry counts are not additive unique-instance counts. Successful execution is not model accuracy acceptance.",
      };
      await attachOutcome(info, outcome); // Preserve failures before making any assertions about their type.
      expect(recorded.status).not.toBe("interrupted");
      const result = runRegion.getByRole("region", {
        name: media === "image" ? "本次真实运行结果" : "本次真实视频运行结果",
        exact: true,
      });
      await expect(
        result.getByRole("heading", {
          name:
            recorded.status === "succeeded"
              ? media === "image"
                ? "执行完成（效果仍需人工确认）"
                : "视频分析完成（效果仍需人工确认）"
              : "执行失败",
          exact: true,
        }),
      ).toBeVisible({ timeout: 15000 });
      if (recorded.status === "failed") {
        expect(recorded.error?.message).toBeTruthy();
        await expect(result.getByRole("alert").first()).toContainText(
          recorded.error!.message,
        );
        expect(
          ["model_protocol", "model_connection"],
          JSON.stringify(outcome),
        ).toContain(recorded.error?.code);
      } else {
        expect(recorded.model_calls).toBeGreaterThan(0);
        for (const image of await result
          .getByRole("img", { name: /真实业务输出标注|真实业务标注/ })
          .all()) {
          await expect
            .poll(() =>
              image.evaluate(
                (element: HTMLImageElement) =>
                  element.complete && element.naturalWidth > 0,
              ),
            )
            .toBe(true);
        }
      }
      await result.screenshot({
        path: info.outputPath(`${caseId}-actual-outcome.png`),
      });
      expect(startPosts).toHaveLength(1);
      const savedResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          new URL(response.url()).pathname ===
            `/api/authoring/skills/${saved.skill_id}`,
      );
      await page
        .getByRole("button", { name: "保存草稿到服务器", exact: true })
        .click();
      expect((await savedResponse).status()).toBe(200);
      const beforeReload = await readSaved(request, saved.skill_id);
      expect(beforeReload.document).toEqual(saved.document);
      expect(beforeReload.revision).toBe(saved.revision + 1);
      await page.reload();
      await expect(
        page.getByRole("button", { name: "画面与区域", exact: true }),
      ).toBeVisible();
      const afterReload = await readSaved(request, saved.skill_id);
      expect(afterReload).toEqual(beforeReload);
      const restoredVideoRead =
        media === "video"
          ? page.waitForResponse(
              (response) =>
                response.request().method() === "GET" &&
                new URL(response.url()).pathname ===
                  `/api/authoring/video-runs/${recorded.run_id}`,
            )
          : null;
      await page
        .getByRole("button", {
          name: media === "image" ? "图片验证（真实）" : "视频验证（真实）",
          exact: true,
        })
        .click();
      if (media === "video") {
        expect((await restoredVideoRead!).status()).toBe(200);
        await expect(
          page.getByRole("combobox", { name: "选择视频运行记录", exact: true }),
        ).toHaveValue(recorded.run_id);
      } else {
        const history = page.locator("details.image-validation-history");
        await history.locator("summary").click();
        const historyRead = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            new URL(response.url()).pathname ===
              `/api/authoring/${endpoint}/${recorded.run_id}`,
        );
        await history
          .getByRole("list")
          .getByRole("button")
          .filter({ hasText: `修订${saved.revision}` })
          .click();
        expect((await historyRead).status()).toBe(200);
      }
      const restored = page.getByRole("region", {
        name: media === "image" ? "本次真实运行结果" : "本次真实视频运行结果",
        exact: true,
      });
      await expect(restored).toContainText(`修订${saved.revision}`);
      const immutable = await request.get(
        `${qaAuthoring}/${endpoint}/${recorded.run_id}`,
      );
      expect(await immutable.json()).toEqual(recorded);
      expect(
        (
          await (
            await request.get(
              `${qaAuthoring}/${endpoint}?skill_id=${saved.skill_id}`,
            )
          ).json()
        ).map((row: { run_id: string }) => row.run_id),
      ).toEqual([recorded.run_id]);
      expect(startPosts).toHaveLength(1);
      expect(forbiddenGeneration).toEqual([]);
      expect(pageErrors).toEqual([]);
      await page.screenshot({
        path: info.outputPath(`${caseId}-saved-and-reloaded.png`),
        fullPage: true,
      });
    });
});
