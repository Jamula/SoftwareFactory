import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  buildFactoryBoardSnapshot,
  startLoopbackBoardServer,
} from "../../tools/engineering-factory/factory-board.mjs";

test("Live Board supports responsive navigation and preserves controls across refresh", { timeout: 45_000 }, async (t) => {
  const generatedAt = new Date().toISOString();
  const snapshot = buildFactoryBoardSnapshot({
    milestones: [{ number: 1, title: "M01 - Synthetic milestone", state: "OPEN" }],
    issues: [{ number: 1, title: "Synthetic issue", state: "OPEN", labels: ["M01"] }],
    openPulls: [
      {
        number: 2,
        title: "Synthetic failing change",
        reviewDecision: "REVIEW_REQUIRED",
        checkRollup: { contexts: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
      },
      {
        number: 3,
        title: "Synthetic passing change",
        reviewDecision: "APPROVED",
        checkRollup: { contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
      },
    ],
    mergedPulls: [],
  }, { repo: "Jamula/SoftwareFactory", source: "gh-graphql", generatedAt });
  let refreshed = false;
  const server = await startLoopbackBoardServer({
    fetchSnapshot: async () => refreshed
      ? { ...snapshot, openPulls: snapshot.openPulls.map((pull) =>
        pull.number === 2 ? { ...pull, title: "Refreshed failing change" } : pull) }
      : snapshot,
    standalone: true,
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const unexpectedRequests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== new URL(server.url).origin) {
      unexpectedRequests.push(route.request().url());
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(server.url);
  const pullRequests = page.locator("#open-prs-wrap");
  await pullRequests.getByText("Synthetic failing change").waitFor();
  assert.equal(await page.locator("#pr-timeframe-select").inputValue(), "7d");
  assert.equal(await page.locator("#merged-prs-drawer").evaluate((el) => el.open), false);

  await page.getByRole("button", { name: "CI Failing" }).click();
  assert.equal(await page.getByRole("button", { name: "CI Failing" }).getAttribute("aria-pressed"), "true");
  assert.equal(await pullRequests.getByText("Synthetic failing change").count(), 1);
  assert.equal(await pullRequests.getByText("Synthetic passing change").count(), 0);
  await page.locator("#pr-timeframe-select").selectOption("30d");
  await page.locator("#merged-prs-summary").click();
  refreshed = true;
  const refreshResponse = page.waitForResponse((response) =>
    response.url() === new URL("/api/refresh", server.url).href && response.request().method() === "POST");
  await page.getByRole("button", { name: "Refresh now" }).click();
  assert.equal((await refreshResponse).ok(), true);
  await pullRequests.getByText("Refreshed failing change").waitFor();
  assert.equal(await pullRequests.getByText("Synthetic passing change").count(), 0);
  assert.equal(await page.locator("#pr-timeframe-select").inputValue(), "30d");
  assert.equal(await page.locator("#merged-prs-drawer").evaluate((el) => el.open), true);

  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `horizontal overflow at ${width}px`);
  }
  assert.deepEqual(unexpectedRequests, []);
  assert.deepEqual(errors, []);
});
