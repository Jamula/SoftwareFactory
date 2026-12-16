import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parse as parseYaml } from 'yaml';
import {
  DOC_DIAGRAM_SPECS,
  MIN_EFFECTIVE_MOBILE_CSS_PX,
  MIN_PHONE_VIEWPORT_PX,
  RAW_MERMAID_FENCE_RE,
  escapeXml,
  generateAllDocDiagrams,
  validateRenderedSvg,
  verifyDocDiagramsAndMarkdown
} from '../../scripts/render-doc-diagrams.mjs';

test('verifies all 32 mobile-ready SVG diagrams match deterministic specs, scale legibly at 375px phone width, and leave zero raw Mermaid fences', () => {
  assert.equal(DOC_DIAGRAM_SPECS.length, 32);
  const generated = generateAllDocDiagrams({ write: false });
  for (const item of generated) {
    assert.ok(item.width <= 584, `${item.id} width ${item.width} exceeds mobile-first ceiling`);
    const fontSizes = [...item.svg.matchAll(/\bfont-size="(\d+(?:\.\d+)?)"/g)].map((m) => Number(m[1]));
    assert.ok(fontSizes.length > 0);
    for (const fs of fontSizes) {
      const cssPxAt375 = (fs * MIN_PHONE_VIEWPORT_PX) / item.width;
      assert.ok(
        cssPxAt375 >= MIN_EFFECTIVE_MOBILE_CSS_PX,
        `${item.id} font-size ${fs} scales to ${cssPxAt375.toFixed(2)}px at 375px width`
      );
    }
  }

  const extractPlainText = (svg) =>
    [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]).join(' ');

  // Branching diagrams carry independent Route/Reject condition badges per destination outcome
  const traceparentText = extractPlainText(
    generated.find((g) => g.id === 'architecture-traceparent-provenance').svg
  );
  assert.match(traceparentText, /Route: Chain Intact &amp; Paths Valid/);
  assert.match(traceparentText, /Reject: Rogue \/ Missing Link/);

  const securityText = extractPlainText(generated.find((g) => g.id === 'security-trust-boundary').svg);
  assert.match(securityText, /Reject: Violation \/ Unknown/);
  assert.match(securityText, /Route: Verified Shadow/);
  assert.match(securityText, /Route: All Gates \+ Review Clear/);

  // readme-dataflow feeds normalization independently from 1A (left rail) and 1B without 1A->1B
  const readmeDfText = extractPlainText(generated.find((g) => g.id === 'readme-dataflow').svg);
  assert.match(readmeDfText, /Untrusted metadata IDs &amp; SHAs only/);
  assert.doesNotMatch(readmeDfText, /Combined at normalization boundary/);

  // local-dev-sanitized-telemetry connects Adapter/Workflow Boundary Event directly to allowlist filter
  // and routes Dropped Never-Exported Data separately via Blocked at source rail
  const sanitizedText = extractPlainText(
    generated.find((g) => g.id === 'local-dev-sanitized-telemetry').svg
  );
  assert.match(sanitizedText, /Adapter \/ workflow boundary event enters allowlist filter/);
  assert.match(sanitizedText, /Blocked at source \(never exported\)/);

  // maf-specialist-supersteps preserves exact node-to-node routes for RepairLoopBridge, BlockedOrder, and Terminal
  const mafText = extractPlainText(generated.find((g) => g.id === 'maf-specialist-supersteps').svg);
  assert.match(mafText, /NeedsRepair &lt;= MaxRepairIterations -&gt; RepairLoopBridgeExecutor/);
  assert.match(mafText, /RepairLoopBridge -&gt; CoderExecutor/);
  assert.match(mafText, /GateAggregator Terminal -&gt; DecisionOutput/);
  assert.match(mafText, /IsBlocked -&gt; BlockedOrderToDecision/);

  // workflows-privilege-separation connects Squash Merge Queue to factory-automode-enqueue.yml, not consumer replay
  const workflowsText = extractPlainText(
    generated.find((g) => g.id === 'workflows-privilege-separation').svg
  );
  assert.match(workflowsText, /factory-automode-enqueue\.yml \(apply-queue-actions\): enqueuePullRequest/);
  assert.match(workflowsText, /Required ruleset checks &amp; CodeQL/);

  // delivery-lifecycle-states marks Blocked/KillSwitchTripped as terminal halts and routes progression from state cards
  const stateText = extractPlainText(generated.find((g) => g.id === 'delivery-lifecycle-states').svg);
  assert.match(stateText, /Blocked \(Terminal Halt\)/);
  assert.match(stateText, /KillSwitchTripped \(Terminal Halt\)/);

  // Self-message sequence diagrams keep step badge, header text, and self-loop glyph strictly non-overlapping
  for (const seqId of [
    'architecture-cross-runtime-sequence',
    'workflows-pr-merge-queue-sequence',
    'local-dev-hosted-otlp-sequence',
    'aspire-consumer-telemetry-sequence'
  ]) {
    const seq = generated.find((g) => g.id === seqId);
    assert.ok(seq, `missing ${seqId}`);
    assert.match(seq.svg, /\(self-check\)/);
    const stepPairs = [
      ...seq.svg.matchAll(
        /<circle cx="(\d+(?:\.\d+)?)" cy="(\d+(?:\.\d+)?)" r="12"[^>]*\/>\s*<text[^>]*>\d+<\/text>\s*<rect x="(\d+(?:\.\d+)?)"/g
      )
    ];
    assert.ok(stepPairs.length > 0);
    for (const [, cx, , rx] of stepPairs) {
      assert.ok(Number(cx) + 12 < Number(rx), `${seqId} step badge at ${cx} overlaps card at ${rx}`);
    }
  }

  const summary = verifyDocDiagramsAndMarkdown();
  assert.deepEqual(summary, {
    valid: true,
    reason: 'DOC_DIAGRAMS_VERIFIED',
    diagramCount: 32,
    markdownFilesChecked: summary.markdownFilesChecked
  });
  assert.ok(summary.markdownFilesChecked >= 16);
});

