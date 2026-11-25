import type { BrowserContext } from "@playwright/test";
import { testOrigin } from "../testOrigin";
export const qaAuthoring = `${testOrigin}/api/authoring-qa`;
export async function isolateAuthoring(context: BrowserContext) {
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== testOrigin) return route.abort();
    if (
      url.pathname.startsWith("/api/authoring/") ||
      url.pathname === "/api/authoring"
    ) {
      const target = route
        .request()
        .url()
        .replace("/api/authoring", "/api/authoring-qa");
      return route.fulfill({ response: await route.fetch({ url: target }) });
    }
    return route.continue();
  });
}
