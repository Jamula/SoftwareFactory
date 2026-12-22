import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  buildReadOnlyOnboardingPlan,
  verifyReusableWorkflowCallerUpgrade
} from "../../tools/engineering-factory/consumer-onboarding.mjs";

test("synthetic pin upgrade and single git revert preserve stricter consumer gates", async () => {
  const previous = "e4f970140a047d2231da93d0417f4841b87ea589";
  const next = "d30aa69e2d1df56b6ea56ac4489df0e75bad7e4f";
  const discovery = {
    repository: "example/pin-upgrade-consumer",
    repositoryId: 900811,
    stackProfile: "baseline-95-90",
    optInComponents: [
      "copilot-setup-steps",
      "reusable-automode-enqueue",
      "reusable-kpi-telemetry",
      "reusable-board-pages",
      "remote-mcp"
    ],
    includeDependabot: true,
    stricterCoverageThresholds: { line: 98, branch: 94 }
  };
  const before = buildReadOnlyOnboardingPlan({ ...discovery, pinnedFactorySha: previous });
  const after = buildReadOnlyOnboardingPlan({ ...discovery, pinnedFactorySha: next });
  assert.equal(before.valid, true);
  assert.equal(after.valid, true);
  assert.deepEqual(after.policy.coverage, { line: 98, branch: 94 });
  assert.deepEqual(after.policy, before.policy);
  assert.deepEqual(after.localGates, before.localGates);
  assert.deepEqual(after.plannedFiles.map(file => file.path), before.plannedFiles.map(file => file.path));
  const dependabot = after.plannedFiles.find(file => file.path === ".github/dependabot.yml");
  assert.ok(dependabot);
  assert.match(dependabot.content, /package-ecosystem:\s*["']?github-actions/);
  assert.ok(after.plannedFiles.every(file => !/\.(?:mjs|cs)$/.test(file.path)));

  const root = await mkdtemp(join(tmpdir(), "sf-pin-git-"));
  const target = join(root, "target");
  const peer = join(root, "peer");
  const git = (directory, ...args) => execFileSync("git", [
    "-c", "core.hooksPath=", "-c", "commit.gpgsign=false", "-C", directory, ...args
  ], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
  const write = async (directory, path, content) => {
    const destination = join(directory, ...path.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  };
  try {
    for (const directory of [target, peer]) {
      await mkdir(directory);
      git(directory, "init", "--quiet", "--template=");
      git(directory, "config", "user.name", "Synthetic Fixture");
      git(directory, "config", "user.email", "fixture@example.invalid");
      git(directory, "config", "core.autocrlf", "false");
      for (const file of before.plannedFiles) await write(directory, file.path, file.content);
      await write(directory, ".github/consumer-gates.json", JSON.stringify({
        coverage: { line: 98, branch: 94 },
        independentReview: true,
        requiredChecks: ["consumer-security", "consumer-release"],
        maximumSpend: 0
      }));
      git(directory, "add", ".");
      git(directory, "commit", "--quiet", "-m", "Synthetic baseline");
    }
    const originalTree = git(target, "rev-parse", "HEAD^{tree}");
    const peerHead = git(peer, "rev-parse", "HEAD");
    const changed = [];
    for (const [index, file] of after.plannedFiles.entries()) {
      const old = before.plannedFiles[index];
      assert.equal(file.content, old.content.replaceAll(previous, next));
      if (file.content !== old.content) changed.push(file.path);
      await write(target, file.path, file.content);
    }
    assert.deepEqual(changed.sort(), [
      ".github/workflows/softwarefactory-automode-enqueue.yml",
      ".github/workflows/softwarefactory-board-pages.yml",
      ".github/workflows/softwarefactory-kpi-telemetry.yml",
      ".github/workflows/softwarefactory-shadow-replay.yml"
    ]);
    for (const componentId of ["reusable-automode-enqueue", "reusable-kpi-telemetry", "reusable-board-pages"]) {
      const path = `.github/workflows/softwarefactory-${componentId.replace("reusable-", "")}.yml`;
      const content = await readFile(join(target, ...path.split("/")), "utf8");
      const result = await verifyReusableWorkflowCallerUpgrade({ componentId, reviewedWorkflowSha: next, content });
      assert.equal(result.valid, true, result.reason);
    }
    git(target, "add", ".");
    git(target, "commit", "--quiet", "-m", "Update synthetic workflow pins");
    const upgrade = git(target, "rev-parse", "HEAD");
    assert.deepEqual(git(target, "diff", "--name-only", "HEAD^", "HEAD").split(/\r?\n/).sort(), changed);
    assert.equal(git(target, "rev-parse", "HEAD:.github/consumer-gates.json"), git(target, "rev-parse", "HEAD^:.github/consumer-gates.json"));
    assert.equal(git(target, "rev-parse", "HEAD:.github/softwarefactory-policy.json"), git(target, "rev-parse", "HEAD^:.github/softwarefactory-policy.json"));
    git(target, "revert", "--no-edit", upgrade);
    assert.equal(git(target, "rev-parse", "HEAD^{tree}"), originalTree);
    assert.equal(git(target, "rev-list", "--count", `${upgrade}..HEAD`), "1");
    assert.equal(git(target, "status", "--porcelain"), "");
    assert.equal(git(peer, "rev-parse", "HEAD"), peerHead);
    assert.equal(git(peer, "status", "--porcelain"), "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