test('validateRenderedSvg enforces opaque light background, mobile font-size floor, viewBox parity, XML escaping, and zero script/external URLs', () => {
  const validSample = generateAllDocDiagrams({ write: false })[0].svg;
  const ok = validateRenderedSvg(validSample, 'sample');
  assert.equal(ok.valid, true);

  assert.equal(validateRenderedSvg('', 'empty').valid, false);
  assert.match(validateRenderedSvg('<svg></svg>', 'bad-root').reason, /^INVALID_SVG_ROOT:/);

  const oversizedDesktopWidth = validSample
    .replace('width="516"', 'width="1122"')
    .replace('viewBox="0 0 516 ', 'viewBox="0 0 1122 ');
  assert.match(validateRenderedSvg(oversizedDesktopWidth, 'wide').reason, /^INVALID_SVG_DIMENSIONS:/);

  const microscopicText = validSample.replace('font-size="13"', 'font-size="8"');
  assert.match(validateRenderedSvg(microscopicText, 'tiny-text').reason, /^TEXT_TOO_SMALL_ON_MOBILE:/);

  const missingBg = validSample.replace('fill="#f4f7fa"', 'fill="transparent"');
  assert.match(validateRenderedSvg(missingBg, 'no-bg').reason, /^MISSING_OPAQUE_BACKGROUND:/);

  const withScript = validSample.replace('</g>', '<script>alert(1)</script></g>');
  assert.match(validateRenderedSvg(withScript, 'script').reason, /^UNSAFE_EXTERNAL_OR_SCRIPT_CONTENT:/);

  const withExternal = validSample.replace('</desc>', ' https://evil.example/x.png</desc>');
  assert.match(validateRenderedSvg(withExternal, 'ext').reason, /^UNSAFE_EXTERNAL_OR_SCRIPT_CONTENT:/);

  const withUnescapedAmp = validSample.replace('</desc>', ' A & B</desc>');
  assert.match(validateRenderedSvg(withUnescapedAmp, 'amp').reason, /^UNESCAPED_AMPERSAND:/);

  const withUnescapedLt = validSample.replace('</desc>', ' A < B</desc>');
  assert.match(validateRenderedSvg(withUnescapedLt, 'lt').reason, /^MALFORMED_XML_TAG_OR_UNESCAPED_LT:/);

  const withUnescapedGt = validSample.replace('</desc>', ' A > B</desc>');
  assert.match(validateRenderedSvg(withUnescapedGt, 'gt').reason, /^UNESCAPED_GT_IN_TEXT:/);

  const withDisallowedElement = validSample.replace('</g>', '<iframe/></g>');
  assert.match(validateRenderedSvg(withDisallowedElement, 'elem').reason, /^DISALLOWED_SVG_ELEMENT:/);

  const withTrailingGarbage = `${validSample}trailing`;
  assert.match(validateRenderedSvg(withTrailingGarbage, 'trail').reason, /^TRAILING_CONTENT_AFTER_ROOT:/);

  const withDuplicateAttr = validSample.replace('font-size="18.5"', 'font-size="18.5" font-size="18.5"');
  assert.match(validateRenderedSvg(withDuplicateAttr, 'dup-attr').reason, /^DUPLICATE_XML_ATTRIBUTE:/);

  const withBrokenTag = validSample.replace('</desc>', '</title>');
  assert.match(validateRenderedSvg(withBrokenTag, 'tag').reason, /^MISMATCHED_CLOSING_TAG:/);

  assert.equal(escapeXml('a < b & c >= "d" \'e\''), 'a &lt; b &amp; c &gt;= &quot;d&quot; &apos;e&apos;');
});

