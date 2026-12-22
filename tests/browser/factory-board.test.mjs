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

test("Disabled local assistant preserves narrow-screen keyboard access across refresh without chat requests", { timeout: 45_000 }, async (t) => {
  const snapshot = buildFactoryBoardSnapshot({
    milestones: [],
    issues: [],
    openPulls: [{
      number: 2,
      title: "Synthetic assistant refresh change",
      reviewDecision: "REVIEW_REQUIRED",
      checkRollup: { contexts: [{ status: "COMPLETED", conclusion: "SUCCESS" }] },
    }],
    mergedPulls: [],
  }, { repo: "Jamula/SoftwareFactory", source: "gh-graphql", generatedAt: new Date().toISOString() });
  let fetchCount = 0;
  let refreshed = false;
  const server = await startLoopbackBoardServer({
    fetchSnapshot: async () => {
      fetchCount += 1;
      return refreshed
        ? { ...snapshot, openPulls: snapshot.openPulls.map((pull) =>
          ({ ...pull, title: "Refreshed assistant change" })) }
        : snapshot;
    },
    startPolling: false,
    standalone: true,
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  const unexpectedRequests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(server.url).origin || /^\/api\/chat(?:\/|$)/.test(url.pathname)) {
      unexpectedRequests.push(route.request().url());
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.goto(server.url);
  const pullRequests = page.locator("#open-prs-wrap");
  await pullRequests.getByText("Synthetic assistant refresh change").waitFor();
  const panel = page.getByRole("region", { name: "Local Copilot Chat", exact: true });
  const transcript = panel.getByRole("log", { name: "Ephemeral chat transcript" });
  const input = panel.getByRole("textbox", { name: "Ask about this repository's public board metadata" });
  const controls = [
    panel.getByRole("button", { name: "Clear transcript", exact: true }),
    input,
    panel.getByRole("button", { name: "Ask Local Copilot", exact: true }),
  ];

  for (const refresh of [false, true]) {
    if (refresh) {
      const previousFetchCount = fetchCount;
      refreshed = true;
      const refreshResponse = page.waitForResponse((response) =>
        response.url() === new URL("/api/refresh", server.url).href && response.request().method() === "POST");
      await page.getByRole("button", { name: "Refresh now", exact: true }).click();
      assert.equal((await refreshResponse).ok(), true);
      assert.ok(fetchCount > previousFetchCount, "ordinary refresh fetched the synthetic snapshot");
      await pullRequests.getByText("Refreshed assistant change").waitFor();
    }
    await panel.getByRole("status").getByText(
      "CHAT_DISABLED: No host-mediated local GitHub Copilot adapter is enabled.", { exact: true },
    ).waitFor();
    await transcript.scrollIntoViewIfNeeded();
    assert.equal(await transcript.isVisible(), true);
    await transcript.focus();
    for (const control of controls) {
      assert.equal(await control.isDisabled(), true);
      await control.evaluate((element) => element.focus());
      assert.equal(await transcript.evaluate((element) => element === document.activeElement), true);
    }
    await page.keyboard.type("Synthetic read-only question");
    await page.keyboard.press("Enter");
    assert.equal(await input.inputValue(), "");
    assert.equal(await transcript.innerText(), "No transcript is retained outside this open Canvas.");
    await page.keyboard.press("Tab");
    assert.equal(await panel.evaluate((element) => element.contains(document.activeElement)), false);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await transcript.evaluate((element) => element === document.activeElement), true);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await panel.evaluate((element) => element.contains(document.activeElement)), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  }
  assert.deepEqual(unexpectedRequests, []);
  assert.deepEqual(errors, []);
});