test('verifyDocDiagramsAndMarkdown fails closed on all Mermaid fence variants (list-items, 3+/4+ backticks, tildes, whitespace, uppercase, directives), titled/broken SVG links, empty alt text, or stale diagrams', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'sf-doc-diagrams-'));
  try {
    assert.deepEqual(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }), {
      valid: false,
      reason: 'DIAGRAM_DIR_MISSING'
    });

    const generated = generateAllDocDiagrams({ repoRoot: tempRoot, write: true });
    mkdirSync(join(tempRoot, 'docs'), { recursive: true });
    mkdirSync(join(tempRoot, 'agents'), { recursive: true });

    const allLinks = generated.map((g) => `![${g.alt}](${g.relPath})`).join('\n\n');
    writeFileSync(join(tempRoot, 'README.md'), `# Root\n\n${allLinks}\n`, 'utf8');
    assert.equal(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).valid, true);

    // Every valid CommonMark / GFM Mermaid fence variant (including list items) fails closed
    for (const fenceVariant of [
      '```mermaid\nflowchart LR\n  A --> B\n```',
      '````mermaid\nflowchart LR\n  A --> B\n````',
      '`````mermaid\nsequenceDiagram\n  A->>B: hi\n`````',
      '~~~mermaid\nflowchart TD\n  A --> B\n~~~',
      '~~~~mermaid\nflowchart TD\n  A --> B\n~~~~',
      '``` mermaid\nflowchart LR\n  A --> B\n```',
      '~~~   mermaid\nflowchart LR\n  A --> B\n~~~',
      '   ````  Mermaid\nflowchart LR\n  A --> B\n   ````',
      '> ```MERMAID\n> flowchart LR\n> ```',
      '- ```mermaid\n  flowchart LR\n  ```',
      '1. ~~~mermaid\n   flowchart LR\n   ~~~',
      '  * 2) ```` mermaid\n    flowchart LR\n    ````',
      '1. > ~~~mermaid\n',
      '```mermaid{init: {"theme": "neutral"}}\nflowchart LR\n  A --> B\n```'
    ]) {
      assert.equal(RAW_MERMAID_FENCE_RE.test(fenceVariant), true, `expected regex match for:\n${fenceVariant}`);
      writeFileSync(join(tempRoot, 'docs/guide.md'), `# Guide\n\n${fenceVariant}\n`, 'utf8');
      assert.equal(
        verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
        'RAW_MERMAID_FENCE_PRESENT:docs/guide.md'
      );
    }
    for (const adversarialNonFence of [`*${'\t\t*'.repeat(24)}x`, `0)${'\t\t0)'.repeat(24)}x`]) {
      const matched = runInNewContext(
        'RAW_MERMAID_FENCE_RE.test(adversarialNonFence)',
        { RAW_MERMAID_FENCE_RE, adversarialNonFence },
        { timeout: 250 }
      );
      assert.equal(
        matched,
        false,
        `unexpected Mermaid match for adversarial prefix: ${JSON.stringify(adversarialNonFence)}`
      );
    }

    const adversarialPrefix = `${'0)\t\t'.repeat(128)}!`;
    assert.equal(RAW_MERMAID_FENCE_RE.test(adversarialPrefix), false);
    assert.equal(
      RAW_MERMAID_FENCE_RE.test(`${adversarialPrefix}\n> - 2) \`\`\`mermaid`),
      true
    );
    for (const prefix of ['1.>', '2)>', '->', '+>', '*>', '- >2)>']) {
      const text = `${prefix}~~~mermaid`;
      assert.equal(RAW_MERMAID_FENCE_RE.test(text), false, text);
      writeFileSync(join(tempRoot, 'docs/guide.md'), `# Guide\n\n${text}\n`, 'utf8');
      assert.equal(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).valid, true);
    }

    // Broken relative SVG links (both bare and with optional Markdown titles / angle brackets) fail closed
    for (const brokenEmbed of [
      '![Missing](images/diagrams/does-not-exist.svg)',
      '![Missing](images/diagrams/does-not-exist.svg "caption")',
      "![Missing](images/diagrams/does-not-exist.svg 'caption')",
      '![Missing](<images/diagrams/does-not-exist.svg> (caption))'
    ]) {
      writeFileSync(join(tempRoot, 'docs/guide.md'), `# Guide\n\n${brokenEmbed}\n`, 'utf8');
      assert.equal(
        verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
        'BROKEN_IMAGE_PATH:docs/guide.md:images/diagrams/does-not-exist.svg'
      );
    }

    // Empty alt text (both bare and titled) fails closed
    for (const emptyAltEmbed of [
      `![](images/diagrams/${generated[0].id}.svg)`,
      `![](images/diagrams/${generated[0].id}.svg "caption")`
    ]) {
      writeFileSync(join(tempRoot, 'docs/guide.md'), `# Guide\n\n${emptyAltEmbed}\n`, 'utf8');
      assert.equal(
        verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
        `EMPTY_IMAGE_ALT:docs/guide.md:images/diagrams/${generated[0].id}.svg`
      );
    }

    // Clean guide passes, then stale SVG fails closed
    writeFileSync(join(tempRoot, 'docs/guide.md'), '# Guide\n', 'utf8');
    assert.equal(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).valid, true);

    writeFileSync(
      join(tempRoot, generated[0].relPath),
      generated[0].svg.replaceAll('\n', '\r\n'),
      'utf8'
    );
    assert.equal(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).valid, true);

    writeFileSync(join(tempRoot, generated[0].relPath), `${generated[0].svg}<!-- drift -->`, 'utf8');
    assert.equal(
      verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
      `STALE_DIAGRAM_FILE:${generated[0].relPath}`
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('front-door guides match the solo-maintainer governance and merged receipt contract', () => {
  const readRepoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const readme = readRepoFile('README.md');
  const docsIndex = readRepoFile('docs/readme.md');
  const onboarding = readRepoFile('docs/onboarding.md');
  const kpi = readRepoFile('docs/kpi-metrics.md');
  const workflowSource = readRepoFile('.github/workflows/reusable-kpi-telemetry.yml');
  const workflow = parseYaml(workflowSource);
  const frontDoorState = JSON.parse(readRepoFile('docs/evidence/m01-13-front-door-state.json'));

  assert.match(readme, /Decentralized onboarding guide/);
  assert.match(readme, /KPI & telemetry specification/);
  assert.match(docsIndex, /Decentralized onboarding/);
  assert.match(docsIndex, /KPI & telemetry spec/);

  assert.match(onboarding, new RegExp(frontDoorState.defaultBranch.headSha));
  assert.match(onboarding, /required_approving_review_count: 0/);
  assert.match(onboarding, /no second maintainer exists/);
  assert.match(onboarding, /exact-head Copilot summary/);
  assert.match(onboarding, /owner-attested\/manual, not autonomous/);
  assert.match(onboarding, /54c0273a15823fe80ce9b5037cc898e5d0977059/);
  assert.match(onboarding, /fe21aeaad7f079512328e27e384b4509033da2a9/);
  assert.match(onboarding, /can optionally update a branch and enqueue an eligible pull request/);
  assert.match(onboarding, /has no dequeue path/);
  assert.match(readme, /FACTORY_AUTOMODE_ENABLED=true/);
  assert.doesNotMatch(readme, /FACTORY_AUTOMODE_ENABLED=false/);
  assert.match(readme, /chat shell is shipped disabled-by-default/);

  const workflowInputs = workflow.on.workflow_call.inputs;
  const workflowOutputs = workflow.on.workflow_call.outputs;
  assert.deepEqual(Object.keys(workflowInputs), [
    'factory_ref',
    'policy_path',
    'enabled',
    'window_days',
    'share_with_software_factory',
    'milestone_bucket',
    'artifact_name'
  ]);
  assert.deepEqual(Object.keys(workflowOutputs), [
    'status',
    'merged_pr_count',
    'pr_cycle_p50_ms',
    'learning_loop_shared'
  ]);
  for (const field of [...Object.keys(workflowInputs), ...Object.keys(workflowOutputs)]) {
    assert.match(kpi, new RegExp(`\\b${field}\\b`), `missing documented workflow field ${field}`);
  }

  for (const field of [
    'schemaVersion',
    'shadow',
    'readOnly',
    'liveMutation',
    'localArtifactOnly',
    'externalExportPerformed',
    'status',
    'repositoryId',
    'windowDays',
    'billingAccountingStatus',
    'incrementalBilledUsdCents',
    'learningLoopConsentStatus',
    'learningLoopShared',
    'policyCommitSha',
    'stageLatencySampleCount',
    'historicalProxySummary',
    'receiptId',
    'evidenceClass',
    'milestoneBucket',
    'observedAtMs',
    'consentBinding',
    'provenance',
    'billingAttribution',
    'executionReceipt',
    'gateSummary'
  ]) {
    assert.match(workflowSource, new RegExp(`\\b${field}\\b\\s*[:,]`), `missing workflow receipt field ${field}`);
    assert.match(kpi, new RegExp(`\\b${field}\\b`), `missing documented receipt field ${field}`);
  }
  assert.match(kpi, /status: "DISABLED_BY_POLICY".*not measured/s);
  assert.match(kpi, /implementation and deterministic-test evidence/);
  assert.match(kpi, /None provides live autonomy, an owner-authorized target walkthrough, or a hosted caller-local receipt/);
  assert.match(kpi, /LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED/);

  assert.equal(frontDoorState.status, 'OPEN_BLOCKED_ON_OWNER_EVIDENCE');
  assert.equal(frontDoorState.accepted, false);
  assert.deepEqual(
    frontDoorState.liveEvidenceBlockers.map(({ reason }) => reason),
    ['OWNER_AUTHORIZATION_REQUIRED', 'LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED']
  );
});
