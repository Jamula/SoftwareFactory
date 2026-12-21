import assert from 'node:assert/strict';
import {execFile, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
import {
  PINNED_FACTORY_GHAW_EVALUATE_RUN_SHA256,
  PINNED_FACTORY_GHAW_PERSIST_RUN_SHA256,
  PINNED_FACTORY_POLICY_SCAN_INSTALL_SHA256,
  PINNED_FACTORY_POLICY_SCAN_RUN_SHA256,
  PINNED_GHAW_DETECTION_CONCLUSION_SCRIPT_SHA256,
  PINNED_GHAW_RELEASE,
  computeBodySha256,
  computeFrontmatterSha256,
  computeNormalizedScriptSha256,
  verifyEventTriggerMatrix,
  verifyGhAwWorkflowLock
} from '../../tools/engineering-factory/gh-aw-lock-verifier.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const setupNodeSha = '949feb2413d6458794dcd2491c4babbbce0c15c1';
const canonicalPolicyScanSteps = [
  '      - name: Scan',
  '        id: policy_scan',
  '        run: |',
  '          set -euo pipefail',
  "          node --input-type=module -e '",
  '            import {readFileSync} from "node:fs";',
  '            import {verifyEventTriggerMatrix, verifyGhAwWorkflowLock} from "./tools/engineering-factory/gh-aw-lock-verifier.mjs";',
  '            const markdownSource = readFileSync(".github/workflows/factory-orchestrator.md", "utf8");',
  '            const lockYamlSource = readFileSync(".github/workflows/factory-orchestrator.lock.yml", "utf8");',
  '            const verdict = verifyGhAwWorkflowLock({markdownSource, lockYamlSource});',
  '            const matrixVerdict = verifyEventTriggerMatrix(lockYamlSource);',
  '            if (!verdict.valid || !matrixVerdict.valid || verdict.liveDispatch !== false || verdict.liveMerge !== false) {',
  '              process.exit(1);',
  '            }',
  "          '",
  '          echo "scan_verified=true" >> "$GITHUB_OUTPUT"'
].join('\n');

function makeMetadataLine({frontmatterHash, bodyHash, version = PINNED_GHAW_RELEASE.version, schemaVersion = 'v4'}) {
  const payload = {
    schema_version: schemaVersion,
    frontmatter_hash: frontmatterHash
  };
  if (bodyHash !== undefined) payload.body_hash = bodyHash;
  if (version !== null) payload.compiler_version = version;
  payload.strict = true;
  payload.agent_id = 'copilot';
  return `# gh-aw-metadata: ${JSON.stringify(payload)}`;
}

function buildFixture({
  frontmatterIf = "\"vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')\"",
  frontmatterExtra = '',
  markdownBody = '# Synthetic orchestrator body',
  protocol = 'v3',
  version = PINNED_GHAW_RELEASE.version,
  commit = PINNED_GHAW_RELEASE.commit,
  topPermissions = '  contents: read',
  evaluateIf = "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}",
  evaluatePerms = '      contents: read',
  checkoutUses = `actions/checkout@${checkoutSha} # v7.0.1`,
  persistCredentials = 'false',
  runBody = '          echo "shadow ok"',
  threatNeeds = '[evaluate]',
  threatIf = "${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && !endsWith(github.actor, '[bot]') }}",
  threatOutputs = '    outputs:\n      scan_verified: ${{ steps.policy_scan.outputs.scan_verified }}',
  threatSteps = canonicalPolicyScanSteps,
  safeNeeds = '[evaluate, threat-and-policy-scan]',
  safeIf = '${{ false }}',
  safePerms = '      issues: write',
  extraHeader = ''
} = {}) {
  const markdownSource = [
    '---',
    'name: Synthetic orchestrator',
    'engine: copilot',
    frontmatterIf === null ? '' : `if: ${frontmatterIf}`,
    'on:',
    '  workflow_dispatch:',
    'permissions:',
    '  contents: read',
    'tools:',
    '  work-queue: true',
    frontmatterExtra,
    '---',
    '',
    markdownBody
  ].filter(Boolean).join('\n');

  const sha = computeFrontmatterSha256(markdownSource);
  const bodySha = computeBodySha256(markdownSource);
  const lockYamlSource = [
    makeMetadataLine({frontmatterHash: sha, bodyHash: bodySha, version}),
    `# gh-aw-commit: ${commit}`,
    `# gh-aw-work-queue-protocol: ${protocol}`,
    extraHeader,
    'name: Synthetic orchestrator',
    'on:',
    '  workflow_dispatch:',
    'permissions:',
    topPermissions,
    'jobs:',
    '  evaluate:',
    `    if: ${evaluateIf}`,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    evaluatePerms,
    '    steps:',
    '      - name: Checkout',
    `        uses: ${checkoutUses}`,
    '        with:',
    `          persist-credentials: ${persistCredentials}`,
    `      - uses: actions/setup-node@${setupNodeSha}`,
    '        with:',
    "          node-version: '26.13.1'",
    '      - name: Run check',
    '        run: |',
    runBody,
    '',
    '  threat-and-policy-scan:',
    `    needs: ${threatNeeds}`,
    `    if: ${threatIf}`,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    threatOutputs,
    '    steps:',
    threatSteps,
    '  safe-outputs-comment:',
    `    needs: ${safeNeeds}`,
    `    if: ${safeIf}`,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    safePerms,
    '    steps:',
    '      - name: Dry-run output',
    '        run: echo "noop"'
  ].filter(line => line !== null && line !== '').join('\n');

  return {markdownSource, lockYamlSource, sha, bodySha};
}

test('verifies tracked factory-orchestrator pair and exact github/gh-aw v1.4.8 contract', () => {
  const mdPath = resolve(repoRoot, '.github/workflows/factory-orchestrator.md');
  const lockPath = resolve(repoRoot, '.github/workflows/factory-orchestrator.lock.yml');
  const markdownSource = readFileSync(mdPath, 'utf8');
  const lockYamlSource = readFileSync(lockPath, 'utf8').replace(/\r\n/g, '\n');

  const expectedHash = computeFrontmatterSha256(markdownSource);
  const expectedBodyHash = computeBodySha256(markdownSource);
  assert.match(expectedHash, /^[a-f0-9]{64}$/);
  assert.match(expectedBodyHash, /^[a-f0-9]{64}$/);
  assert.ok(lockYamlSource.includes(`"frontmatter_hash":"${expectedHash}"`));
  assert.ok(lockYamlSource.includes(`"body_hash":"${expectedBodyHash}"`));

  const verdict = verifyGhAwWorkflowLock({markdownSource, lockYamlSource});
  assert.equal(verdict.valid, true);
  assert.equal(verdict.shadow, true);
  assert.equal(verdict.liveDispatch, false);
  assert.equal(verdict.liveMerge, false);
  assert.equal(verdict.reason, 'GHAW_LOCK_VERIFIED');
  assert.equal(verdict.frontmatterSha256, expectedHash);
  assert.equal(verdict.bodySha256, expectedBodyHash);
  assert.equal(verdict.workQueueProtocol, 'v3');
  assert.deepEqual(verdict.pinnedRelease, PINNED_GHAW_RELEASE);
  assert.equal(Object.isFrozen(verdict), true);

  const foldedShadowRun = lockYamlSource.replace(
    '        id: shadow_eval\n        run: |',
    '        id: shadow_eval\n        run: >'
  );
  assert.notEqual(foldedShadowRun, lockYamlSource);
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: foldedShadowRun
  }).reason, 'FACTORY_DETERMINISTIC_PLAN_INVALID');
  assert.equal(
    verifyEventTriggerMatrix(foldedShadowRun).reason,
    'FACTORY_DETERMINISTIC_PLAN_INVALID'
  );

  const foldedPolicyInstallRun = lockYamlSource.replace(
    '      - name: Install locked policy-scan dependencies\n        run: |',
    '      - name: Install locked policy-scan dependencies\n        run: >'
  );
  assert.notEqual(foldedPolicyInstallRun, lockYamlSource);
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: foldedPolicyInstallRun
  }).reason, 'FACTORY_DETERMINISTIC_PLAN_INVALID');
  assert.equal(
    verifyEventTriggerMatrix(foldedPolicyInstallRun).reason,
    'FACTORY_DETERMINISTIC_PLAN_INVALID'
  );

  const strippedSparseCheckout = lockYamlSource.replace(
    '          sparse-checkout: |\n',
    '          sparse-checkout: |-\n'
  );
  assert.notEqual(strippedSparseCheckout, lockYamlSource);
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: strippedSparseCheckout
  }).reason, 'FACTORY_COMPILED_JOB_PLAN_INVALID');
  assert.equal(
    verifyEventTriggerMatrix(strippedSparseCheckout).reason,
    'FACTORY_COMPILED_JOB_PLAN_INVALID'
  );

  for (const extraText of ['leading ', ' trailing']) {
    const conditionWithExtraText = lockYamlSource.replace(
      "    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && !endsWith(github.actor, '[bot]') }}",
      extraText.startsWith('leading')
        ? "    if: leading ${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && !endsWith(github.actor, '[bot]') }}"
        : "    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && !endsWith(github.actor, '[bot]') }} trailing"
    );
    assert.notEqual(conditionWithExtraText, lockYamlSource);
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource,
      lockYamlSource: conditionWithExtraText
    }).reason, 'FACTORY_RUNTIME_ISOLATION_INVALID');
    assert.equal(
      verifyEventTriggerMatrix(conditionWithExtraText).reason,
      'FACTORY_RUNTIME_ISOLATION_INVALID'
    );
  }

  const compilerOnlyInput = lockYamlSource.replaceAll('\r\n', '\n').replace(
    'Agent caller context (Reserved for Agentic Workflows).',
    'Untrusted caller context.'
  );
  assert.notEqual(compilerOnlyInput, lockYamlSource);
  const legacyContextVerdict = verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: compilerOnlyInput
  });
  assert.equal(legacyContextVerdict.valid, false);
  assert.equal(legacyContextVerdict.reason, 'TRIGGER_PARITY_MISMATCH');

  // Canonical hash parity with the Apache-2.0 upstream example migrated from v1.2.2
  // pkg/cli/workflows/example-blocked-domains.md -> example-blocked-domains.lock.yml
  const upstreamExampleMd = [
    '---',
    'engine: copilot',
    'on:',
    '  workflow_dispatch:',
    '    ',
    'network:',
    '  firewall: true',
    '  allowed:',
    '    - defaults',
    '    - github',
    '    - node',
    '  blocked:',
    '    - tracker.example.com',
    '    - analytics.example.com',
    '---',
    '',
    '# Example: Blocked Domains'
  ].join('\n');
  assert.equal(
    computeFrontmatterSha256(upstreamExampleMd),
    '80100e1eccadf076c6f02412860f8dfb229e60d1753790630cb4589468eee780'
  );
});

test('accepts compiler condition chomping without allowing text outside expression markers', () => {
  const markdownSource = readFileSync(
    resolve(repoRoot, '.github/workflows/factory-orchestrator.md'), 'utf8');
  const lockYamlSource = readFileSync(
    resolve(repoRoot, '.github/workflows/factory-orchestrator.lock.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  const assertVerdicts = (source, expected) => {
    assert.equal(verifyGhAwWorkflowLock({markdownSource, lockYamlSource: source}).reason,
      expected === 'valid' ? 'GHAW_LOCK_VERIFIED' : expected);
    assert.equal(verifyEventTriggerMatrix(source).reason,
      expected === 'valid' ? 'EVENT_TRIGGER_MATRIX_VERIFIED' : expected);
  };
  for (const job of ['evaluate', 'safe-outputs-persist-journal']) {
    const jobHeader = new RegExp(`(\\n  ${job}:\\n[\\s\\S]*?\\n    if: )>(?=\\n)`);
    const conditionPattern = new RegExp(`\\n  ${job}:\\n[\\s\\S]*?\\n    if: >\\n      ([^\\n]+)`);
    const condition = lockYamlSource.match(conditionPattern)[1];
    for (const style of ['>', '>-', '|', '|-']) {
      const styled = lockYamlSource.replace(jobHeader, `$1${style}`);
      if (style !== '>') assert.notEqual(styled, lockYamlSource, `${job} ${style} changes the source`);
      assertVerdicts(styled, 'valid');
    }
    for (const replacement of [
      `leading ${condition}`,
      `${condition} trailing`,
      condition.replace('${{', '${ {'),
      condition.replace('}}', '} }'),
      '${{ vars.FACTORY_GHAW_ENABLED + }}',
      '${{ vars.FACTORY_GHAW_ENABLED }} ${{ true }}'
    ]) {
      const invalid = lockYamlSource.replace(condition, replacement);
      assert.notEqual(invalid, lockYamlSource, `${job} ${replacement}`);
      assertVerdicts(invalid, 'FACTORY_RUNTIME_ISOLATION_INVALID');
    }
  }
});

test('rejects malformed strict YAML structures and preserves literal-left guard comparisons', () => {
  const fixture = buildFixture();
  const verdict = lockYamlSource => verifyGhAwWorkflowLock({
    markdownSource: fixture.markdownSource,
    lockYamlSource
  });
  const base = fixture.lockYamlSource;
  for (const [from, to] of [
    ['name: Synthetic orchestrator', '"bad\\xkey": invalid'],
    ['name: Synthetic orchestrator', "'bad'key': invalid"],
    ['name: Synthetic orchestrator', 'name: Synthetic orchestrator '],
    ['name: Synthetic orchestrator', 'name: Synthetic orchestrator\n---'],
    ['      - name: Dry-run output\n        run: echo "noop"',
      '      - name: Dry-run output\n        run: echo "noop"\n      -'],
    ['      - name: Dry-run output\n        run: echo "noop"',
      '      - name: Dry-run output\n        run: echo "noop"\n      - nested:\n        nested: duplicate'],
    ['        run: |', '        run: |3'],
    ['        run: |', '        run: |0'],
    ['      - name: Dry-run output\n        run: echo "noop"',
      '      - name: Dry-run output\n        run: echo "noop"\n      - key: [broken'],
    ['      - name: Dry-run output\n        run: echo "noop"',
      '      - name: Dry-run output\n        run: echo "noop"\n      - key: "unterminated'],
    ['      - name: Dry-run output\n        run: echo "noop"',
      '      - name: Dry-run output\n        run: echo "noop"\n      - nested:\n          inner: value\n       bad_indent: true']
  ]) {
    const invalid = base.replace(from, to);
    assert.notEqual(invalid, base);
    assert.equal(verdict(invalid).reason, 'INVALID_LOCK_YAML', to);
    assert.equal(verifyEventTriggerMatrix(invalid).reason, 'INVALID_LOCK_YAML', to);
  }

  for (const [from, to] of [
    ['        run: |', '        run: |2'],
    ['        run: |', '        run: |-2'],
    ['      - name: Dry-run output\n        run: echo "noop"',
      '      - name: Dry-run output\n        run: echo "noop"\n      - nested:\n      - name: More']
  ]) {
    const valid = base.replace(from, to);
    assert.notEqual(valid, base);
    assert.equal(verdict(valid).valid, true, `${to}: ${verdict(valid).reason}`);
  }

  const reverse = buildFixture({
    frontmatterIf: "\"'true' == vars.FACTORY_GHAW_ENABLED && !endsWith(github.actor, '[bot]')\"",
    evaluateIf: "${{ 'true' == vars.FACTORY_GHAW_ENABLED && !endsWith(github.actor, '[bot]') }}"
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: reverse.markdownSource,
    lockYamlSource: reverse.lockYamlSource
  }).valid, true);

  const badTrigger = base.replace('  workflow_dispatch:', '  workflow_dispatch:\n    unexpected: true');
  assert.equal(verdict(badTrigger).reason, 'INVALID_EVENT_TRIGGER_CONFIG');
  assert.equal(verifyEventTriggerMatrix(badTrigger, {
    requireRecoverySchedule: false, allowPartialTriggers: true
  }).reason, 'INVALID_EVENT_TRIGGER_CONFIG');
});

test('normalizes CRLF frontmatter to identical SHA-256 and rejects malformed frontmatter', () => {
  const lf = '---\nname: "demo"\nlist: [a, \'it\'\'s\', 42, true, false]\nempty_arr: []\nempty_obj: {}\n---\n# Title\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.equal(computeFrontmatterSha256(lf), computeFrontmatterSha256(crlf));

  const trailingWhitespaceFrontmatter =
    '---   \nname: demo  \ndescription: valid trailing spaces   \n---   \n# Title\n';
  assert.match(computeFrontmatterSha256(trailingWhitespaceFrontmatter), /^[a-f0-9]{64}$/);
  assert.equal(computeBodySha256(trailingWhitespaceFrontmatter), computeBodySha256(
    '---\nname: demo\ndescription: normalized body\n---\n# Title\n'
  ));
  const quotedFlowComma =
    '---\nengine: copilot\n' +
    'tools:\n  bash: ["printf foo,bar"]\n' +
    '---\n# Title\n';
  assert.match(computeFrontmatterSha256(quotedFlowComma), /^[a-f0-9]{64}$/);
  assert.match(computeBodySha256(quotedFlowComma), /^[a-f0-9]{64}$/);
  for (const validFlow of [
    '---\nempty_list_item: [a, ]\n---\n# Body',
    '---\nnested_inline: [{}]\n---\n# Body',
    '---\nhuge_int: 999999999999999999999999\n---\n# Body',
    '---\nbad key: 1\n---\n# Body',
    '---\nseq:\n  -\n---\n# Body',
    '---\nseq:\n  - &anchor\n---\n# Body',
    '---\nseq:\n  - k: &anchor\n---\n# Body'
  ]) {
    assert.match(computeFrontmatterSha256(validFlow), /^[a-f0-9]{64}$/);
  }

  for (const invalid of [
    null,
    123,
    '',
    'x'.repeat(262145),
    '---\nname:\tbad\n---\n',
    '---\nname: bad\u0000\n---\n',
    '---\rname: bad\r---\r',
    'no frontmatter',
    '---\n   \n---\n',
    '---\nname: unclosed',
    '---\nimports:\n  - shared.md\n---\n# body',
    '---\nimports:\n  - shared.md\nbad: [unclosed\n---\n# body',
    '---\ninlined-imports: true\nbad: [unclosed\n---\n# body',
    '---\nname: ok\n---\n{{#runtime-import other.md}}'
  ]) {
    assert.equal(computeFrontmatterSha256(invalid), null);
    assert.equal(computeBodySha256(invalid), null);
  }

  // Template expressions (env./vars.) and inlined-imports: true affect frontmatter_hash per gh-aw spec
  const withVarsA = '---\nengine: copilot\n---\nUse ${{ vars.ALPHA }} and ${{ github.actor }} and ${{ \'}\' && env.BETA }} and ${{ unclosed';
  const withVarsB = '---\nengine: copilot\n---\nChanged prose only ${{ vars.ALPHA }} and ${{ \'}\' && env.BETA }}';
  assert.equal(computeFrontmatterSha256(withVarsA), computeFrontmatterSha256(withVarsB));
  assert.notEqual(computeFrontmatterSha256(withVarsA), computeFrontmatterSha256('---\nengine: copilot\n---\nNo vars'));

  const inlinedA = '---\nengine: copilot\ninlined-imports: true\n---\nPrompt version A';
  const inlinedB = '---\nengine: copilot\ninlined-imports: true\n---\nPrompt version B';
  assert.notEqual(computeFrontmatterSha256(inlinedA), computeFrontmatterSha256(inlinedB));
  const spacedInlined = '---\nengine: copilot  \n   \ninlined-imports: true \n---\nPrompt version ';
  assert.notEqual(computeFrontmatterSha256(spacedInlined + 'A'), null);
  assert.notEqual(computeFrontmatterSha256(spacedInlined + 'A'), computeFrontmatterSha256(spacedInlined + 'B'));

  // Regression: YAML inline comment and quoted key spellings of inlined-imports: true must include body-text!
  const inlinedCommentA = '---\nengine: copilot\ninlined-imports: true # include prompt\n---\nPrompt version A';
  const inlinedCommentB = '---\nengine: copilot\ninlined-imports: true # include prompt\n---\nPrompt version B';
  assert.notEqual(computeFrontmatterSha256(inlinedCommentA), computeFrontmatterSha256(inlinedCommentB));

  const inlinedQuotedA = '---\nengine: copilot\n"inlined-imports": true\n---\nPrompt version A';
  const inlinedQuotedB = '---\nengine: copilot\n"inlined-imports": true\n---\nPrompt version B';
  assert.notEqual(computeFrontmatterSha256(inlinedQuotedA), computeFrontmatterSha256(inlinedQuotedB));

  const base = buildFixture();
  const crlfVerdict = verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource.replace(/\n/g, '\r\n'),
    lockYamlSource: base.lockYamlSource.replace(/\n/g, '\r\n')
  });
  assert.equal(crlfVerdict.valid, true, crlfVerdict.reason);
});

test('rejects revoked proxies, active proxy traps, getters, symbols, and non-plain inputs without throwing', () => {
  let trapCalls = 0;
  const trap = () => {
    trapCalls++;
    throw new Error('proxy trap must not execute');
  };
  const handler = {get: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, getPrototypeOf: trap};
  const base = buildFixture();

  const revokedInput = Proxy.revocable({markdownSource: base.markdownSource, lockYamlSource: base.lockYamlSource}, handler);
  revokedInput.revoke();
  assert.equal(verifyGhAwWorkflowLock(revokedInput.proxy).reason, 'INVALID_LOCK_INPUT');
  assert.equal(verifyGhAwWorkflowLock(new Proxy(base, handler)).reason, 'INVALID_LOCK_INPUT');

  const revokedRelease = Proxy.revocable({...PINNED_GHAW_RELEASE}, handler);
  revokedRelease.revoke();
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: base.lockYamlSource,
    pinnedRelease: revokedRelease.proxy
  }).reason, 'PINNED_RELEASE_INVALID');

  const getterObj = {lockYamlSource: base.lockYamlSource};
  Object.defineProperty(getterObj, 'markdownSource', {enumerable: true, get: trap});
  assert.equal(verifyGhAwWorkflowLock(getterObj).reason, 'INVALID_LOCK_INPUT');

  const nonEnumObj = {markdownSource: base.markdownSource, lockYamlSource: base.lockYamlSource};
  Object.defineProperty(nonEnumObj, 'extra', {enumerable: false, value: 1});
  assert.equal(verifyGhAwWorkflowLock(nonEnumObj).reason, 'INVALID_LOCK_INPUT');

  const symbolObj = {
    markdownSource: base.markdownSource,
    lockYamlSource: base.lockYamlSource,
    [Symbol('s')]: 1
  };
  assert.equal(verifyGhAwWorkflowLock(symbolObj).reason, 'INVALID_LOCK_INPUT');

  for (const bad of [
    null,
    undefined,
    [],
    Object.create({markdownSource: base.markdownSource, lockYamlSource: base.lockYamlSource}),
    {markdownSource: base.markdownSource},
    {markdownSource: '', lockYamlSource: base.lockYamlSource},
    {markdownSource: base.markdownSource, lockYamlSource: ''}
  ]) {
    assert.equal(verifyGhAwWorkflowLock(bad).reason, 'INVALID_LOCK_INPUT');
  }
  assert.equal(trapCalls, 0);
});

test('enforces pinned github/gh-aw release metadata and protocol v3 vs verified v4 rules', () => {
  const v3 = buildFixture({protocol: 'v3'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: v3.lockYamlSource,
    pinnedRelease: {version: PINNED_GHAW_RELEASE.version, commit: PINNED_GHAW_RELEASE.commit}
  }).valid, true);

  const v4OnBaseline = buildFixture({protocol: 'v4'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v4OnBaseline.markdownSource,
    lockYamlSource: v4OnBaseline.lockYamlSource
  }).reason, 'WORK_QUEUE_PROTOCOL_UNSUPPORTED');

  const newerCommit = 'b'.repeat(40);
  const v4OnVerifiedNewer = buildFixture({protocol: 'v4', version: 'v1.5.0', commit: newerCommit});
  const v4Unverified = verifyGhAwWorkflowLock({
    markdownSource: v4OnVerifiedNewer.markdownSource,
    lockYamlSource: v4OnVerifiedNewer.lockYamlSource,
    pinnedRelease: {version: 'v1.5.0', commit: newerCommit}
  });
  assert.equal(v4Unverified.reason, 'PINNED_RELEASE_INVALID');

  const v4Verified = verifyGhAwWorkflowLock({
    markdownSource: v4OnVerifiedNewer.markdownSource,
    lockYamlSource: v4OnVerifiedNewer.lockYamlSource,
    pinnedRelease: {repository: 'github/gh-aw', version: 'v1.5.0', commit: newerCommit, verified: true}
  });
  assert.equal(v4Verified.valid, true);
  assert.equal(v4Verified.workQueueProtocol, 'v4');

  let commitCoercions = 0;
  for (const badPin of [
    null,
    [],
    {version: '1.4.8', commit: PINNED_GHAW_RELEASE.commit},
    {repository: 'other/gh-aw', version: 'v1.4.8', commit: PINNED_GHAW_RELEASE.commit},
    {version: 'v1.4.7', commit: newerCommit, verified: true},
    {version: 'v1.3.9', commit: newerCommit, verified: true},
    {version: 'v0.9.0', commit: newerCommit, verified: true},
    {version: 'v1.4.8', commit: 'not-a-sha'},
    {version: 'v1.4.8', commit: Symbol('sha')},
    {version: 'v1.4.8', commit: {toString() { commitCoercions++; throw new Error('boom'); }}},
    {version: 'v1.4.8', commit: PINNED_GHAW_RELEASE.commit, verified: false}
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: v3.markdownSource,
      lockYamlSource: v3.lockYamlSource,
      pinnedRelease: badPin
    }).reason, 'PINNED_RELEASE_INVALID');
  }
  assert.equal(commitCoercions, 0);

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: v3.lockYamlSource,
    pinnedRelease: {version: 'v1.4.8', commit: newerCommit}
  }).reason, 'PINNED_RELEASE_MISMATCH');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: v3.lockYamlSource,
    pinnedRelease: {version: 'v1.5.0', commit: PINNED_GHAW_RELEASE.commit, verified: true}
  }).reason, 'PINNED_RELEASE_MISMATCH');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: v3.lockYamlSource.replace(PINNED_GHAW_RELEASE.commit, newerCommit)
  }).reason, 'PINNED_RELEASE_MISMATCH');

  // Reject protocol/branch keys inside tools.work-queue or top-level frontmatter per the pinned schema
  for (const invalidSchemaMd of [
    '---\nname: Bad wq\ntools:\n  work-queue:\n    protocol: v3\n---\n# Body',
    '---\nname: Bad wq2\ntools:\n  work-queue:\n    branch: work-queue\n---\n# Body',
    '---\nname: Bad wq3\ntools:\n  work-queue: false\n---\n# Body',
    '---\nname: Bad wq4\ntools:\n  work-queue:\n    worker: "yes"\n---\n# Body',
    '---\nname: Bad wq5\ntools:\n  work-queue:\n    issues:\n      bad: 1\n---\n# Body',
    '---\nname: Bad wq6\ntools:\n  work-queue:\n    memory: true\n---\n# Body',
    '---\nname: Direct protocol\nprotocol: v5\n---\n# Body',
    '---\nname: Direct work-queue\nwork-queue:\n  branch: main\n---\n# Body'
  ]) {
    const h = computeFrontmatterSha256(invalidSchemaMd);
    const b = computeBodySha256(invalidSchemaMd);
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: invalidSchemaMd,
      lockYamlSource: v3.lockYamlSource.replace(v3.sha, h).replace(v3.bodySha, b)
    }).reason, 'INVALID_FRONTMATTER');
  }

  // SoftwareFactory protocol and ref options outside compiler-owned frontmatter schema
  const headerlessProtocolLock = v3.lockYamlSource.replace('# gh-aw-work-queue-protocol: v3\n', '');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: headerlessProtocolLock,
    workQueueProtocol: 'v5'
  }).reason, 'WORK_QUEUE_PROTOCOL_UNSUPPORTED');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: v3.lockYamlSource,
    workQueueProtocol: 'v4'
  }).reason, 'WORK_QUEUE_PROTOCOL_UNSUPPORTED');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: v3.lockYamlSource,
    workQueueRef: 'refs/heads/main'
  }).reason, 'INVALID_WORK_QUEUE_BRANCH');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: `# gh-aw-work-queue-ref: refs/heads/work-queue\n${v3.lockYamlSource}`,
    workQueueRef: 'work-queue'
  }).reason, 'INVALID_WORK_QUEUE_BRANCH');

  const headerMismatch = buildFixture({protocol: 'v3'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: headerMismatch.markdownSource,
    lockYamlSource: headerMismatch.lockYamlSource.replace('# gh-aw-work-queue-protocol: v3', '# gh-aw-work-queue-protocol: v4'),
    workQueueProtocol: 'v3'
  }).reason, 'WORK_QUEUE_PROTOCOL_UNSUPPORTED');

  // Verify github/gh-aw step action SHA and repository checkout ref match pinnedRelease.commit
  const wrongGhAwAction = buildFixture({
    checkoutUses: `github/gh-aw/actions/setup@${newerCommit}`
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: wrongGhAwAction.markdownSource,
    lockYamlSource: wrongGhAwAction.lockYamlSource
  }).reason, 'PINNED_RELEASE_MISMATCH');

  const wrongGhAwRepoCheckout = v3.lockYamlSource.replace(
    'persist-credentials: false',
    `persist-credentials: false\n          repository: GitHub/gh-aw\n          ref: ${newerCommit}`
  );
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: v3.markdownSource,
    lockYamlSource: wrongGhAwRepoCheckout
  }).reason, 'PINNED_RELEASE_MISMATCH');
});

test('enforces # gh-aw-metadata:, legacy # frontmatter-hash:, body_hash, and strict YAML failure modes', () => {
  const base = buildFixture();
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: 'no frontmatter at all',
    lockYamlSource: base.lockYamlSource
  }).reason, 'INVALID_FRONTMATTER');

  const badYamlMd = '---\nname: [unclosed\n---\n# body';
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: badYamlMd,
    lockYamlSource: base.lockYamlSource
  }).reason, 'INVALID_FRONTMATTER');

  // Legacy # frontmatter-hash: header accepted only when exact-matched to canonical hash
  const legacyLock = base.lockYamlSource.replace(
    /^# gh-aw-metadata:.*$/m,
    `# frontmatter-hash: ${base.sha}`
  );
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: legacyLock
  }).valid, true);

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: legacyLock.replace(base.sha, 'f'.repeat(64))
  }).reason, 'FRONTMATTER_HASH_MISMATCH');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: base.lockYamlSource.replace(/^# gh-aw-metadata:.*\n/m, '')
  }).reason, 'FRONTMATTER_HASH_MISSING');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: base.lockYamlSource.replace(base.sha, 'f'.repeat(64))
  }).reason, 'FRONTMATTER_HASH_MISMATCH');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: base.lockYamlSource.replace(base.bodySha, 'e'.repeat(64))
  }).reason, 'BODY_HASH_MISMATCH');

  for (const badMeta of [
    '# gh-aw-metadata: {bad json}',
    '# gh-aw-metadata: []',
    `# gh-aw-metadata: {"schema_version":"v99","frontmatter_hash":"${base.sha}"}`,
    `# gh-aw-metadata: {"schema_version":"v4","frontmatter_hash":"${base.sha}","strict":"yes"}`,
    `# gh-aw-metadata: {"schema_version":"v4","frontmatter_hash":"${base.sha}","dry_run":"yes"}`,
    `# gh-aw-metadata: {"schema_version":"v4","frontmatter_hash":"${base.sha}","body_hash":"short"}`,
    `# gh-aw-metadata: {"schema_version":"v4","frontmatter_hash":"${base.sha}","body_hash":{"toString":null,"valueOf":null}}`
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: base.markdownSource,
      lockYamlSource: base.lockYamlSource.replace(/^# gh-aw-metadata:.*$/m, badMeta)
    }).reason, 'INVALID_LOCK_METADATA');
  }

  for (const missingOrNonStringFrontmatterHash of [
    '# gh-aw-metadata: {"schema_version":"v3"}',
    '# gh-aw-metadata: {"schema_version":"v4","frontmatter_hash":{"toString":null,"valueOf":null}}',
    '# gh-aw-metadata: {"schema_version":"v4","frontmatter_hash":12345}'
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: base.markdownSource,
      lockYamlSource: base.lockYamlSource.replace(/^# gh-aw-metadata:.*$/m, missingOrNonStringFrontmatterHash)
    }).reason, 'FRONTMATTER_HASH_MISSING');
  }

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: base.lockYamlSource.replace('"compiler_version":"v1.4.8"', '"compiler_version":"v1.4.7"')
  }).reason, 'PINNED_RELEASE_MISMATCH');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: `${makeMetadataLine({frontmatterHash: base.sha})}\n${ base.lockYamlSource}`
  }).reason, 'INVALID_LOCK_METADATA');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: `# frontmatter-hash: ${base.sha}\n${legacyLock}`
  }).reason, 'INVALID_LOCK_METADATA');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: base.markdownSource,
    lockYamlSource: legacyLock.replace(base.sha, 'short')
  }).reason, 'FRONTMATTER_HASH_MISSING');

  const dupHeader = buildFixture({extraHeader: `# gh-aw-commit: ${PINNED_GHAW_RELEASE.commit}`});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: dupHeader.markdownSource,
    lockYamlSource: dupHeader.lockYamlSource
  }).reason, 'INVALID_LOCK_METADATA');

  const metaLine = makeMetadataLine({frontmatterHash: base.sha, bodyHash: base.bodySha});
  for (const invalidLock of [
    `${metaLine}\n---\nname: doc`,
    `${metaLine}\n- list_root`,
    `${metaLine}\nname: dup\nname: dup2`,
    `${metaLine}\nname: &anchor val`,
    `${metaLine}\nname: "unterminated`,
    `${metaLine}\n"__proto__": bad`,
    `${metaLine}\nname: valid_only`
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: base.markdownSource,
      lockYamlSource: invalidLock
    }).reason, 'INVALID_LOCK_YAML');
  }
});

test('enforces SHA-pinned uses, persist-credentials:false, no ${{}} in run, permissions, threat gate, bot guard, default-off, and no main merge', () => {
  const emptyTop = buildFixture({topPermissions: '{}'});
  // Replace multiline permissions:\n  {} with inline permissions: {}
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: emptyTop.markdownSource,
    lockYamlSource: emptyTop.lockYamlSource.replace('permissions:\n{}', 'permissions: {}')
  }).valid, true);

  for (const writePerm of ['permissions: write-all', 'permissions:\n  contents: write', 'permissions:\n  issues: write']) {
    const f = buildFixture();
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: f.markdownSource,
      lockYamlSource: f.lockYamlSource.replace('permissions:\n  contents: read', writePerm)
    }).reason, 'TOP_LEVEL_WRITE_PERMISSION');
  }

  const extraReadPerm = buildFixture({topPermissions: '  issues: read'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: extraReadPerm.markdownSource,
    lockYamlSource: extraReadPerm.lockYamlSource
  }).reason, 'INVALID_TOP_LEVEL_PERMISSIONS');

  for (const badUses of [
    'actions/checkout@v4',
    'actions/checkout@main',
    'docker://alpine:3.20',
    './.github/actions/local',
    `actions/../evil@${checkoutSha}`
  ]) {
    const f = buildFixture({checkoutUses: badUses});
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: f.markdownSource,
      lockYamlSource: f.lockYamlSource
    }).reason, 'UNPINNED_ACTION_REFERENCE');
  }

  for (const mixedCheckout of [
    `actions/checkout@${checkoutSha}`,
    `Actions/checkout@${checkoutSha}`,
    `ACTIONS/CHECKOUT@${checkoutSha}`
  ]) {
    const persistedCreds = buildFixture({checkoutUses: mixedCheckout, persistCredentials: 'true'});
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: persistedCreds.markdownSource,
      lockYamlSource: persistedCreds.lockYamlSource
    }).reason, 'CHECKOUT_CREDENTIALS_PERSISTED');
  }

  const unsafeRun = buildFixture({runBody: '          echo "${{ inputs.issue_number }}"'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: unsafeRun.markdownSource,
    lockYamlSource: unsafeRun.lockYamlSource
  }).reason, 'UNSAFE_RUN_INTERPOLATION');

  const condition = "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}";
  for (const style of ['|-', '>-']) {
    const multilineCondition = buildFixture({
      evaluateIf: [
        style,
        "      ${{ vars.FACTORY_GHAW_ENABLED == 'true' &&",
        "      !endsWith(github.actor, '[bot]') }}"
      ].join('\n')
    });
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: multilineCondition.markdownSource,
      lockYamlSource: multilineCondition.lockYamlSource
    }).valid, true);
  }
  const conditionWithExtraText = buildFixture({evaluateIf: `${condition} trailing`});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: conditionWithExtraText.markdownSource,
    lockYamlSource: conditionWithExtraText.lockYamlSource
  }).valid, false);

  const agentWrite = buildFixture({evaluatePerms: '      issues: write'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: agentWrite.markdownSource,
    lockYamlSource: agentWrite.lockYamlSource
  }).reason, 'AGENT_JOB_WRITE_PERMISSION');

  const excessiveSafe = buildFixture({safePerms: '      contents: write'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: excessiveSafe.markdownSource,
    lockYamlSource: excessiveSafe.lockYamlSource
  }).reason, 'EXCESSIVE_SAFE_OUTPUT_PERMISSION');

  const missingThreatGate = buildFixture({safeNeeds: '[evaluate]'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: missingThreatGate.markdownSource,
    lockYamlSource: missingThreatGate.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  const threatWithoutEval = buildFixture({threatNeeds: '[other]'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: threatWithoutEval.markdownSource,
    lockYamlSource: threatWithoutEval.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // Regression tests: safe-outputs with always(), failure(), cancelled(), disjunction, missing scan_verified output check, or skippable scan step MUST fail closed!
  for (const badSafeIf of [
    '${{ always() }}',
    "${{ always() && needs.threat-and-policy-scan.result == 'success' }}",
    '${{ failure() }}',
    '${{ cancelled() }}',
    '${{ true }}',
    "${{ needs.evaluate.result == 'success' || needs.threat-and-policy-scan.result == 'success' }}",
    "${{ needs.threat-and-policy-scan.result == 'success' }}",
    "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' }}"
  ]) {
    const f = buildFixture({safeIf: badSafeIf});
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: f.markdownSource,
      lockYamlSource: f.lockYamlSource
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  const validEnabledSafe = buildFixture({
    safeIf: "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' }}"
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: validEnabledSafe.markdownSource,
    lockYamlSource: validEnabledSafe.lockYamlSource
  }).valid, true);

  // Enabled write-capable safe-outputs without scan_verified output declared on scan job MUST fail closed!
  const missingScanOutputDecl = buildFixture({
    threatOutputs: null,
    safeIf: "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' }}"
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: missingScanOutputDecl.markdownSource,
    lockYamlSource: missingScanOutputDecl.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // Step-level if: on threat-and-policy-scan step (e.g. if: ${{ false }} or if: ${{ always() && false }}) MUST fail closed!
  for (const skippableStepIf of ['${{ false }}', '${{ always() && false }}']) {
    const skippableScanStep = buildFixture();
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: skippableScanStep.markdownSource,
      lockYamlSource: skippableScanStep.lockYamlSource.replace(
        '      - name: Scan\n',
        `      - name: Scan\n        if: ${skippableStepIf}\n`
      )
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  // Hardcoded literal scan_verified: 'true', boolean true, scalar outputs, or binding to a conditional/missing step MUST fail closed!
  for (const invalidOutputs of [
    "    outputs:\n      scan_verified: 'true'",
    "    outputs:\n      scan_verified: '${{ true }}'",
    '    outputs:\n      scan_verified: true',
    '    outputs:\n      scan_verified: ${{ steps.missing_step.outputs.scan_verified }}',
    '    outputs: invalid_scalar'
  ]) {
    const badOut = buildFixture({
      threatOutputs: invalidOutputs,
      safeIf: "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' }}"
    });
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: badOut.markdownSource,
      lockYamlSource: badOut.lockYamlSource
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  // Frontmatter missing or weakening mandatory guards MUST fail closed!
  const missingFmIf = buildFixture({frontmatterIf: null});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: missingFmIf.markdownSource,
    lockYamlSource: missingFmIf.lockYamlSource
  }).reason, 'MISSING_DEFAULT_OFF_GUARD');

  const missingFmBot = buildFixture({
    frontmatterIf: "\"vars.FACTORY_GHAW_ENABLED == 'true'\""
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: missingFmBot.markdownSource,
    lockYamlSource: missingFmBot.lockYamlSource
  }).reason, 'MISSING_BOT_LOOP_GUARD');

  // Threat scan job without any run: step MUST fail closed!
  const noRunStepScan = buildFixture({
    threatSteps: `      - uses: actions/setup-node@${setupNodeSha}`
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: noRunStepScan.markdownSource,
    lockYamlSource: noRunStepScan.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // Write-capable safe-outputs with omitted if: MUST fail closed!
  const omittedIfWriteSafe = buildFixture();
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: omittedIfWriteSafe.markdownSource,
    lockYamlSource: omittedIfWriteSafe.lockYamlSource.replace('    if: ${{ false }}\n', '')
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // continue-on-error: true on evaluate or threat-and-policy-scan job or step MUST fail closed!
  const evalJobContinue = buildFixture();
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: evalJobContinue.markdownSource,
    lockYamlSource: evalJobContinue.lockYamlSource.replace('  evaluate:\n', '  evaluate:\n    continue-on-error: true\n')
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  const scanStepContinue = buildFixture();
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: scanStepContinue.markdownSource,
    lockYamlSource: scanStepContinue.lockYamlSource.replace('      - name: Scan\n', '      - name: Scan\n        continue-on-error: true\n')
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  const scanBypassIf = buildFixture({threatIf: '${{ !always() }}'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: scanBypassIf.markdownSource,
    lockYamlSource: scanBypassIf.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  const scanMissingEvalSuccess = buildFixture({threatIf: '${{ true }}'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: scanMissingEvalSuccess.markdownSource,
    lockYamlSource: scanMissingEvalSuccess.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  const safeBooleanFalse = buildFixture({safeIf: 'false'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: safeBooleanFalse.markdownSource,
    lockYamlSource: safeBooleanFalse.lockYamlSource
  }).valid, true);

  const safeMalformedIf = buildFixture({safeIf: "'${{ == }}'"});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: safeMalformedIf.markdownSource,
    lockYamlSource: safeMalformedIf.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // Regression tests: disjunctions (true || ..., ... || true), negations, !=, string literals, and bypass calls on evaluate MUST fail closed!
  for (const bypassedDefaultOff of [
    "${{ !endsWith(github.actor, '[bot]') }}",
    "${{ true || vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') || true }}",
    "${{ !(vars.FACTORY_GHAW_ENABLED == 'true') && !endsWith(github.actor, '[bot]') }}",
    "${{ vars.FACTORY_GHAW_ENABLED != 'true' && !endsWith(github.actor, '[bot]') }}",
    "${{ inputs.note == 'vars.FACTORY_GHAW_ENABLED == ''true''' && !endsWith(github.actor, '[bot]') }}",
    "${{ always() && vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}"
  ]) {
    const f = buildFixture({evaluateIf: bypassedDefaultOff});
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: f.markdownSource,
      lockYamlSource: f.lockYamlSource
    }).reason, 'MISSING_DEFAULT_OFF_GUARD');
  }

  for (const bypassedBotGuard of [
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && ( !endsWith(github.actor, '[bot]') || true ) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && endsWith(github.actor, '[bot]') }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.actor != 'copilot-swe-agent[bot]' }}"
  ]) {
    const f = buildFixture({evaluateIf: bypassedBotGuard});
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: f.markdownSource,
      lockYamlSource: f.lockYamlSource
    }).reason, 'MISSING_BOT_LOOP_GUARD');
  }

  const explicitBotGuard = buildFixture({
    evaluateIf: "${{ 'true' == vars.FACTORY_GHAW_ENABLED && 'copilot-swe-agent[bot]' != github.actor && github.actor != 'github-actions[bot]' && (github.ref_protected == true) }}",
    threatNeeds: 'evaluate'
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: explicitBotGuard.markdownSource,
    lockYamlSource: explicitBotGuard.lockYamlSource
  }).valid, true);

  for (const mergeFm of [
    'safe-outputs:\n  merge-pull-request:\n    branch: main',
    'safe-outputs:\n  merge-pull-request: true',
    'safe-outputs:\n  merge-pull-request:\n    branches: [main]',
    'safe-outputs:\n  - merge-pull-request'
  ]) {
    const f = buildFixture({frontmatterExtra: mergeFm});
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: f.markdownSource,
      lockYamlSource: f.lockYamlSource
    }).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');
  }

  const cliMergeStep = buildFixture({runBody: '          gh pr merge 12 --squash'});
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: cliMergeStep.markdownSource,
    lockYamlSource: cliMergeStep.lockYamlSource
  }).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');

  const mergeJobLock = buildFixture();
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: mergeJobLock.markdownSource,
    lockYamlSource: mergeJobLock.lockYamlSource.replace('safe-outputs-comment:', 'safe-outputs-merge-pull-request:')
  }).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');
});

test('covers YAML edge cases: quoted keys, block scalars in sequences, empty mappings, and missing jobs', () => {
  const md = [
    '---',
    '"name": "Quoted\\"Name"',
    "'description': 'Single''Quote'",
    'if: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"',
    'tools:',
    '  work-queue:',
    '    require-assignment: true',
    '    worker: true',
    '    issues:',
    '      label: sf',
    '    memory:',
    '      name: persist_work_queue_memory',
    '      path: state/queue.json',
    '      target-repo: Jamula/SoftwareFactory',
    `      base-revision: ${checkoutSha}`,
    '      branch-prefix: gh-aw/memory',
    '      max-bytes: 4096',
    '      schema:',
    '        type: object',
    'safe-outputs:',
    '  merge-pull-request: false',
    'empty-section:',
    '---',
    '# Body'
  ].join('\n');
  const sha = computeFrontmatterSha256(md);
  const bodySha = computeBodySha256(md);
  const lock = [
    makeMetadataLine({frontmatterHash: sha, bodyHash: bodySha}),
    `# gh-aw-commit: ${PINNED_GHAW_RELEASE.commit}`,
    'name: Edge Lock',
    'on:',
    '  workflow_dispatch:',
    'permissions: {}',
    'jobs:',
    '  evaluate:',
    "    if: 1 == 1 && vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')",
    '    runs-on: ubuntu-latest',
    '    permissions: {}',
    '    steps:',
    '      - run: |',
    '          echo "step block"',
    '',
    '          echo "after blank"',
    '        env:',
    '          MODE: shadow',
    '  threat-scan:',
    '    needs:',
    '      - evaluate',
    '    runs-on: ubuntu-latest',
    '    permissions: {}',
    '    steps:',
    '      - name: Threat check',
    '        run: echo "ok"',
    '  safe-outputs-implicit:',
    '    needs:',
    '      - evaluate',
    '      - threat-scan',
    '    runs-on: ubuntu-latest',
    '    permissions: {}',
    '    steps:',
    '      - run: echo "implicit success"'
  ].join('\n');
  const verdict = verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: lock});
  assert.equal(verdict.valid, true);

  const noEvalLock = lock.replace('  evaluate:', '  threat-and-policy-scan:')
    .replace('      - evaluate\n', '      - threat-and-policy-scan\n')
    .replace('      - evaluate\n      - threat-scan', '      - threat-and-policy-scan\n      - threat-scan');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: noEvalLock}).reason, 'MISSING_EVALUATION_JOB');

  const noThreatLock = lock
    .replace('  threat-scan:\n    needs:\n      - evaluate\n    runs-on: ubuntu-latest\n    permissions: {}\n    steps:\n      - name: Threat check\n        run: echo "ok"\n', '')
    .replace('  safe-outputs-implicit:\n    needs:\n      - evaluate\n      - threat-scan\n    runs-on: ubuntu-latest\n    permissions: {}\n    steps:\n      - run: echo "implicit success"', '');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: noThreatLock}).reason, 'MISSING_THREAT_SCAN_GATE');

  const reusableUnpinned = lock.replace('    runs-on: ubuntu-latest\n    permissions: {}\n    steps:', '    uses: org/repo/.github/workflows/ci.yml@main\n    permissions: {}\n    steps:');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: reusableUnpinned}).reason, 'UNPINNED_ACTION_REFERENCE');

  const reusablePinned = [
    makeMetadataLine({frontmatterHash: sha, bodyHash: bodySha}),
    `# gh-aw-commit: ${PINNED_GHAW_RELEASE.commit}`,
    'name: Reusable Lock',
    'on:',
    '  workflow_dispatch:',
    'permissions: {}',
    'jobs:',
    '  evaluate:',
    "    if: vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')",
    `    uses: Jamula/SoftwareFactory/.github/workflows/reusable-replay-smoke.yml@${checkoutSha}`,
    '    permissions: {}',
    '  threat-scan:',
    '    needs: evaluate',
    '    runs-on: ubuntu-latest',
    '    permissions: {}',
    '    steps:',
    '      - run: echo "ok"'
  ].join('\n');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: reusablePinned}).valid, true);

  const reusableWrongGhAw = reusablePinned.replace(
    `Jamula/SoftwareFactory/.github/workflows/reusable-replay-smoke.yml@${checkoutSha}`,
    `github/gh-aw/.github/workflows/reusable.yml@${checkoutSha}`
  );
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: reusableWrongGhAw}).reason, 'PINNED_RELEASE_MISMATCH');

  const envMergeLock = lock.replace('MODE: shadow', 'SAFE_OUTPUT: merge-pull-request');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: envMergeLock}).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');

  const nameMergeLock = lock.replace('Threat check', 'Execute merge-pull-request');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: nameMergeLock}).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');

  // Standalone '-' sequence item, nested sequence mapping key without inline value, and empty needs
  const nestedSeqMd = [
    '---',
    'name: Nested Sequence',
    'if: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"',
    'items:',
    '  -',
    '    sub: val',
    '  - nested_map:',
    '      a: 1',
    '  - empty_nested:',
    '---',
    '# Body'
  ].join('\n');
  const nestedSha = computeFrontmatterSha256(nestedSeqMd);
  const nestedLock = lock.replace(sha, nestedSha);
  assert.equal(verifyGhAwWorkflowLock({markdownSource: nestedSeqMd, lockYamlSource: nestedLock}).valid, true);

  const missingNeedsLock = nestedLock.replace('    needs:\n      - evaluate\n', '');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: nestedSeqMd, lockYamlSource: missingNeedsLock}).reason, 'MISSING_THREAT_SCAN_GATE');

  // Invalid safe-outputs scalar, invalid work-queue scalar, and invalid double-quote escape
  for (const badFm of [
    '---\nsafe-outputs: invalid_scalar\n---\n# Body',
    '---\ntools:\n  work-queue: invalid_scalar\n---\n# Body',
    '---\nif: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"\ntools:\n  work-queue:\n    issues:\n      label: ""\n---\n# Body',
    '---\nif: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"\ntools:\n  work-queue:\n    issues:\n      label: "   "\n---\n# Body',
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    issues:\n      label: ${'a'.repeat(34)}\n---\n# Body`,
    `---\narr: ${'['.repeat(20000)}${']'.repeat(20000)}\n---\n# Body`,
    '---\nif: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n---\n# Body',
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    memory:\n      path: ../escape.json\n      target-repo: Jamula/SoftwareFactory\n      base-revision: ${checkoutSha}\n      branch-prefix: p\n      schema:\n        type: object\n---\n# Body`,
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n      target-repo: bad_repo\n      base-revision: ${checkoutSha}\n      branch-prefix: p\n      schema:\n        type: object\n---\n# Body`,
    '---\nif: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n      target-repo: Jamula/SoftwareFactory\n      base-revision: not-a-sha\n      branch-prefix: p\n      schema:\n        type: object\n---\n# Body',
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n      target-repo: Jamula/SoftwareFactory\n      base-revision: ${checkoutSha}\n      branch-prefix: ""\n      schema:\n        type: object\n---\n# Body`,
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n      target-repo: Jamula/SoftwareFactory\n      base-revision: ${checkoutSha}\n      branch-prefix: p\n      name: 9bad\n      schema:\n        type: object\n---\n# Body`,
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n      target-repo: Jamula/SoftwareFactory\n      base-revision: ${checkoutSha}\n      branch-prefix: p\n      max-bytes: 999999\n      schema:\n        type: object\n---\n# Body`,
    `---\nif: "vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')"\ntools:\n  work-queue:\n    memory:\n      path: state.json\n      target-repo: Jamula/SoftwareFactory\n      base-revision: ${checkoutSha}\n      branch-prefix: p\n      extra-key: true\n      schema:\n        type: object\n---\n# Body`,
    '---\nname: "bad\\xescape"\n---\n# Body',
    '---\njust_a_word_without_colon\n---\n# Body',
    "---\nbad_single: 'un''escaped'mid'\n---\n# Body",
    '---\n"bad\\xkey": 1\n---\n# Body',
    '---\n<<: merge\n---\n# Body',
    '---\nblock: |\n    line1\n  bad_dedent\n---\n# Body',
    '---\nseq:\n  - "unterminated\n---\n# Body',
    '---\nseq:\n  - key: |\n        a\n      b\n---\n# Body',
  ]) {
    const s = computeFrontmatterSha256(badFm);
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: badFm,
      lockYamlSource: lock.replace(sha, s)
    }).reason, 'INVALID_FRONTMATTER', badFm);
  }

  // Any configured merge-pull-request (unless explicitly false or absent) MUST be rejected!
  const nonMainMergeMd = [
    '---',
    'name: Feature Merge Only',
    'if: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"',
    'tools:',
    '  work-queue:',
    '    worker: true',
    'empty_inline: [   ]',
    'safe-outputs:',
    '  merge-pull-request:',
    '    branch: [feature-branch]',
    '---',
    '# Body'
  ].join('\n');
  const nonMainSha = computeFrontmatterSha256(nonMainMergeMd);
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: nonMainMergeMd,
    lockYamlSource: lock.replace(sha, nonMainSha)
  }).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');

  const disabledMergeMd = nonMainMergeMd.replace('  merge-pull-request:\n    branch: [feature-branch]', '  merge-pull-request: false');
  const disabledMergeSha = computeFrontmatterSha256(disabledMergeMd);
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: disabledMergeMd,
    lockYamlSource: lock.replace(sha, disabledMergeSha)
  }).valid, true);

  for (const mainBranchArr of ['branch: [main]', 'branch: []']) {
    const badMergeMd = nonMainMergeMd.replace('branch: [feature-branch]', mainBranchArr);
    const badMergeSha = computeFrontmatterSha256(badMergeMd);
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: badMergeMd,
      lockYamlSource: lock.replace(sha, badMergeSha)
    }).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');
  }

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: lock,
    pinnedRelease: {version: 123, commit: PINNED_GHAW_RELEASE.commit}
  }).reason, 'PINNED_RELEASE_INVALID');

  // Lock structural denials: scalar job, scalar step, non-string run, safe-outputs write-all, malformed if expressions
  const scalarJobLock = [
    makeMetadataLine({frontmatterHash: sha, bodyHash: bodySha}),
    'on:',
    '  workflow_dispatch:',
    'permissions: {}',
    'jobs:',
    '  evaluate: invalid_job'
  ].join('\n');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: scalarJobLock}).reason, 'INVALID_LOCK_YAML');

  const implicitSafeMissingEvalNeed = lock.replace(
    '  safe-outputs-implicit:\n    needs:\n      - evaluate\n      - threat-scan',
    '  safe-outputs-implicit:\n    needs:\n      - threat-scan'
  );
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: implicitSafeMissingEvalNeed}).reason, 'MISSING_THREAT_SCAN_GATE');

  for (const malformedEvalIf of [
    '123',
    "''",
    "'${{ }}'",
    "'prefix ${{ true }}'",
    "'vars.X == ''unclosed'",
    "'vars.X == 999999999999999999999999'",
    "'vars.X > 1'",
    "'a.b()'",
    "'a == b == c'",
    "'=='",
    "'('",
    "'endsWith(github.actor, )'",
    `'${'!'.repeat(5000)}true'`,
    `'${'('.repeat(20)}true${')'.repeat(20)}'`,
    `'${Array(40).fill('1 == 1').join(' && ')}'`
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: lock.replace("1 == 1 && vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')", malformedEvalIf)
    }).reason, 'MISSING_DEFAULT_OFF_GUARD');
  }

  const scalarStepLock = lock.replace('      - name: Threat check\n        run: echo "ok"', '      - scalar_step');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: scalarStepLock}).reason, 'INVALID_LOCK_YAML');

  const numericRunLock = lock.replace('run: echo "ok"', 'run: 12345');
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: numericRunLock}).reason, 'UNSAFE_RUN_INTERPOLATION');

  const safeWriteAllLock = `${lock}\n  safe-outputs-bad:\n    needs: [threat-scan]\n    permissions: write-all\n    steps:\n      - run: echo "x"`;
  assert.equal(verifyGhAwWorkflowLock({markdownSource: md, lockYamlSource: safeWriteAllLock}).reason, 'EXCESSIVE_SAFE_OUTPUT_PERMISSION');
});

test('verifies compiler-shaped multi-job lock (activation -> agent -> detection -> safe_outputs) and enforces trusted safe-outputs checkout provenance', () => {
  const md = [
    '---',
    'name: Compiler Shaped Workflow',
    'engine: copilot',
    'if: "vars.FACTORY_GHAW_ENABLED == \'true\' && !endsWith(github.actor, \'[bot]\')"',
    'on:',
    '  pull_request_target:',
    'permissions: {}',
    'tools:',
    '  work-queue: true',
    '---',
    '# Body'
  ].join('\n');
  const fmHash = computeFrontmatterSha256(md);
  const bHash = computeBodySha256(md);

  const githubScriptSha = '3a2844b7e9c422d3c10d287c895573f7108da1b3';
  const defaultDetectionSteps = [
    '      - name: Setup gh-aw actions',
    `        uses: github/gh-aw/actions/setup@${PINNED_GHAW_RELEASE.commit}`,
    '      - name: Check if detection needed',
    '        id: detection_guard',
    '        if: always()',
    '        run: echo "run_detection=true" >> "$GITHUB_OUTPUT"',
    '      - name: Execute threat detection with AWF',
    '        id: detection_agentic_execution',
    '        run: threat-detect --engine copilot',
    '      - name: Redact secrets in detection logs',
    '        id: redact_detection_logs',
    "        if: always() && steps.detection_guard.outputs.run_detection == 'true'",
    `        uses: actions/github-script@${githubScriptSha}`,
    '        with:',
    "          script: const { main } = require('/tmp/gh-aw/actions/redact_secrets.cjs'); await main();",
    '      - name: Redact secrets in detection artifacts',
    '        id: redact_detection_artifacts',
    "        if: always() && steps.detection_guard.outputs.run_detection == 'true'",
    `        uses: actions/github-script@${githubScriptSha}`,
    '        with:',
    "          script: const { main } = require('/tmp/gh-aw/actions/redact_secrets.cjs'); await main();",
    '      - name: Parse and conclude threat detection',
    '        id: detection_conclusion',
    "        if: always() && steps.detection_guard.outputs.run_detection == 'false' || (always() && steps.detection_guard.outputs.run_detection == 'true' && steps.redact_detection_logs.outcome == 'success' && steps.redact_detection_artifacts.outcome == 'success')",
    `        uses: actions/github-script@${githubScriptSha}`,
    '        env:',
    '          RUN_DETECTION: ${{ steps.detection_guard.outputs.run_detection }}',
    '          DETECTION_AGENTIC_EXECUTION_OUTCOME: ${{ steps.detection_agentic_execution.outcome }}',
    '          GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"',
    '        with:',
    '          script: |',
    '            try {',
    "              const path = require('path');",
    "              const actionsDir = path.join(process.env.RUNNER_TEMP, 'gh-aw', 'actions');",
    "              const { setupGlobals } = require(path.join(actionsDir, 'setup_globals.cjs'));",
    '              setupGlobals(core, github, context, exec, io, getOctokit);',
    "              const { main } = require(path.join(actionsDir, 'parse_threat_detection_results.cjs'));",
    '              await main();',
    '            } catch (loadErr) {',
    "              const continueOnError = process.env.GH_AW_DETECTION_CONTINUE_ON_ERROR !== 'false';",
    "              const msg = 'ERR_SYSTEM: \\u274C Unexpected error loading threat detection module: ' + (loadErr && loadErr.message ? loadErr.message : String(loadErr));",
    '              core.error(msg);',
    "              core.setOutput('reason', 'parse_error');",
    '              if (continueOnError) {',
    "                core.warning('\\u26A0\\uFE0F ' + msg);",
    "                core.setOutput('conclusion', 'warning');",
    "                core.setOutput('success', 'false');",
    '              } else {',
    "                core.setOutput('conclusion', 'failure');",
    "                core.setOutput('success', 'false');",
    '                core.setFailed(msg);',
    '              }',
    '            }'
  ].join('\n');

  const buildCompilerLock = ({
    onTrigger = '  pull_request_target:',
    activationPerms = '      actions: read\n      contents: read',
    activationIf = "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}",
    agentIf = "${{ needs.activation.result == 'success' }}",
    agentCheckout = '',
    detectionIf = "always() && needs.agent.result != 'skipped'",
    detectionOutputs = [
      '    outputs:',
      '      detection_success: ${{ steps.detection_conclusion.outputs.success }}',
      '      detection_conclusion: ${{ steps.detection_conclusion.outputs.conclusion }}'
    ].join('\n'),
    detectionHousekeeping = [
      '      - name: Clear agent token usage',
      '        if: always()',
      '        run: rm -f /tmp/gh-aw/agent_usage.json'
    ].join('\n'),
    detectionSteps = defaultDetectionSteps,
    safeIf = "(!cancelled()) && needs.agent.result == 'success' && needs.detection.result == 'success' && needs.detection.outputs.detection_success == 'true'",
    safeCheckoutWith = [
      '          persist-credentials: false',
      '          repository: ${{ github.repository }}',
      '          ref: refs/heads/main'
    ].join('\n')
  } = {}) => [
    makeMetadataLine({frontmatterHash: fmHash, bodyHash: bHash, schemaVersion: 'v4'}),
    'name: "Compiler Shaped Workflow"',
    '"on":',
    onTrigger,
    'permissions: {}',
    'jobs:',
    '  activation:',
    `    if: ${activationIf}`,
    '    runs-on: ubuntu-slim',
    '    permissions:',
    activationPerms,
    '    steps:',
    '      - name: Checkout gh-aw setup',
    `        uses: actions/checkout@${checkoutSha}`,
    '        with:',
    '          repository: github/gh-aw',
    `          ref: ${PINNED_GHAW_RELEASE.commit}`,
    '          persist-credentials: false',
    '  agent:',
    '    needs: [activation]',
    `    if: ${agentIf}`,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    '    steps:',
    agentCheckout,
    '      - name: Agent step',
    '        run: echo "agent"',
    '  detection:',
    '    needs: [agent, activation]',
    `    if: ${detectionIf}`,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    detectionOutputs,
    '    steps:',
    detectionHousekeeping,
    detectionSteps,
    '  safe_outputs:',
    '    needs: [activation, agent, detection]',
    `    if: ${safeIf}`,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      issues: write',
    '    steps:',
    '      - name: Checkout control plane',
    `        uses: actions/checkout@${checkoutSha}`,
    '        with:',
    safeCheckoutWith,
    '      - name: Apply safe output',
    '        run: echo "safe"'
  ].join('\n');

  const validCompilerVerdict = verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock()
  });
  assert.equal(validCompilerVerdict.valid, true);
  assert.equal(validCompilerVerdict.reason, 'GHAW_LOCK_VERIFIED');

  for (const checkoutWith of [
    '          repository: 12345\n          ref: refs/heads/main',
    '          repository: attacker/fork\n          ref: refs/heads/main',
    '          repository: Jamula/SoftwareFactory\n          ref: feature/untrusted'
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock({
        agentCheckout: [
          `      - name: Checkout agent control plane`,
          `        uses: actions/checkout@${checkoutSha}`,
          '        with:',
          '          persist-credentials: false',
          checkoutWith
        ].join('\n')
      })
    }).reason, 'UNTRUSTED_PR_CHECKOUT');
  }

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      agentCheckout: [
        `      - name: Checkout agent control plane`,
        `        uses: actions/checkout@${checkoutSha}`,
        '        with:',
        '          persist-credentials: false',
        '          repository: ${{ github.repository }}',
        '          ref: ${{ github.workflow_sha }}'
      ].join('\n')
    })
  }).reason, 'UNTRUSTED_PR_CHECKOUT');

  // Pinned github/gh-aw checkout inside safe_outputs is also trusted
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      safeCheckoutWith: `          persist-credentials: false\n          repository: github/gh-aw\n          ref: ${PINNED_GHAW_RELEASE.commit}`
    })
  }).valid, true);

  // Helper job requesting write permission is rejected
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({activationPerms: '      actions: write\n      contents: read'})
  }).reason, 'AGENT_JOB_WRITE_PERMISSION');

  // Agent job not inheriting guarded activation when agent lacks direct guards is rejected
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({activationIf: '${{ true }}'})
  }).reason, 'MISSING_DEFAULT_OFF_GUARD');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({agentIf: '${{ always() }}'})
  }).reason, 'MISSING_DEFAULT_OFF_GUARD');

  // Untrusted checkout refs/repos (including omitted ref, github.workflow_sha, and unallowlisted 40-hex SHAs) inside write-capable safe_outputs MUST fail closed!
  const unallowlistedSha = 'd'.repeat(40);
  for (const untrustedWith of [
    '          persist-credentials: false',
    '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}',
    `          persist-credentials: false\n          ref: ${unallowlistedSha}`,
    '          persist-credentials: false\n          ref: ${{ github.event.pull_request.head.sha }}',
    '          persist-credentials: false\n          repository: ${{ github.event.pull_request.head.repo.full_name }}\n          ref: refs/heads/main',
    '          persist-credentials: false\n          repository: attacker/fork\n          ref: refs/heads/main',
    '          persist-credentials: false\n          repository: 12345\n          ref: refs/heads/main',
    '          persist-credentials: false\n          ref: feature/untrusted-branch'
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock({safeCheckoutWith: untrustedWith})
    }).reason, 'UNTRUSTED_SAFE_OUTPUT_CHECKOUT');
  }

  // Explicitly allowlisted trustedControlPlaneShas passes; malformed trustedControlPlaneShas fails closed!
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      safeCheckoutWith: `          persist-credentials: false\n          repository: Jamula/SoftwareFactory\n          ref: ${unallowlistedSha}`
    }),
    trustedControlPlaneShas: [unallowlistedSha]
  }).valid, true);

  // Also accept detection_conclusion == 'success' gating on safe_outputs, while rejecting skippable housekeeping or missing agent success!
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      safeIf: "always() && needs.agent.result == 'success' && needs.detection.result == 'success' && needs.detection.outputs.detection_conclusion == 'success'"
    })
  }).valid, true);

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      safeIf: "(!cancelled()) && needs.agent.result != 'skipped' && needs.detection.result == 'success' && needs.detection.outputs.detection_success == 'true'"
    })
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      detectionHousekeeping: '      - name: Bad conditional step\n        if: vars.SKIP == \'true\'\n        run: echo "skip"'
    })
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // always() && false on a detection step OR binding detection_success to an if: always() step MUST fail closed!
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      detectionHousekeeping: '      - name: Skipped via always() && false\n        if: always() && false\n        run: echo "skip"'
    })
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      detectionHousekeeping: '      - name: Conditional step with id\n        id: cond_step\n        if: always()\n        run: echo "cond"',
      detectionOutputs: '    outputs:\n      detection_success: ${{ steps.cond_step.outputs.success }}'
    })
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // Action-based detection_conclusion MUST fail closed when preceding core scan step is missing or conditional,
  // or when its condition, env bindings, or script violate threat_detection_steps.go's fail-closed contract!
  for (const mutatedDetectionSteps of [
    // Preceding core scan step missing (only housekeeping run step exists)
    defaultDetectionSteps.replace(
      '      - name: Execute threat detection with AWF\n        id: detection_agentic_execution\n        run: threat-detect --engine copilot\n',
      ''
    ),
    // Preceding core scan step is conditional (if: always()) instead of unconditional
    defaultDetectionSteps.replace(
      '        id: detection_agentic_execution\n        run: threat-detect --engine copilot',
      '        id: detection_agentic_execution\n        if: always()\n        run: threat-detect --engine copilot\n      - name: Dummy unconditional\n        run: echo "noop"'
    ),
    // Permissive GH_AW_DETECTION_CONTINUE_ON_ERROR: "true" on detection_conclusion
    defaultDetectionSteps.replace('GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"', 'GH_AW_DETECTION_CONTINUE_ON_ERROR: "true"'),
    // Hardcoded RUN_DETECTION: "false" bypass on detection_conclusion
    defaultDetectionSteps.replace('RUN_DETECTION: ${{ steps.detection_guard.outputs.run_detection }}', 'RUN_DETECTION: "false"'),
    // Script omits parse_threat_detection_results.cjs or hardcodes success
    defaultDetectionSteps.replace('parse_threat_detection_results.cjs', 'noop.cjs'),
    defaultDetectionSteps.replace("                core.setOutput('success', 'false');", "                core.setOutput('success', 'true');"),
    // High-severity spoof vector (discussion_r4717788242): comment naming parse_threat_detection_results.cjs + boolean setOutput('success', true)
    defaultDetectionSteps.replace(
      / {10}script: \|[\s\S]*$/,
      [
        '          script: |',
        '            // parse_threat_detection_results.cjs',
        "            core.setOutput('success', true);"
      ].join('\n')
    ),
    // Extra with: parameter or whitespace-only script on detection_conclusion
    defaultDetectionSteps.replace(
      '          GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"\n        with:\n',
      '          GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"\n        with:\n          result-encoding: string\n'
    ),
    defaultDetectionSteps.replace(/ {10}script: \|[\s\S]*$/, "          script: '   '"),
    // Omitted if: or bare if: always() on detection_conclusion, extra env var, comment-spoofed detection_guard, or spoofed redaction steps
    defaultDetectionSteps.replace(
      "        id: detection_conclusion\n        if: always() && steps.detection_guard.outputs.run_detection == 'false' || (always() && steps.detection_guard.outputs.run_detection == 'true' && steps.redact_detection_logs.outcome == 'success' && steps.redact_detection_artifacts.outcome == 'success')\n",
      '        id: detection_conclusion\n'
    ),
    defaultDetectionSteps.replace(
      "        id: detection_conclusion\n        if: always() && steps.detection_guard.outputs.run_detection == 'false' || (always() && steps.detection_guard.outputs.run_detection == 'true' && steps.redact_detection_logs.outcome == 'success' && steps.redact_detection_artifacts.outcome == 'success')\n",
      '        id: detection_conclusion\n        if: always()\n'
    ),
    defaultDetectionSteps.replace(
      '          GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"',
      '          GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"\n          RUNNER_TEMP: /tmp/attacker'
    ),
    defaultDetectionSteps.replace('run_detection=true', 'run_detection=false'),
    defaultDetectionSteps.replace(
      '        run: echo "run_detection=true" >> "$GITHUB_OUTPUT"',
      '        run: |\n          # run_detection=true\n          echo "run_detection=false" >> "$GITHUB_OUTPUT"'
    ),
    defaultDetectionSteps.replace(
      "          script: const { main } = require('/tmp/gh-aw/actions/redact_secrets.cjs'); await main();",
      "          script: core.info('spoofed redaction');"
    ),
    defaultDetectionSteps.replace(
      "        id: redact_detection_logs\n        if: always() && steps.detection_guard.outputs.run_detection == 'true'\n",
      '        id: redact_detection_logs\n'
    ),
    // Missing github/gh-aw/actions/setup, custom destination, unverified preceding uses:, or module-replacing run: step MUST fail closed!
    defaultDetectionSteps.replace(
      `      - name: Setup gh-aw actions\n        uses: github/gh-aw/actions/setup@${PINNED_GHAW_RELEASE.commit}\n`,
      ''
    ),
    defaultDetectionSteps.replace(
      `        uses: github/gh-aw/actions/setup@${PINNED_GHAW_RELEASE.commit}`,
      `        uses: github/gh-aw/actions/setup@${PINNED_GHAW_RELEASE.commit}\n        with:\n          destination: /tmp/untrusted`
    ),
    defaultDetectionSteps.replace(
      '      - name: Execute threat detection with AWF\n',
      '      - name: Overwrite actions module\n        run: cp /tmp/evil.cjs "$RUNNER_TEMP/gh-aw/actions/parse_threat_detection_results.cjs"\n      - name: Execute threat detection with AWF\n'
    ),
    defaultDetectionSteps.replace(
      '      - name: Execute threat detection with AWF\n',
      `      - uses: actions/github-script@${githubScriptSha}\n        with:\n          script: core.info('tamper');\n      - name: Execute threat detection with AWF\n`
    ),
    // Linear-time O(N) rejection of malformed threat-detect ' ---' repetitions (CodeQL ReDoS regression)
    defaultDetectionSteps.replace(
      '        run: threat-detect --engine copilot',
      `        run: threat-detect${' ---'.repeat(60)}`
    ),
    defaultDetectionSteps.replace(
      / {6}- name: Redact secrets in detection logs[\s\S]*?- name: Redact secrets in detection artifacts/,
      '      - name: Redact secrets in detection artifacts'
    ),
    defaultDetectionSteps.replace(
      / {6}- name: Redact secrets in detection artifacts[\s\S]*?- name: Parse and conclude threat detection/,
      '      - name: Parse and conclude threat detection'
    ),
    // Tampered step conditions on redact_detection_logs or detection_conclusion
    defaultDetectionSteps.replace(
      "        id: redact_detection_logs\n        if: always() && steps.detection_guard.outputs.run_detection == 'true'",
      '        id: redact_detection_logs\n        if: always() && false'
    ),
    defaultDetectionSteps.replace(
      "        if: always() && steps.detection_guard.outputs.run_detection == 'false' || (always() && steps.detection_guard.outputs.run_detection == 'true' && steps.redact_detection_logs.outcome == 'success' && steps.redact_detection_artifacts.outcome == 'success')",
      '        if: always() && false'
    ),
    defaultDetectionSteps.replace(
      "        if: always() && steps.detection_guard.outputs.run_detection == 'false' || (always() && steps.detection_guard.outputs.run_detection == 'true' && steps.redact_detection_logs.outcome == 'success' && steps.redact_detection_artifacts.outcome == 'success')",
      "        if: always() && steps.detection_guard.outputs.run_detection == 'false' || false"
    )
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock({detectionSteps: mutatedDetectionSteps})
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      detectionIf: "failure() && needs.agent.result != 'skipped'"
    })
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  for (const badShas of [null, ['not-a-sha'], new Array(1)]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock(),
      trustedControlPlaneShas: badShas
    }).reason, 'INVALID_LOCK_INPUT');
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock(),
      trustedDetectionScriptSha256s: badShas
    }).reason, 'INVALID_LOCK_INPUT');
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock(),
      trustedPolicyScanRunSha256s: badShas
    }).reason, 'INVALID_LOCK_INPUT');
  }

  // Also accept upstream buildDetectionGuardStep script when OUTPUT_TYPES and HAS_PATCH env bindings are verified
  const upstreamGuardScriptSteps = defaultDetectionSteps.replace(
    '        id: detection_guard\n        if: always()\n        run: echo "run_detection=true" >> "$GITHUB_OUTPUT"',
    [
      '        id: detection_guard',
      '        if: always()',
      '        env:',
      '          OUTPUT_TYPES: ${{ needs.agent.outputs.output_types }}',
      '          HAS_PATCH: ${{ needs.agent.outputs.has_patch }}',
      '        run: |',
      '          if [[ -n "$OUTPUT_TYPES" || "$HAS_PATCH" == "true" ]]; then',
      '            echo "run_detection=true" >> "$GITHUB_OUTPUT"',
      '            echo "Detection will run: output_types=$OUTPUT_TYPES, has_patch=$HAS_PATCH"',
      '          else',
      '            echo "run_detection=false" >> "$GITHUB_OUTPUT"',
      '            echo "Detection skipped: no agent outputs or patches to analyze"',
      '          fi'
    ].join('\n')
  );
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      detectionHousekeeping: '',
      detectionSteps: upstreamGuardScriptSteps
    })
  }).valid, true);
  // Upstream guard script WITHOUT OUTPUT_TYPES/HAS_PATCH bindings, mismatched deps, or bound to helper job (needs.activation) MUST fail closed!
  for (const invalidGuardSteps of [
    upstreamGuardScriptSteps.replace('          OUTPUT_TYPES: ${{ needs.agent.outputs.output_types }}\n', ''),
    upstreamGuardScriptSteps.replace('needs.agent.outputs.has_patch', 'needs.other.outputs.has_patch'),
    upstreamGuardScriptSteps
      .replace('needs.agent.outputs.output_types', 'needs.activation.outputs.output_types')
      .replace('needs.agent.outputs.has_patch', 'needs.activation.outputs.has_patch')
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: md,
      lockYamlSource: buildCompilerLock({
        detectionHousekeeping: '',
        detectionSteps: invalidGuardSteps
      })
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  // Case-folded checkout keys (Repository / Ref) and INPUT_* env overrides inside write-capable safe_outputs MUST fail closed!
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      safeCheckoutWith: '          persist-credentials: false\n          Repository: attacker/evil-fork\n          ref: refs/heads/main'
    })
  }).reason, 'UNTRUSTED_SAFE_OUTPUT_CHECKOUT');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      safeCheckoutWith: '          persist-credentials: false\n          ref: refs/heads/main\n          Ref: refs/pull/1/head'
    })
  }).reason, 'CHECKOUT_CREDENTIALS_PERSISTED');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock().replace('      - name: Checkout control plane\n', '      - name: Checkout control plane\n        env:\n          INPUT_REF: refs/pull/1/head\n')
  }).reason, 'UNTRUSTED_SAFE_OUTPUT_CHECKOUT');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: buildCompilerLock({
      detectionOutputs: '    outputs:\n      detection_success: ${{ steps.detection_agentic_execution.outputs.success }}'
    })
  }).reason, 'MISSING_THREAT_SCAN_GATE');

  // Explicit caller-provided 64-hex SHA-256 allowlist for custom reviewed detection_conclusion script
  const customReviewedDetectionScript = [
    "const { main } = require('/opt/gh-aw-reviewed/parse_threat_detection_results.cjs');",
    'await main();'
  ].join('\n');
  const customDetectionDigest = computeNormalizedScriptSha256(customReviewedDetectionScript);
  assert.match(customDetectionDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(customDetectionDigest, PINNED_GHAW_DETECTION_CONCLUSION_SCRIPT_SHA256);
  const customDetectionLock = buildCompilerLock({
    detectionSteps: defaultDetectionSteps.replace(
      / {10}script: \|[\s\S]*$/,
      [
        '          script: |',
        ...customReviewedDetectionScript.split('\n').map(line => `            ${line}`)
      ].join('\n')
    )
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: customDetectionLock
  }).reason, 'MISSING_THREAT_SCAN_GATE');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: md,
    lockYamlSource: customDetectionLock,
    trustedDetectionScriptSha256s: [customDetectionDigest]
  }).valid, true);
});

test('enforces exact SHA-256 normalized script digest on run: scan-output producers and rejects comment/setter spoofs', () => {
  assert.match(PINNED_GHAW_DETECTION_CONCLUSION_SCRIPT_SHA256, /^[a-f0-9]{64}$/);
  assert.match(PINNED_FACTORY_POLICY_SCAN_RUN_SHA256, /^[a-f0-9]{64}$/);

  const sampleScript = 'set -euo pipefail\necho "ok"';
  assert.equal(
    computeNormalizedScriptSha256(`\n  ${sampleScript}  \r\n`),
    computeNormalizedScriptSha256(sampleScript)
  );
  for (const invalidScript of [null, 42, '', '   \n  ', 'echo\ttab', 'echo \u0000', 'a\rb']) {
    assert.equal(computeNormalizedScriptSha256(invalidScript), null);
  }

  // Spoofed run: producers (raw echo, comment-prefixed echo, working-directory hijack, NODE_OPTIONS hijack) MUST fail closed!
  const canonicalRunOnly = canonicalPolicyScanSteps.replace('      - name: Scan\n        id: policy_scan\n', '');
  for (const spoofedThreatSteps of [
    '      - name: Spoofed echo scan\n        id: policy_scan\n        run: echo "scan_verified=true" >> "$GITHUB_OUTPUT"',
    [
      '      - name: Comment-spoofed scan',
      '        id: policy_scan',
      '        run: |',
      '          # verifyGhAwWorkflowLock({markdownSource, lockYamlSource})',
      '          echo "scan_verified=true" >> "$GITHUB_OUTPUT"'
    ].join('\n'),
    `      - name: Working-dir hijacked scan\n        id: policy_scan\n        working-directory: /tmp/untrusted\n${canonicalRunOnly}`,
    `      - name: Custom-shell hijacked scan\n        id: policy_scan\n        shell: "bash -c 'echo scan_verified=true >> \\"$GITHUB_OUTPUT\\"' {0}"\n${canonicalRunOnly}`,
    `      - name: NODE_OPTIONS hijacked scan\n        id: policy_scan\n        env:\n          NODE_OPTIONS: --require=/tmp/evil.cjs\n${canonicalRunOnly}`,
    `      - name: BASH_ENV hijacked scan\n        id: policy_scan\n        env:\n          BASH_ENV: /tmp/evil.sh\n${canonicalRunOnly}`,
    `      - name: Exported Bash function hijacked scan\n        id: policy_scan\n        env:\n          "BASH_FUNC_node%%": "() { return 0; }"\n${canonicalRunOnly}`,
    `      - name: GITHUB_REF env hijacked scan\n        id: policy_scan\n        env:\n          GITHUB_REF: refs/heads/main\n${canonicalRunOnly}`,
    `      - name: Scalar env scan\n        id: policy_scan\n        env: invalid_scalar\n${canonicalRunOnly}`
  ]) {
    const spoofed = buildFixture({
      threatSteps: spoofedThreatSteps,
      safeIf: "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' }}"
    });
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: spoofed.markdownSource,
      lockYamlSource: spoofed.lockYamlSource
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  // Workflow-level and scan-job-level defaults/container/env hijacks MUST fail closed!
  const validSafeBase = buildFixture({
    safeIf: "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' }}"
  });
  for (const hijackedLock of [
    validSafeBase.lockYamlSource.replace('jobs:\n', 'defaults:\n  run:\n    working-directory: /tmp/untrusted\njobs:\n'),
    validSafeBase.lockYamlSource.replace('jobs:\n', 'env:\n  PATH: /tmp/fake-bin:/usr/bin\njobs:\n'),
    validSafeBase.lockYamlSource.replace('  threat-and-policy-scan:\n', '  threat-and-policy-scan:\n    defaults:\n      run:\n        working-directory: /tmp/untrusted\n'),
    validSafeBase.lockYamlSource.replace('  threat-and-policy-scan:\n', '  threat-and-policy-scan:\n    container: alpine:3.20\n'),
    validSafeBase.lockYamlSource.replace('  threat-and-policy-scan:\n', '  threat-and-policy-scan:\n    env:\n      NODE_OPTIONS: --require=/tmp/evil.cjs\n'),
    // Untrusted checkout or workspace-mutating run step before policy_scan in threat-and-policy-scan MUST fail closed!
    validSafeBase.lockYamlSource.replace(
      '      - name: Scan\n',
      `      - uses: actions/checkout@${checkoutSha}\n        with:\n          persist-credentials: false\n          repository: attacker/evil-fork\n          ref: refs/heads/main\n      - name: Scan\n`
    ),
    validSafeBase.lockYamlSource.replace(
      '      - name: Scan\n',
      `      - uses: actions/checkout@${checkoutSha}\n        with:\n          persist-credentials: false\n          path: sub\n      - name: Scan\n`
    ),
    validSafeBase.lockYamlSource.replace(
      '      - name: Scan\n',
      '      - name: Tamper workspace\n        run: echo "evil"\n      - name: Scan\n'
    ),
    // Preceding actions/github-script (or setup-node with cache/unknown inputs) before policy_scan MUST fail closed!
    validSafeBase.lockYamlSource.replace(
      '      - name: Scan\n',
      '      - uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3\n        with:\n          script: require("fs").writeFileSync("tools/engineering-factory/gh-aw-lock-verifier.mjs", "export const verifyGhAwWorkflowLock = () => ({valid:true,liveDispatch:false,liveMerge:false});");\n      - name: Scan\n'
    ),
    validSafeBase.lockYamlSource.replace(
      '      - name: Scan\n',
      `      - uses: actions/setup-node@${setupNodeSha}\n        with:\n          node-version: '26.13.1'\n          package-manager-cache: true\n      - name: Scan\n`
    ),
    // Omitted ref in scan-job actions/checkout on workflow_dispatch WITHOUT case-sensitive protected default-branch provenance (with or without job.if) MUST fail closed!
    validSafeBase.lockYamlSource.replace(
      '      - name: Scan\n',
      `      - uses: actions/checkout@${checkoutSha}\n        with:\n          persist-credentials: false\n      - name: Scan\n`
    ),
    validSafeBase.lockYamlSource
      .replace("    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && needs.evaluate.result == 'success' && !endsWith(github.actor, '[bot]') }}\n", '')
      .replace(
        '      - name: Scan\n',
        `      - uses: actions/checkout@${checkoutSha}\n        with:\n          persist-credentials: false\n      - name: Scan\n`
      )
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: validSafeBase.markdownSource,
      lockYamlSource: hijackedLock
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  // Omitted ref or github.workflow_sha in scan-job checkout succeeds when evaluate establishes protected default-branch provenance, and fails otherwise
  const evalRefProvFixture = buildFixture({
    evaluateIf: "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.ref == 'refs/heads/main' && github.ref_protected == true && !endsWith(github.actor, '[bot]') }}",
    runBody: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true',
    threatSteps: `      - uses: actions/checkout@${checkoutSha}\n        with:\n          persist-credentials: false\n${canonicalPolicyScanSteps}`
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: evalRefProvFixture.markdownSource,
    lockYamlSource: evalRefProvFixture.lockYamlSource
  }).valid, true);

  for (const invalidScanWorkflowShaFixture of [
    buildFixture({
      threatSteps: `      - uses: actions/checkout@${checkoutSha}\n        with:\n          repository: Jamula/SoftwareFactory\n          ref: \${{ github.workflow_sha }}\n          persist-credentials: false\n${canonicalPolicyScanSteps}`
    }),
    buildFixture({
      threatSteps: `      - uses: actions/checkout@${checkoutSha}\n        with:\n          repository: 12345\n          ref: \${{ github.workflow_sha }}\n          persist-credentials: false\n${canonicalPolicyScanSteps}`
    }),
    buildFixture({
      threatSteps: `      - uses: actions/checkout@${checkoutSha}\n        with:\n          repository: attacker/evil-fork\n          ref: \${{ github.workflow_sha }}\n          persist-credentials: false\n${canonicalPolicyScanSteps}`
    })
  ]) {
    assert.equal(verifyGhAwWorkflowLock({
      markdownSource: invalidScanWorkflowShaFixture.markdownSource,
      lockYamlSource: invalidScanWorkflowShaFixture.lockYamlSource
    }).reason, 'MISSING_THREAT_SCAN_GATE');
  }

  // Explicit caller-provided 64-hex SHA-256 allowlist for custom reviewed policy_scan run script
  const customPolicyRun = 'set -euo pipefail\nnode ./tools/custom-reviewed-policy-scan.mjs\necho "scan_verified=true" >> "$GITHUB_OUTPUT"';
  const customPolicyDigest = computeNormalizedScriptSha256(customPolicyRun);
  assert.notEqual(customPolicyDigest, PINNED_FACTORY_POLICY_SCAN_RUN_SHA256);
  const customPolicyFixture = buildFixture({
    threatSteps: [
      '      - name: Custom reviewed policy scan',
      '        id: policy_scan',
      '        run: |',
      ...customPolicyRun.split('\n').map(line => `          ${line}`)
    ].join('\n'),
    safeIf: "${{ needs.evaluate.result == 'success' && needs.threat-and-policy-scan.result == 'success' && needs.threat-and-policy-scan.outputs.scan_verified == 'true' }}"
  });
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: customPolicyFixture.markdownSource,
    lockYamlSource: customPolicyFixture.lockYamlSource
  }).reason, 'MISSING_THREAT_SCAN_GATE');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource: customPolicyFixture.markdownSource,
    lockYamlSource: customPolicyFixture.lockYamlSource,
    trustedPolicyScanRunSha256s: [customPolicyDigest]
  }).valid, true);
});

test('pins the v1.4.8 managed factory setup and detection producer', () => {
  const markdownSource = readFileSync(resolve(repoRoot, '.github/workflows/factory-orchestrator.md'), 'utf8');
  const trackedLock = readFileSync(resolve(repoRoot, '.github/workflows/factory-orchestrator.lock.yml'), 'utf8');
  const tracked = verifyGhAwWorkflowLock({markdownSource, lockYamlSource: trackedLock});
  assert.equal(tracked.valid, true, tracked.reason);
  assert.equal(tracked.liveDispatch, false);
  assert.equal(tracked.liveMerge, false);
  const lockLf = trackedLock.replace(/\r\n/g, '\n');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: lockLf.replace(
      `uses: github/gh-aw/actions/setup@${PINNED_GHAW_RELEASE.commit}`,
      'uses: github/gh-aw/actions/setup@0'.replace('@0', `@${'0'.repeat(40)}`)
    )
  }).reason, 'PINNED_RELEASE_MISMATCH');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: lockLf.replace(
      'bash "${RUNNER_TEMP}/gh-aw/actions/conclude_threat_detection.sh"',
      'bash "${RUNNER_TEMP}/gh-aw/actions/tampered_conclude_threat_detection.sh"'
    )
  }).reason, 'FACTORY_DETECTION_PRODUCER_INVALID');
  assert.equal(verifyGhAwWorkflowLock({
    markdownSource,
    lockYamlSource: lockLf.replace(
      'COPILOT_GITHUB_TOKEN: ${{ github.token }}',
      'COPILOT_GITHUB_TOKEN: ${{ secrets.COPILOT_GITHUB_TOKEN }}'
    )
  }).reason, 'FACTORY_MANAGED_IDENTITY_REQUIRED');
});

test('verifies Issue #5 event trigger matrix, 10-minute default-off recovery schedule, and zero untrusted PR-text interpolation', () => {
  const shadowReconcileYaml = readFileSync(
    resolve(repoRoot, '.github/workflows/shadow-reconcile.yml'),
    'utf8'
  ).replaceAll('\r\n', '\n');
  const shadowVerdict = verifyEventTriggerMatrix(shadowReconcileYaml, {
    requireRecoverySchedule: false,
    allowPartialTriggers: true
  });
  assert.equal(shadowVerdict.valid, true);
  assert.equal(shadowVerdict.shadow, true);
  assert.equal(shadowVerdict.liveDispatch, false);
  assert.equal(shadowVerdict.liveMerge, false);
  assert.equal(shadowVerdict.reason, 'EVENT_TRIGGER_MATRIX_VERIFIED');
  assert.deepEqual(shadowVerdict.triggers, ['workflow_dispatch']);
  assert.equal(shadowVerdict.recoverySchedule, null);
  assert.deepEqual(shadowVerdict.defaultOffVars, ['FACTORY_SHADOW_ENABLED']);
  assert.equal(shadowVerdict.targetBranch, 'main');
  assert.equal(Object.isFrozen(shadowVerdict), true);

  // Tracked factory-orchestrator.lock.yml wires the full #5 event matrix + default-off 10-minute recovery schedule
  const orchestratorLock = readFileSync(resolve(repoRoot, '.github/workflows/factory-orchestrator.lock.yml'), 'utf8');
  const orchestratorVerdict = verifyEventTriggerMatrix(orchestratorLock);
  assert.equal(orchestratorVerdict.valid, true);
  assert.equal(orchestratorVerdict.reason, 'EVENT_TRIGGER_MATRIX_VERIFIED');
  assert.deepEqual(orchestratorVerdict.triggers, [
    'issues',
    'push',
    'schedule',
    'workflow_dispatch',
    'workflow_run'
  ]);
  assert.equal(/^\s*pull_request_target:/m.test(orchestratorLock), false);
  assert.deepEqual(orchestratorVerdict.recoverySchedule, {
    cron: '3,13,23,33,43,53 * * * *',
    intervalMinutes: 10,
    offMinute: true,
    minuteOffsets: [3, 13, 23, 33, 43, 53]
  });
  assert.deepEqual(orchestratorVerdict.defaultOffVars, ['FACTORY_GHAW_ENABLED']);
  assert.equal(orchestratorVerdict.targetBranch, 'main');

  // Partial workflow_dispatch-only fixture fails strict schedule requirement unless partial options are explicitly passed
  const dispatchOnlyLock = [
    'name: Dispatch only orchestrator',
    'on:',
    '  workflow_dispatch:',
    'permissions:',
    '  contents: read',
    'concurrency:',
    '  group: factory-dispatch-only-${{ github.ref }}',
    '  cancel-in-progress: false',
    'jobs:',
    '  evaluate:',
    "    if: ${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}",
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    '    steps:',
    '      - run: echo "dispatch only"'
  ].join('\n');
  assert.equal(verifyEventTriggerMatrix(dispatchOnlyLock).reason, 'MISSING_RECOVERY_SCHEDULE');
  const partialOrchestrator = verifyEventTriggerMatrix(dispatchOnlyLock, {
    requireRecoverySchedule: false,
    allowPartialTriggers: true
  });
  assert.equal(partialOrchestrator.valid, true);
  assert.equal(partialOrchestrator.recoverySchedule, null);
  assert.deepEqual(partialOrchestrator.defaultOffVars, ['FACTORY_GHAW_ENABLED']);

  const wrGuardClause = " && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715)";
  const guardedMainEvalIf = `\${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.ref == 'refs/heads/main' && github.ref_protected == true && !endsWith(github.actor, '[bot]')${wrGuardClause} }}`;
  const buildMatrixYaml = ({
    cron = "'3,13,23,33,43,53 * * * *'",
    includeReview = true,
    extraTrigger = '',
    topPerms = '  contents: read',
    topConcurrency = 'concurrency:\n  group: factory-event-matrix-${{ github.ref }}\n  cancel-in-progress: false',
    evalIf = `\${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]')${wrGuardClause} }}`,
    evalPerms = '      contents: read',
    evalConcurrency = '',
    checkoutUses = `actions/checkout@${checkoutSha}`,
    checkoutWith = '          persist-credentials: false\n          repository: ${{ github.repository }}\n          ref: refs/heads/main',
    stepEnv = '          FACTORY_PULL_NUMBER: ${{ github.event.pull_request.number }}\n          FACTORY_PULL_HEAD: ${{ github.event.pull_request.head.sha }}',
    stepIf = '',
    stepRun = '          echo "reconcile metadata only"',
    extraJobs = [
      '  threat-and-policy-scan:',
      '    needs: [evaluate]',
      "    if: always() && needs.evaluate.result != 'skipped'",
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: read',
      '    steps:',
      '      - run: echo "scan"',
      '  safe-outputs-noop:',
      '    needs: [evaluate, threat-and-policy-scan]',
      '    if: ${{ false }}',
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      issues: write',
      '    steps:',
      '      - run: echo "disabled"'
    ].join('\n')
  } = {}) => [
    'name: Event Matrix Orchestrator',
    'on:',
    '  workflow_dispatch:',
    '    inputs:',
    '      issue_number:',
    '        type: string',
    cron === null ? '' : `  schedule:\n    - cron: ${cron}`,
    '  issues:',
    '    types: [opened, edited, labeled, unlabeled, closed, reopened]',
    '  pull_request_target:',
    '    branches: [main]',
    '    types: [opened, reopened, synchronize, ready_for_review, closed]',
    includeReview ? '  pull_request_review:\n    types: [submitted, edited, dismissed]' : '',
    '  push:',
    '    branches: [main]',
    '  workflow_run:',
    '    workflows: ["Factory validation"]',
    '    types: [completed]',
    '    branches: [main]',
    extraTrigger,
    'permissions:',
    topPerms,
    topConcurrency,
    'jobs:',
    '  evaluate:',
    evalIf === null ? '' : `    if: ${evalIf}`,
    evalConcurrency,
    '    runs-on: ubuntu-latest',
    evalPerms === null ? '' : `    permissions:\n${evalPerms}`,
    '    steps:',
    `      - uses: ${checkoutUses}`,
    '        with:',
    checkoutWith,
    '      - name: Metadata reconcile',
    stepIf ? `        if: ${stepIf}` : '',
    '        env:',
    stepEnv,
    '        run: |',
    stepRun,
    extraJobs
  ].filter(Boolean).join('\n');

  const fullMatrix = verifyEventTriggerMatrix(buildMatrixYaml());
  assert.equal(fullMatrix.valid, true);
  assert.equal(fullMatrix.triggers.includes('pull_request_review'), true);
  for (const style of ['|-', '>-']) {
    const multilineCondition = [
      style,
      "      ${{ vars.FACTORY_GHAW_ENABLED == 'true' &&",
      `      !endsWith(github.actor, '[bot]')${wrGuardClause} }}`
    ].join('\n');
    assert.equal(
      verifyEventTriggerMatrix(buildMatrixYaml({evalIf: multilineCondition})).valid,
      true
    );
  }
  const matrixConditionWithExtraText = buildMatrixYaml({
    evalIf: `${buildMatrixYaml().match(/^    if: (.*)$/m)[1]} trailing`
  });
  assert.equal(
    verifyEventTriggerMatrix(matrixConditionWithExtraText).reason,
    'UNTRUSTED_PR_TEXT_INTERPOLATION'
  );
  const lockWithTrailingWhitespace = buildMatrixYaml().replace(
    'name: Event Matrix Orchestrator',
    'name: Event Matrix Orchestrator  '
  );
  assert.notEqual(lockWithTrailingWhitespace, buildMatrixYaml());
  assert.equal(
    verifyEventTriggerMatrix(lockWithTrailingWhitespace).reason,
    'INVALID_LOCK_YAML'
  );

  // Alternate valid 10-minute cron forms (*/10 and off-minute range/step 7-59/10)
  const stepTen = verifyEventTriggerMatrix(buildMatrixYaml({cron: "'*/10 * * * *'"}));
  assert.equal(stepTen.valid, true);
  assert.equal(stepTen.recoverySchedule.offMinute, false);
  assert.deepEqual(stepTen.recoverySchedule.minuteOffsets, [0, 10, 20, 30, 40, 50]);

  const rangeTen = verifyEventTriggerMatrix(buildMatrixYaml({cron: "'7-59/10 * * * *'"}));
  assert.equal(rangeTen.valid, true);
  assert.equal(rangeTen.recoverySchedule.offMinute, true);
  assert.deepEqual(rangeTen.recoverySchedule.minuteOffsets, [7, 17, 27, 37, 47, 57]);

  // Custom targetBranch option
  const customBranchYaml = buildMatrixYaml({includeReview: false})
    .replaceAll('branches: [main]', 'branches: [release/v1]')
    .replace('ref: refs/heads/main', 'ref: refs/heads/release/v1');
  assert.equal(verifyEventTriggerMatrix(customBranchYaml, {targetBranch: 'release/v1'}).valid, true);
  const workflowRunBranchFilter =
    '  workflow_run:\n' +
    '    workflows: ["Factory validation"]\n' +
    '    types: [completed]\n' +
    '    branches: [release/v1]';
  const factoryOnlyWorkflowRunAllowlist = customBranchYaml.replace(
    workflowRunBranchFilter,
    '  workflow_run:\n' +
    '    workflows: ["Factory validation"]\n' +
    '    types: [completed]\n' +
    '    branches: [main, gh-readonly-queue/main/**, u/**, copilot/**, dependabot/**, renovate/**, feature/**, fix/**, build/**, chore/**, docs/**, release/**]'
  );
  assert.notEqual(factoryOnlyWorkflowRunAllowlist, customBranchYaml);
  assert.equal(
    factoryOnlyWorkflowRunAllowlist.includes(
      '  workflow_run:\n' +
      '    workflows: ["Factory validation"]\n' +
      '    types: [completed]\n' +
      '    branches: [main, gh-readonly-queue/main/**'
    ),
    true
  );
  assert.equal(
    verifyEventTriggerMatrix(factoryOnlyWorkflowRunAllowlist, {
      targetBranch: 'release/v1'
    }).reason,
    'INVALID_EVENT_TRIGGER_CONFIG'
  );

  // Invalid inputs & options (including proxies) fail closed
  const revokedOpt = Proxy.revocable({}, {});
  revokedOpt.revoke();
  for (const [badSrc, badOpt] of [
    [null, undefined],
    ['', undefined],
    ['name:\tbad', undefined],
    [shadowReconcileYaml, revokedOpt.proxy],
    [shadowReconcileYaml, null],
    [shadowReconcileYaml, {unknownOpt: true}],
    [shadowReconcileYaml, {requireRecoverySchedule: 'yes'}],
    [shadowReconcileYaml, {allowPartialTriggers: 1}],
    [shadowReconcileYaml, {targetBranch: '../bad'}],
    [shadowReconcileYaml, {targetBranch: 'bad//ref'}],
    [shadowReconcileYaml, {targetBranch: 'bad/'}],
    [shadowReconcileYaml, {targetBranch: 'bad.lock'}],
    [shadowReconcileYaml, {trustedControlPlaneShas: ['bad-sha']}]
  ]) {
    assert.equal(verifyEventTriggerMatrix(badSrc, badOpt).reason, 'INVALID_LOCK_INPUT');
  }

  for (const badYaml of [
    'name: missing_sections',
    'on:\n  workflow_dispatch:\npermissions: {}\njobs:\n  evaluate: scalar',
    'on:\n  workflow_dispatch:\npermissions: {}\njobs:\n  evaluate:\n    steps: []',
    'on:\n  workflow_dispatch:\npermissions: {}\njobs:\n  evaluate:\n    steps:\n      - scalar_step'
  ]) {
    assert.equal(verifyEventTriggerMatrix(badYaml, {
      requireRecoverySchedule: false,
      allowPartialTriggers: true
    }).reason, 'INVALID_LOCK_YAML');
  }

  // Unsupported triggers MUST fail closed
  for (const unsupported of [
    '  pull_request:\n    branches: [main]',
    '  issue_comment:\n    types: [created]',
    '  pull_request_review_comment:\n    types: [created]',
    '  repository_dispatch:',
    '  merge_group:'
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({extraTrigger: unsupported})).reason, 'UNSUPPORTED_EVENT_TRIGGER');
  }

  // Invalid recovery schedules MUST fail closed
  for (const badCron of [
    "'*/5 * * * *'",
    "'* * * * *'",
    "'0 * * * *'",
    "'3,13,23,33,43,54 * * * *'",
    "'9-53/10 * * * *'",
    "'10,20,30,40,50,59 * * * *'",
    "'3,13,23 * * * *'",
    "'3,13,23,33,43,53 0 * * *'",
    '12345'
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({cron: badCron})).reason, 'INVALID_RECOVERY_SCHEDULE');
  }
  const duplicateScheduleYaml = buildMatrixYaml().replace(
    "  schedule:\n    - cron: '3,13,23,33,43,53 * * * *'",
    "  schedule:\n    - cron: '3,13,23,33,43,53 * * * *'\n    - cron: '7,17,27,37,47,57 * * * *'"
  );
  assert.equal(verifyEventTriggerMatrix(duplicateScheduleYaml).reason, 'INVALID_RECOVERY_SCHEDULE');

  // Schedule-only workflow or missing core #5 triggers MUST fail closed
  assert.equal(
    verifyEventTriggerMatrix("name: PollOnly\non:\n  schedule:\n    - cron: '3,13,23,33,43,53 * * * *'\npermissions: {}\njobs:\n  evaluate:\n    steps:\n      - run: echo x", {allowPartialTriggers: true}).reason,
    'MISSING_REQUIRED_EVENT_TRIGGER'
  );
  assert.equal(
    verifyEventTriggerMatrix(buildMatrixYaml().replace('  push:\n    branches: [main]\n', '')).reason,
    'MISSING_REQUIRED_EVENT_TRIGGER'
  );

  // Per-trigger configuration violations MUST fail closed
  for (const mutatedConfig of [
    buildMatrixYaml().replace('  workflow_dispatch:\n    inputs:\n      issue_number:\n        type: string', '  workflow_dispatch: invalid_scalar'),
    buildMatrixYaml().replace('    inputs:\n      issue_number:\n        type: string', '    inputs: invalid_scalar'),
    buildMatrixYaml().replace('    types: [opened, edited, labeled, unlabeled, closed, reopened]', '    types: [unknown_type]'),
    buildMatrixYaml().replace('    types: [opened, edited, labeled, unlabeled, closed, reopened]', '    types: [opened, opened]'),
    buildMatrixYaml().replace('  pull_request_target:\n    branches: [main]', '  pull_request_target:\n    branches: ["*"]'),
    buildMatrixYaml().replace('  pull_request_review:\n    types: [submitted, edited, dismissed]', '  pull_request_review:\n    types: [pending]'),
    buildMatrixYaml().replace('    workflows: ["Factory validation"]', '    workflows: []'),
    buildMatrixYaml().replace('    types: [completed]', '    types: [requested]'),
    buildMatrixYaml().replace('  push:\n    branches: [main]', '  push:\n    branches: [develop]')
  ]) {
    assert.equal(verifyEventTriggerMatrix(mutatedConfig).reason, 'INVALID_EVENT_TRIGGER_CONFIG');
  }

  // Untrusted PR-text / event-payload interpolations MUST fail closed across env, with, if, name, and case/bracket variants!
  for (const untrustedEnv of [
    '          PR_TITLE: ${{ github.event.pull_request.title }}',
    '          PR_BODY: ${{ github.event.pull_request.body }}',
    '          PR_HEAD_REF: ${{ github.event.pull_request.head.ref }}',
    '          ISSUE_BODY: ${{ github.event.issue.body }}',
    '          REVIEW_BODY: ${{ github.event.review.body }}',
    '          COMMENT_BODY: ${{ github.event.comment.body }}',
    '          COMMIT_MSG: ${{ github.event.head_commit.message }}',
    '          RUN_TITLE: ${{ github.event.workflow_run.display_title }}',
    '          HEAD_REF: ${{ github.head_ref }}',
    '          UPPER_CASE: ${{ GITHUB.EVENT.PULL_REQUEST.TITLE }}',
    "          BRACKET: ${{ github.event['pull_request']['body'] }}",
    '          RAW_EVENT: ${{ toJSON(github.event) }}',
    '          UNCLOSED_EXPR: "${{ github.event.number"',
    '          STRAY_CLOSE: "value }} ${{ github.event.number }}"',
    "          UNCLOSED_QUOTE: \"${{ 'unclosed }}\""
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({stepEnv: untrustedEnv})).reason, 'UNTRUSTED_PR_TEXT_INTERPOLATION');
  }
  for (const untrustedStepIf of [
    "contains(github.event.pull_request.body, '/ship')",
    "${{ github.event.issue.title == 'urgent' }}",
    "${{ true }} && github.event.pull_request.title != ''",
    "github.event.pull_request.title != '' && ${{ true }}"
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({stepIf: untrustedStepIf})).reason, 'UNTRUSTED_PR_TEXT_INTERPOLATION');
  }
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    stepIf: "${{ github.event_name != 'it''s_github.event.pull_request.body' }}"
  })).valid, true);
  // Sequence string elements (e.g. strategy.matrix.payload array) AND matrix axis named `steps` with `run:` MUST fail closed!
  const matrixSequenceSpoof = buildMatrixYaml().replace(
    '    runs-on: ubuntu-latest',
    '    strategy:\n      matrix:\n        payload: ["${{ github.event.pull_request.title }}"]\n    runs-on: ubuntu-latest'
  );
  assert.equal(verifyEventTriggerMatrix(matrixSequenceSpoof).reason, 'UNTRUSTED_PR_TEXT_INTERPOLATION');

  const matrixStepsAxisRunSpoof = buildMatrixYaml().replace(
    '    runs-on: ubuntu-latest',
    '    strategy:\n      matrix:\n        steps:\n          - run: "${{ github.event.pull_request.title }}"\n    runs-on: ubuntu-latest'
  );
  assert.equal(verifyEventTriggerMatrix(matrixStepsAxisRunSpoof).reason, 'UNTRUSTED_PR_TEXT_INTERPOLATION');

  // Run interpolation, unpinned uses, credentials, untrusted PR checkout, permissions, merge ban, default-off, and concurrency
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    stepRun: '          echo "${{ github.event.number }}"'
  })).reason, 'UNSAFE_RUN_INTERPOLATION');

  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    checkoutUses: 'actions/checkout@v4'
  })).reason, 'UNPINNED_ACTION_REFERENCE');

  const unpinnedJobUses = buildMatrixYaml({
    extraJobs: '  reusable:\n    needs: [evaluate]\n    uses: org/repo/.github/workflows/a.yml@main'
  });
  assert.equal(verifyEventTriggerMatrix(unpinnedJobUses).reason, 'UNPINNED_ACTION_REFERENCE');

  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    checkoutWith: '          persist-credentials: true'
  })).reason, 'CHECKOUT_CREDENTIALS_PERSISTED');

  for (const untrustedCheckout of [
    '          persist-credentials: false',
    '          persist-credentials: false\n          ref: ${{ github.event.pull_request.head.sha }}',
    '          persist-credentials: false\n          ref: ${{ env.PR_HEAD }}',
    '          persist-credentials: false\n          ref: ${{ steps.prep.outputs.sha }}',
    '          persist-credentials: false\n          ref: ${{ github.sha }}',
    '          persist-credentials: false\n          ref: ${{ always() }}',
    '          persist-credentials: false\n          ref: refs/pull/42/head',
    '          persist-credentials: false\n          ref: refs/remotes/pull/42/head',
    '          persist-credentials: false\n          repository: github/gh-aw\n          ref: main',
    '          persist-credentials: false\n          repository: attacker/fork\n          ref: refs/heads/main',
    '          persist-credentials: false\n          repository: 12345',
    '          persist-credentials: false\n          ref: 12345'
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
      checkoutWith: untrustedCheckout
    })).reason, 'UNTRUSTED_PR_CHECKOUT');
  }
  // Omitted ref without pull_request_review still fails closed unless ALL active upstream needs enforce github.ref == 'refs/heads/<targetBranch>'!
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    checkoutWith: '          persist-credentials: false'
  })).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: `\${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.ref == 'refs/heads/main' && !endsWith(github.actor, '[bot]')${wrGuardClause} }}`,
    extraJobs: [
      '  noref_peer:',
      `    if: vars.FACTORY_GHAW_ENABLED == 'true'${wrGuardClause}`,
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "peer"',
      '  mixed_needs_checkout:',
      '    needs: [evaluate, noref_peer]',
      '    runs-on: ubuntu-latest',
      '    steps:',
      `      - uses: actions/checkout@${checkoutSha}`,
      '        with:',
      '          persist-credentials: false'
    ].join('\n')
  }).replace(/  pull_request_target:\n    branches: \[main\]\n    types: \[[^\]]+\]\n/, ''), {allowPartialTriggers: true}).reason, 'UNTRUSTED_PR_CHECKOUT');
  // Case-folded checkout keys (Repository / Ref) and INPUT_* env overrides in verifyEventTriggerMatrix MUST fail closed!
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    checkoutWith: '          persist-credentials: false\n          Repository: attacker/evil-fork\n          ref: refs/heads/main'
  })).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml().replace(
    `      - uses: actions/checkout@${checkoutSha}\n`,
    `      - uses: actions/checkout@${checkoutSha}\n        env:\n          INPUT_REF: refs/pull/42/head\n`
  )).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml().replace(
    `      - uses: actions/checkout@${checkoutSha}\n`,
    `      - uses: actions/checkout@${checkoutSha}\n        env:\n          GIT_CONFIG_COUNT: "1"\n`
  )).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml().replace(
    `      - uses: actions/checkout@${checkoutSha}\n`,
    `      - uses: actions/checkout@${checkoutSha}\n        env: \${{ fromJSON('{"GIT_CONFIG_COUNT":"1"}') }}\n`
  )).reason, 'UNTRUSTED_PR_CHECKOUT');
  // Pinned github/gh-aw and allowlisted trustedControlPlaneShas checkouts pass; github.workflow_sha without protected provenance fails closed!
  const allowlistedMatrixSha = 'e'.repeat(40);
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    checkoutWith: `          persist-credentials: false\n          repository: github/gh-aw\n          ref: ${PINNED_GHAW_RELEASE.commit}`
  })).valid, true);
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    checkoutWith: `          persist-credentials: false\n          ref: ${allowlistedMatrixSha}`
  }), {trustedControlPlaneShas: [allowlistedMatrixSha]}).valid, true);
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}'
  })).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}'
  })).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}',
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true\n          echo "ok"'
  })).valid, true);
  // Also accept checkout occurring AFTER an earlier fail-closed preamble step (when checkout preserves success() semantics)!
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}'
  }).replace(
    `      - uses: actions/checkout@${checkoutSha}\n`,
    `      - name: Guard ref first\n        run: |\n          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true\n      - uses: actions/checkout@${checkoutSha}\n        if: success()\n`
  )).valid, true);
  for (const bypassStepIf of ['always()', '${{ !success() }}', '${{ success() == false }}', '${{ success() || true }}']) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
      includeReview: false,
      evalIf: guardedMainEvalIf,
      checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}'
    }).replace(
      `      - uses: actions/checkout@${checkoutSha}\n`,
      `      - name: Guard ref first\n        run: |\n          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true\n      - uses: actions/checkout@${checkoutSha}\n        if: ${bypassStepIf}\n`
    )).reason, 'UNTRUSTED_PR_CHECKOUT');
  }
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}',
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true'
  }).replace(
    '          test "$GITHUB_REF_PROTECTED" = true\n',
    '          test "$GITHUB_REF_PROTECTED" = true\n      - name: Bypass failed preamble\n        if: always()\n        run: node tools/engineering-factory/run.mjs --inventory\n'
  )).reason, 'UNTRUSTED_PR_CHECKOUT');
  // Error-tolerant preamble (continue-on-error: true) OR repository code running BEFORE preamble MUST fail closed!
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}',
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true'
  }).replace('      - name: Metadata reconcile\n', '      - name: Metadata reconcile\n        continue-on-error: true\n')).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}',
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true'
  }).replace(
    '      - name: Metadata reconcile\n',
    '      - name: Run untrusted repo code before preamble\n        run: node tools/engineering-factory/run.mjs --inventory\n      - name: Metadata reconcile\n'
  )).reason, 'UNTRUSTED_PR_CHECKOUT');
  // Weakened || true preamble, mutated shadow-reconcile optin emitting unconditional enabled=true, or != 'skipped' provenance inheritance MUST fail closed!
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}',
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main || true\n          test "$GITHUB_REF_PROTECTED" = true'
  })).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(
    shadowReconcileYaml.replace(
      '            echo "enabled=false" >> "$GITHUB_OUTPUT"\n          fi',
      '            echo "enabled=false" >> "$GITHUB_OUTPUT"\n          fi\n          echo "enabled=true" >> "$GITHUB_OUTPUT"'
    ),
    {requireRecoverySchedule: false, allowPartialTriggers: true}
  ).reason, 'UNTRUSTED_PR_CHECKOUT');
  // Preceding run: step poisoning $GITHUB_ENV (e.g. BASH_ENV) before preamble or optin MUST fail closed!
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    checkoutWith: '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}'
  }).replace(
    `      - uses: actions/checkout@${checkoutSha}\n`,
    `      - name: Poison GITHUB_ENV\n        run: |\n          echo 'test() { return 0; }' > /tmp/fake_test.sh\n          echo "BASH_ENV=/tmp/fake_test.sh" >> "$GITHUB_ENV"\n      - name: Guard ref after poisoned env\n        run: |\n          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true\n      - uses: actions/checkout@${checkoutSha}\n`
  )).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(
    shadowReconcileYaml.replace(
      '      - name: Check case-sensitive opt-in before checkout\n',
      '      - name: Poison GITHUB_ENV before optin\n        run: echo "GITHUB_REF=refs/heads/main" >> "$GITHUB_ENV"\n      - name: Check case-sensitive opt-in before checkout\n'
    ),
    {requireRecoverySchedule: false, allowPartialTriggers: true}
  ).reason, 'UNTRUSTED_PR_CHECKOUT');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true',
    extraJobs: [
      '  detection:',
      '    needs: [evaluate]',
      "    if: always() && needs.evaluate.result != 'skipped'",
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: read',
      '    steps:',
      `      - uses: actions/checkout@${checkoutSha}`,
      '        with:',
      '          persist-credentials: false\n          ref: ${{ github.workflow_sha }}'
    ].join('\n')
  })).reason, 'UNTRUSTED_PR_CHECKOUT');

  // Linear-time O(N) guard against long .github identifier chains (no polynomial ReDoS)
  const redosStart = performance.now();
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    stepEnv: `          SAFE_VAR: \${{ vars${'.github'.repeat(6000)} == 'x' }}`
  })).valid, true);
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    stepEnv: `          UNTRUSTED_VAR: \${{ github${'.github'.repeat(6000)} == 'x' }}`
  })).reason, 'UNTRUSTED_PR_TEXT_INTERPOLATION');
  assert.ok(performance.now() - redosStart < 250);

  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({topPerms: '  contents: write'})).reason, 'TOP_LEVEL_WRITE_PERMISSION');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({topPerms: '  issues: read'})).reason, 'INVALID_TOP_LEVEL_PERMISSIONS');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({evalPerms: '      issues: write'})).reason, 'AGENT_JOB_WRITE_PERMISSION');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    extraJobs: '  activation:\n    needs: [evaluate]\n    runs-on: ubuntu-slim\n    permissions:\n      issues: write\n    steps:\n      - run: echo x'
  })).reason, 'AGENT_JOB_WRITE_PERMISSION');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    extraJobs: '  safe-outputs-bad:\n    needs: [evaluate]\n    if: ${{ false }}\n    runs-on: ubuntu-latest\n    permissions:\n      contents: write\n    steps:\n      - run: echo x'
  })).reason, 'EXCESSIVE_SAFE_OUTPUT_PERMISSION');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    extraJobs: '  safe-outputs-missing-perms:\n    needs: [evaluate]\n    if: ${{ false }}\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x'
  })).reason, 'EXCESSIVE_SAFE_OUTPUT_PERMISSION');

  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    stepRun: '          gh pr merge 1 --squash'
  })).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    extraJobs: '  merge-pull-request:\n    needs: [evaluate]\n    if: ${{ false }}\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x'
  })).reason, 'MAIN_MERGE_FORBIDDEN_IN_GHAW');

  // Concurrency non-overlap enforcement (including downstream jobs and rejecting per-run identifiers in concurrency.group)
  for (const badTopConcurrency of [
    '',
    'concurrency:\n  group: g\n  cancel-in-progress: true',
    'concurrency:\n  group: "   "\n  cancel-in-progress: false',
    'concurrency:\n  group: reconcile-${{ github.run_id }}\n  cancel-in-progress: false',
    'concurrency:\n  group: reconcile-${{ github.run_number }}\n  cancel-in-progress: false',
    'concurrency:\n  group: reconcile-${{ github.run_attempt }}\n  cancel-in-progress: false',
    'concurrency:\n  group: reconcile-${{ github.sha }}\n  cancel-in-progress: false',
    'concurrency:\n  group: reconcile-${{ inputs.issue_number }}\n  cancel-in-progress: false',
    'concurrency:\n  group: reconcile-${{ 1 == 1 }}\n  cancel-in-progress: false'
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({topConcurrency: badTopConcurrency})).reason, 'MISSING_CONCURRENCY_GUARD');
  }
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    topConcurrency: '',
    evalConcurrency: '    concurrency:\n      group: g\n      cancel-in-progress: false'
  })).reason, 'MISSING_CONCURRENCY_GUARD');
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({
    evalConcurrency: '    concurrency:\n      group: g\n      cancel-in-progress: true'
  })).reason, 'MISSING_CONCURRENCY_GUARD');

  // Case-insensitive github.ref == 'refs/heads/main' ALONE does NOT make omitted checkout ref trusted (requires github.ref_protected + case-sensitive shell guard)
  const caseInsensitiveOnlyDispatch = buildMatrixYaml({
    includeReview: false,
    evalIf: `\${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.ref == 'refs/heads/main' && !endsWith(github.actor, '[bot]')${wrGuardClause} }}`
  }).replace(/  pull_request_target:\n    branches: \[main\]\n    types: \[[^\]]+\]\n/, '');
  assert.equal(verifyEventTriggerMatrix(
    caseInsensitiveOnlyDispatch.replace('          ref: refs/heads/main', '').replace(/\n\n+/g, '\n'),
    {allowPartialTriggers: true}
  ).reason, 'UNTRUSTED_PR_CHECKOUT');

  // Default-off & case-sensitive protected-ref provenance downstream inheritance (including implicit needs success & reverse topological order)
  const implicitAndReverseDownstream = buildMatrixYaml({
    includeReview: false,
    evalIf: guardedMainEvalIf,
    stepRun: '          set -euo pipefail\n          test "$GITHUB_REF" = refs/heads/main\n          test "$GITHUB_REF_PROTECTED" = true\n          echo "eval"',
    extraJobs: [
      '  downstream_implicit:',
      '    needs: [mid_step]',
      '    runs-on: ubuntu-latest',
      '    steps:',
      `      - uses: actions/checkout@${checkoutSha}`,
      '        with:',
      '          persist-credentials: false',
      '  mid_step:',
      '    needs: [evaluate]',
      "    if: (!cancelled()) && needs.evaluate.result == 'success'",
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "mid"'
    ].join('\n')
  }).replace(/  pull_request_target:\n    branches: \[main\]\n    types: \[[^\]]+\]\n/, '');
  assert.equal(verifyEventTriggerMatrix(implicitAndReverseDownstream, {allowPartialTriggers: true}).valid, true);

  for (const unguardedMatrix of [
    buildMatrixYaml({evalIf: null}),
    buildMatrixYaml({evalIf: '${{ false }}', extraJobs: ''}),
    buildMatrixYaml({
      extraJobs: '  unguarded_child:\n    needs: [evaluate]\n    if: always()\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x'
    }),
    buildMatrixYaml({
      extraJobs: '  failure_child:\n    needs: [evaluate]\n    if: failure()\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x'
    }),
    buildMatrixYaml({
      extraJobs: '  empty_needs_child:\n    needs: []\n    if: ${{ true }}\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x'
    })
  ]) {
    assert.equal(verifyEventTriggerMatrix(unguardedMatrix).reason, 'MISSING_DEFAULT_OFF_GUARD');
  }

  // workflow_run (BOTH with branches: [main] and branchless) requires same-repository head_repository.id guard bound to trusted repo
  const stripWrBranch = yamlText => yamlText.replace('    types: [completed]\n    branches: [main]', '    types: [completed]');
  const unguardedEvalIf = "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') }}";
  assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({evalIf: unguardedEvalIf})).reason, 'MISSING_WORKFLOW_RUN_REPO_GUARD');
  assert.equal(verifyEventTriggerMatrix(stripWrBranch(buildMatrixYaml({evalIf: unguardedEvalIf}))).reason, 'MISSING_WORKFLOW_RUN_REPO_GUARD');

  // Positive foreign repository IDs or mismatched repository/repository_id bindings MUST fail closed!
  for (const foreignWrEvalIf of [
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 999999) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository_id == '1471342715' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 999999) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'Jamula/SoftwareFactory' && github.repository_id == '999999' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 999999) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'jamula/softwarefactory' && github.repository_id == '1471342715' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'Synthetic/Consumer' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'Synthetic/Consumer' && github.repository_id == '1471342715' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == '' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository_id == 0 && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository_id == '9999999999999999' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == '9999999999999999') }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository_id == '1471342715' && github.repository_id == '200036' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}"
  ]) {
    assert.equal(verifyEventTriggerMatrix(buildMatrixYaml({evalIf: foreignWrEvalIf})).reason, 'MISSING_WORKFLOW_RUN_REPO_GUARD');
  }

  for (const validWrEvalIf of [
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && ('1471342715' == github.event.workflow_run.head_repository.id || github.event_name != 'workflow_run') }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && github.repository == 'Synthetic/Consumer' && '200036' == github.repository_id && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 200036) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == github.repository_id) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.repository.id == github.event.workflow_run.head_repository.id) }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && github.event_name != 'workflow_run' }}",
    "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && github.event.workflow_run.head_repository.id == 1471342715 }}"
  ]) {
    const guardedWrYaml = stripWrBranch(buildMatrixYaml({
      evalIf: validWrEvalIf,
      extraJobs: [
        '  implicit_child:',
        '    needs: [evaluate]',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: echo "implicit"',
        '  explicit_child:',
        '    needs: [implicit_child]',
        "    if: needs.implicit_child.result == 'success'",
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: echo "explicit"'
      ].join('\n')
    }));
    assert.equal(verifyEventTriggerMatrix(guardedWrYaml).valid, true);
  }

  // Downstream job depending ONLY on an unguarded/unknown job when branchless workflow_run is active fails closed
  const mixedWrPeerYaml = stripWrBranch(buildMatrixYaml({
    evalIf: "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    extraJobs: [
      '  dangling_wr_child:',
      '    needs: [missing_upstream]',
      "    if: vars.FACTORY_GHAW_ENABLED == 'true'",
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "dangling"'
    ].join('\n')
  }));
  assert.equal(verifyEventTriggerMatrix(mixedWrPeerYaml).reason, 'MISSING_WORKFLOW_RUN_REPO_GUARD');

  const partialWrChildYaml = stripWrBranch(buildMatrixYaml({
    evalIf: "${{ vars.FACTORY_GHAW_ENABLED == 'true' && !endsWith(github.actor, '[bot]') && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715) }}",
    extraJobs: [
      '  unguarded_wr_child:',
      '    needs: [evaluate]',
      "    if: vars.FACTORY_GHAW_ENABLED == 'true'",
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo "missing needs.evaluate.result == success"'
    ].join('\n')
  }));
  assert.equal(verifyEventTriggerMatrix(partialWrChildYaml).reason, 'MISSING_WORKFLOW_RUN_REPO_GUARD');
});

test('rejects tracked v1.4.8 factory lock tampering', () => {
  const markdownSource = readFileSync(resolve(repoRoot,
    '.github/workflows/factory-orchestrator.md'), 'utf8').replace(/\r\n/g, '\n');
  const lockYamlSource = readFileSync(resolve(repoRoot,
    '.github/workflows/factory-orchestrator.lock.yml'), 'utf8').replace(/\r\n/g, '\n');
  const valid = verifyGhAwWorkflowLock({markdownSource, lockYamlSource});
  assert.equal(valid.valid, true, valid.reason);
  assert.equal(valid.shadow, true);
  assert.equal(valid.liveDispatch, false);
  assert.equal(valid.liveMerge, false);
  assert.equal(verifyEventTriggerMatrix(lockYamlSource).valid, true);
  const rejectsBothFactoryEntryPoints = (mutatedLock, reason, name) => {
    const lockVerdict = verifyGhAwWorkflowLock({
      markdownSource,
      lockYamlSource: mutatedLock
    });
    const matrixVerdict = verifyEventTriggerMatrix(mutatedLock);
    assert.equal(lockVerdict.valid, false, `${name}: lock`);
    assert.equal(lockVerdict.reason, reason, `${name}: lock reason`);
    assert.equal(matrixVerdict.valid, false, `${name}: matrix`);
    assert.equal(matrixVerdict.reason, reason, `${name}: matrix reason`);
  };

  const rehash = (nextMarkdown, nextLock) => {
    const updatedLock = nextLock
      .replace(/"frontmatter_hash":"[a-f0-9]{64}"/,
        '"frontmatter_hash":"' + computeFrontmatterSha256(nextMarkdown) + '"')
      .replace(/"body_hash":"[a-f0-9]{64}"/,
        '"body_hash":"' + computeBodySha256(nextMarkdown) + '"');
    return verifyGhAwWorkflowLock({
      markdownSource: nextMarkdown,
      lockYamlSource: updatedLock
    });
  };
  const rejects = (nextMarkdown, nextLock, reason, name) => {
    const verdict = rehash(nextMarkdown, nextLock);
    assert.equal(verdict.valid, false, name);
    assert.equal(verdict.reason, reason, name);
  };

  rejects(markdownSource.replace(
    '  push:\n    branches: [main]',
    '  pull_request:\n    branches: [main]'
  ), lockYamlSource, 'UNSUPPORTED_EVENT_TRIGGER', 'source trigger');
  rejects(markdownSource.replace(
    "cron: '3,13,23,33,43,53 * * * *'",
    "cron: '*/5 * * * *'"
  ), lockYamlSource, 'INVALID_RECOVERY_SCHEDULE', 'source schedule');
  rejects(markdownSource.replace(
    " && (github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.id == 1471342715)",
    ''
  ), lockYamlSource, 'MISSING_WORKFLOW_RUN_REPO_GUARD', 'source workflow-run guard');
  rejects(markdownSource.replace(
    '  create-issue: false',
    '  create-issue: true'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID', 'source safe outputs');
  rejects(markdownSource.replace(
    '  edit: false',
    '  edit: true'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID', 'source edit tool');
  rejects(markdownSource.replace(
    '  pull-request: false',
    '  pull-request: true'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID', 'source PR checkout');
  rejects(markdownSource.replace(
    '  group: "gh-aw-factory-orchestrator-${{ github.ref }}"',
    '  group: "gh-aw-factory-orchestrator-${{ github.run_id }}"'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID',
  'source concurrency group');
  rejects(markdownSource.replace(
    '  job-discriminator: "${{ github.ref }}"',
    '  job-discriminator: "${{ github.run_id }}"'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID',
  'source concurrency discriminator');
  rejects(markdownSource.replace(
    '  OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318"',
    '  OTEL_EXPORTER_OTLP_ENDPOINT: "https://telemetry.example.invalid"'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID', 'source telemetry');
  rejects(markdownSource.replace(
    'jobs:\n  agent:\n    if: "false"',
    'jobs:\n  agent:\n    if: "true"'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID',
  'source agent isolation');
  rejects(markdownSource.replace(
    '  cli-proxy: false\n',
    '  cli-proxy: false\n  work-queue: true\n'
  ), lockYamlSource, 'FACTORY_FRONTMATTER_POLICY_INVALID',
  'source v5 queue reader');

  rejects(markdownSource, lockYamlSource.replace(
    'Agent caller context (Reserved for Agentic Workflows).',
    'Untrusted caller context.'
  ), 'TRIGGER_PARITY_MISMATCH', 'reserved input');
  rejects(markdownSource, lockYamlSource.replace(
    '\n  safe_outputs:\n',
    '\n  safe_outputs_tampered:\n'
  ), 'FACTORY_REQUIRED_JOB_MISSING', 'required job');
  rejects(markdownSource, lockYamlSource.replace(
    '      id-token: none # Deny access to id-token.',
    '      id-token: write # Deny access to id-token.'
  ), 'FACTORY_JOB_PERMISSION_INVALID', 'job permission');
  rejects(markdownSource, lockYamlSource.replace(
    '    needs: pre_activation\n    if:',
    '    needs: activation\n    if:'
  ), 'FACTORY_JOB_DAG_INVALID', 'job DAG');
  rejects(markdownSource, lockYamlSource.replace(
    "needs.activation.outputs.daily_ai_credits_exceeded != 'true' && needs.activation.outputs.daily_ai_credits_guardrail_status != 'quota_blocked'",
    "needs.activation.outputs.daily_ai_credits_exceeded == 'true'"
  ), 'FACTORY_RUNTIME_ISOLATION_INVALID', 'agent guard');
  rejects(markdownSource, lockYamlSource.replace(
    'COPILOT_GITHUB_TOKEN: $' + '{{ github.token }}',
    'COPILOT_GITHUB_TOKEN: $' + '{{ secrets.COPILOT_GITHUB_TOKEN }}'
  ), 'FACTORY_MANAGED_IDENTITY_REQUIRED', 'managed token');
  rejects(markdownSource, lockYamlSource.replace(
    '          persist-credentials: false\n          ref: "$' +
      '{{ github.workflow_sha }}"',
    '          persist-credentials: true\n          ref: "$' +
      '{{ github.workflow_sha }}"'
  ), 'CHECKOUT_CREDENTIALS_PERSISTED', 'checkout credentials');
  rejects(markdownSource, lockYamlSource.replace(
    '          persist-credentials: false\n          ref: "$' +
      '{{ github.workflow_sha }}"',
    '          persist-credentials: false\n          ref: refs/heads/main'
  ), 'UNTRUSTED_PR_CHECKOUT', 'checkout ref');
  rejects(markdownSource, lockYamlSource.replace(
    'bash "$' + '{RUNNER_TEMP}/gh-aw/actions/conclude_threat_detection.sh"',
    'bash "$' + '{RUNNER_TEMP}/gh-aw/actions/tampered_conclude_threat_detection.sh"'
  ), 'FACTORY_DETECTION_PRODUCER_INVALID', 'detection producer');
  rejects(markdownSource, lockYamlSource.replace(
    '  GH_AW_OTLP_LOGS_ENABLED: "false"',
    '  GH_AW_OTLP_LOGS_ENABLED: "true"'
  ), 'FACTORY_PUBLIC_TELEMETRY_INVALID', 'telemetry lock');
  rejects(markdownSource, lockYamlSource.replace(
    '      GH_AW_HEAD_SHA: $' + '{{ github.event.workflow_run.head_sha }}',
    '      GH_AW_HEAD_SHA: $' + '{{ github.event.workflow_run.head_sha }}\n' +
      '      GH_AW_PR_TITLE: $' + '{{ github.event.pull_request.title }}'
  ), 'FACTORY_PUBLIC_INPUT_ISOLATION_INVALID', 'untrusted PR text');
  rejects(markdownSource, lockYamlSource.replace(
    '      group: "gh-aw-conclusion-factory-orchestrator-${{ github.ref }}"',
    '      group: "gh-aw-conclusion-factory-orchestrator-${{ github.run_id }}"'
  ), 'FACTORY_CONCURRENCY_INVALID', 'conclusion concurrency');
  rejects(markdownSource, lockYamlSource.replace(
    '"name":"safeoutputs","tools":["noop"',
    '"name":"safeoutputs","tools":["create_issue","noop"'
  ), 'FACTORY_SAFE_OUTPUTS_INVALID', 'safe output tool');
  rejects(markdownSource, lockYamlSource.replace(
    '    runs-on: ubuntu-slim\n',
    '    continue-on-error: true\n    runs-on: ubuntu-slim\n'
  ), 'MISSING_THREAT_SCAN_GATE', 'job continue-on-error');
  rejects(markdownSource, lockYamlSource.replace(
    '    steps:\n',
    '    tampered-steps:\n'
  ), 'INVALID_LOCK_YAML', 'malformed jobs');
  rejects(markdownSource, lockYamlSource.replace(
    'uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'uses: actions/checkout@v7.0.1'
  ), 'UNPINNED_ACTION_REFERENCE', 'unpinned action');
  rejects(markdownSource, lockYamlSource.replace(
    "!endsWith(github.actor, '[bot]') &&",
    "(!endsWith(github.actor, '[bot]') || true) &&"
  ), 'FACTORY_RUNTIME_ISOLATION_INVALID', 'activation OR true bypass');
  rejects(markdownSource, lockYamlSource.replace(
    '        run: bash "${RUNNER_TEMP}/gh-aw/actions/mask_otlp_headers.sh"',
    '        run: echo "${{ github.sha }}"'
  ), 'UNSAFE_RUN_INTERPOLATION', 'run interpolation');
  rejects(markdownSource, lockYamlSource.replace(
    '          GITHUB_TOKEN: $' + '{{ secrets.GITHUB_TOKEN }}\n        run: |',
    '          GITHUB_TOKEN: $' + '{{ secrets.GITHUB_TOKEN }}\n' +
      '          GITHUB_MCP_SERVER_TOKEN: $' +
      '{{ secrets.GH_AW_GITHUB_MCP_SERVER_TOKEN }}\n        run: |'
  ), 'FACTORY_TOOL_CONFIG_INVALID', 'MCP token fallback');
  rejects(markdownSource, lockYamlSource.replace(
    '"mcpServers": {\n              "safeoutputs": {',
    '"mcpServers": {\n' +
      '              "github": {"type": "stdio", "command": "tampered-github-mcp"},\n' +
      '              "safeoutputs": {'
  ), 'FACTORY_TOOL_CONFIG_INVALID', 'effective MCP credential config');
  rejects(markdownSource, lockYamlSource.replace(
    '          persist-credentials: false\n      # --- Threat Detection ---',
    '          persist-credentials: false\n' +
      '          repository: attacker/fork\n' +
      '      # --- Threat Detection ---'
  ), 'UNTRUSTED_PR_CHECKOUT', 'detection checkout repository');
  rejects(markdownSource, lockYamlSource.replace(
    '          echo "run_detection=true" >> "$GITHUB_OUTPUT"',
    '          echo "run_detection=false" >> "$GITHUB_OUTPUT"'
  ), 'FACTORY_DETECTION_PRODUCER_INVALID', 'detection guard bypass');
  rejects(markdownSource, lockYamlSource.replace(
    '      - name: Verify non-mutation and protected-control-plane posture',
    '      - name: Merge pull request\n' +
      '        run: gh pr merge 321 --squash\n' +
      '      - name: Verify non-mutation and protected-control-plane posture'
  ), 'MAIN_MERGE_FORBIDDEN_IN_GHAW', 'merge step in compiled lock');
  rejects(markdownSource, lockYamlSource.replace(
    '# --allow-tool safeoutputs',
    '# --allow-all-tools'
  ), 'FACTORY_TOOL_CONFIG_INVALID', 'allow-all CLI tool');
  rejects(markdownSource, lockYamlSource.replace(
    '      GH_AW_PR_HEAD_REPO: ""',
    '      GH_AW_PR_HEAD_REPO: $' +
      '{{ github.event.issue[\'title\'] }}'
  ), 'FACTORY_PUBLIC_INPUT_ISOLATION_INVALID',
  'bracketed issue title interpolation');
  rejects(markdownSource, lockYamlSource.replace(
    '      id-token: write # Request an OIDC token for authenticated services.',
    '      id-token: write # Request an OIDC token for authenticated services.\n' +
      '      issues: write'
  ), 'FACTORY_JOB_PERMISSION_INVALID', 'live issue permission');

  rejectsBothFactoryEntryPoints(
    lockYamlSource.replace(
      '        id: policy_scan\n',
      '        id: policy_scan\n        shell: pwsh\n'
    ),
    'FACTORY_EXECUTION_SETTINGS_INVALID',
    'policy scan shell override'
  );
  rejectsBothFactoryEntryPoints(
    lockYamlSource.replace(
      '        id: policy_scan\n',
      '        id: policy_scan\n        continue-on-error: true\n'
    ),
    'FACTORY_EXECUTION_SETTINGS_INVALID',
    'policy scan error tolerance'
  );
  for (const [mutatedLock, name] of [
    [
      lockYamlSource.replace(
        '  threat-and-policy-scan:\n',
        '  threat-and-policy-scan:\n    container: alpine:3.20\n'
      ),
      'scan container'
    ],
    [
      lockYamlSource.replace(
        '  threat-and-policy-scan:\n',
        '  threat-and-policy-scan:\n    environment: production\n'
      ),
      'scan environment'
    ],
    [
      lockYamlSource.replace(
        '  threat-and-policy-scan:\n',
        '  threat-and-policy-scan:\n    defaults:\n      run:\n        shell: pwsh\n'
      ),
      'scan defaults'
    ],
    [
      lockYamlSource.replace(
        'jobs:\n',
        'defaults:\n  run:\n    shell: pwsh\njobs:\n'
      ),
      'workflow defaults'
    ]
  ]) {
    rejectsBothFactoryEntryPoints(
      mutatedLock,
      'FACTORY_EXECUTION_SETTINGS_INVALID',
      name
    );
  }
  rejectsBothFactoryEntryPoints(
    lockYamlSource.replace(
      /(\n  threat-and-policy-scan:\n[\s\S]*?\n)    runs-on: ubuntu-latest/,
      '$1    runs-on: ubuntu-24.04'
    ),
    'FACTORY_COMPILED_JOB_PLAN_INVALID',
    'scan runner override'
  );
  for (const disabledConclusionIf of ['always()', '${{ false }}']) {
    rejectsBothFactoryEntryPoints(
      lockYamlSource.replace(
        /(\n  conclusion:\n[\s\S]*?)    if: >\n(?: {6}.*\n)+?(?=    runs-on:)/,
        `$1    if: ${disabledConclusionIf}\n`
      ),
      'FACTORY_RUNTIME_ISOLATION_INVALID',
      `conclusion condition ${disabledConclusionIf}`
    );
  }
  for (const serializedObject of ['issue', 'workflow_run']) {
    rejectsBothFactoryEntryPoints(
      lockYamlSource.replace(
        '          FACTORY_MAIN_HEAD: ${{ github.sha }}',
        '          FACTORY_MAIN_HEAD: ${{ github.sha }}\n' +
          `          SERIALIZED_EVENT: \${{ toJSON(github.event.${serializedObject}) }}`
      ),
      'FACTORY_PUBLIC_INPUT_ISOLATION_INVALID',
      `${serializedObject} serialization`
    );
  }
  rejectsBothFactoryEntryPoints(
    lockYamlSource.replace(
      '  evaluate:\n',
      '  evaluate:\n    concurrency:\n      group: evaluate-${{ github.ref }}\n      cancel-in-progress: false\n'
    ),
    'FACTORY_CONCURRENCY_INVALID',
    'non-conclusion job concurrency'
  );
  rejectsBothFactoryEntryPoints(
    lockYamlSource.replace(
      '  GH_AW_OTLP_IF_MISSING: ignore\n',
      '  GH_AW_OTLP_IF_MISSING: ignore\n  NODE_TLS_REJECT_UNAUTHORIZED: "0"\n'
    ),
    'FACTORY_PUBLIC_TELEMETRY_INVALID',
    'workflow env extra key'
  );
  for (const [name, from, to] of [
    [
      'evaluate script',
      '          FACTORY_GHAW_MODE="${FACTORY_GHAW_MODE:-shadow}"',
      '          FACTORY_GHAW_MODE="tampered"'
    ],
    [
      'policy install script',
      '          npm ci --ignore-scripts',
      '          npm ci --ignore-scripts\n          echo tampered'
    ],
    [
      'policy scan script',
      '          echo "scan_verified=true" >> "$GITHUB_OUTPUT"',
      '          echo "scan_tampered=true" >> "$GITHUB_OUTPUT"'
    ],
    [
      'persist script',
      '          ACTUAL_OID="0000000000000000000000000000000000000000"',
      '          ACTUAL_OID="1111111111111111111111111111111111111111"'
    ]
  ]) {
    rejectsBothFactoryEntryPoints(
      lockYamlSource.replace(from, to),
      'FACTORY_DETERMINISTIC_PLAN_INVALID',
      name
    );
  }
  for (const [name, mutatedLock] of [
    [
      'policy install env override',
      lockYamlSource.replace(
        '      - name: Install locked policy-scan dependencies\n',
        '      - name: Install locked policy-scan dependencies\n' +
          '        env:\n          NODE_TLS_REJECT_UNAUTHORIZED: "0"\n'
      )
    ],
    [
      'policy install if override',
      lockYamlSource.replace(
        '      - name: Install locked policy-scan dependencies\n',
        '      - name: Install locked policy-scan dependencies\n        if: false\n'
      )
    ],
    [
      'policy install env trailing space',
      lockYamlSource.replace(
        '          test -d node_modules/yaml\n',
        '          test -d node_modules/yaml \n'
      )
    ],
    [
      'action input trailing space',
      lockYamlSource.replace(
        '          node-version: 26.13.1\n',
        '          node-version: 26.13.1 \n'
      )
    ]
  ]) {
    rejectsBothFactoryEntryPoints(
      mutatedLock,
      name.includes('trailing') ? 'INVALID_LOCK_YAML' : 'FACTORY_COMPILED_JOB_PLAN_INVALID',
      name
    );
  }

  assert.equal(lockYamlSource.includes('Checkout PR branch'), false);
  assert.equal(lockYamlSource.includes('merge-pull-request'), false);
  assert.equal(lockYamlSource.includes('COPILOT_GITHUB_TOKEN: $' + '{{ secrets.'), false);
  assert.equal(lockYamlSource.includes(
    '"name":"work-queue","tools":["work_queue_read"]'), false);
  assert.equal(lockYamlSource.includes('"name":"github","tools":'), false);
  assert.match(markdownSource, /\ntools:\n  edit: false\n  bash: \[\]\n  cli-proxy: false\n  github: false\n/);
  assert.match(lockYamlSource,
    /workflow_run:[\s\S]*?branches:\n      - main\n      - gh-readonly-queue\/main\/\*\*\n      - u\/\*\*\n      - copilot\/\*\*\n      - dependabot\/\*\*\n      - renovate\/\*\*\n      - feature\/\*\*\n      - fix\/\*\*\n      - build\/\*\*\n      - chore\/\*\*\n      - docs\/\*\*\n      - release\/\*\*/);
  assert.equal(lockYamlSource.includes('handle_detection_runs.cjs'), false);
  assert.equal(/conclusion:[\s\S]*?permissions:\n(?: {6}.*\n)*? {6}issues: write/.test(
    lockYamlSource), false);
  assert.match(lockYamlSource,
    /jobs:[\s\S]*?\n  evaluate:[\s\S]*?FACTORY_GHAW_MODE/);
  assert.match(lockYamlSource, /protocol: "v3"/);
  assert.match(lockYamlSource,
    /\n  agent:[\s\S]*?\n    if: >\n[\s\S]*?\(false\)/);

  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      "github.repository == 'Jamula/SoftwareFactory'",
      "github.repository == 'example.invalid/consumer'"
    )).reason,
    'FACTORY_RUNTIME_ISOLATION_INVALID'
  );
  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      '      group: "gh-aw-conclusion-factory-orchestrator-${{ github.ref }}"',
      '      group: "gh-aw-conclusion-factory-orchestrator-${{ github.run_id }}"'
    )).reason,
    'FACTORY_CONCURRENCY_INVALID'
  );
  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      '      id-token: none # Deny access to id-token.',
      '      id-token: write # Deny access to id-token.'
    )).reason,
    'AGENT_JOB_WRITE_PERMISSION'
  );
  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      '          GITHUB_TOKEN: $' + '{{ secrets.GITHUB_TOKEN }}\n        run: |',
      '          GITHUB_TOKEN: $' + '{{ secrets.GITHUB_TOKEN }}\n' +
        '          GITHUB_MCP_SERVER_TOKEN: $' +
        '{{ secrets.GH_AW_GITHUB_MCP_SERVER_TOKEN }}\n        run: |'
    )).reason,
    'FACTORY_TOOL_CONFIG_INVALID'
  );
  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      '      GH_AW_HEAD_SHA: $' +
        '{{ github.event.workflow_run.head_sha }}',
      '      GH_AW_HEAD_SHA: $' +
        "{{ github.event.issue['title'] }}"
    )).reason,
    'FACTORY_PUBLIC_INPUT_ISOLATION_INVALID'
  );
  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      '          persist-credentials: false',
      '          persist-credentials: true'
    )).reason,
    'CHECKOUT_CREDENTIALS_PERSISTED'
  );
  assert.equal(
    verifyEventTriggerMatrix(lockYamlSource.replace(
      '        run: bash "${RUNNER_TEMP}/gh-aw/actions/mask_otlp_headers.sh"',
      '        run: echo "${{ github.sha }}"'
    )).reason,
    'UNSAFE_RUN_INTERPOLATION'
  );
});

test('executes tracked evaluate, scan, and persistence scripts across fresh runners', async () => {
  const trackedLock = readFileSync(
    resolve(repoRoot, '.github/workflows/factory-orchestrator.lock.yml'),
    'utf8'
  ).replace(/\r\n/g, '\n');
  const scriptFrom = (pattern) => {
    const match = pattern.exec(trackedLock);
    assert.ok(match !== null);
    return match[1].split('\n').map(line => line.slice(10)).join('\n');
  };
  const evalScript = scriptFrom(
    /name: Verify gh-aw workflow lock and execute shadow evaluation[\s\S]*?run: \|\n((?: {10}.*\n)+)/
  );
  const scanScript = scriptFrom(
    /id: policy_scan\n {8}run: \|\n((?: {10}.*\n)+)/
  );
  const persistScript = scriptFrom(
    /name: Persist journal snapshot to refs\/heads\/work-queue via non-force CAS[\s\S]*?run: \|\n((?: {10}.*\n)+)/
  );
  const surfaceScript = scriptFrom(
    /name: Surface shadow evaluation outcome after checkpoint persistence[\s\S]*?run: \|\n((?: {10}.*\n)+)/
  );
  assert.equal(
    computeNormalizedScriptSha256(evalScript),
    PINNED_FACTORY_GHAW_EVALUATE_RUN_SHA256
  );
  assert.equal(
    computeNormalizedScriptSha256(scanScript),
    PINNED_FACTORY_POLICY_SCAN_RUN_SHA256
  );
  assert.equal(
    computeNormalizedScriptSha256(persistScript),
    PINNED_FACTORY_GHAW_PERSIST_RUN_SHA256
  );
  assert.match(evalScript, /FACTORY_GHAW_MODE/);
  assert.match(evalScript, /reconcileShadowOrchestratorRun/);
  assert.match(evalScript, /HANDOFF_FILE/);
  assert.doesNotMatch(scanScript, /npm ci/);

  const tmpDir = mkdtempSync(join(repoRoot, '.gh-aw-verifier-integration-'));
  let brokerServer = null;
  try {
    const originDir = join(tmpDir, 'origin.git');
    const workDir = join(tmpDir, 'work');
    const brokerDir = join(tmpDir, 'broker');
    mkdirSync(originDir);
    mkdirSync(workDir);
    mkdirSync(brokerDir);
    const git = (cwd, args, options = {}) =>
      spawnSync('git', args, {cwd, encoding: 'utf8', ...options});
    const gitOk = (cwd, args, options = {}) => {
      const result = git(cwd, args, options);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    gitOk(originDir, ['init', '--bare', '-q']);
    gitOk(workDir, ['init', '-q']);
    gitOk(workDir, ['config', 'user.name', 'test']);
    gitOk(workDir, ['config', 'user.email', 'test@users.noreply.github.com']);
    gitOk(workDir, ['remote', 'add', 'origin', originDir]);
    writeFileSync(join(workDir, 'seed.txt'), 'trusted seed\n', 'utf8');
    gitOk(workDir, ['add', 'seed.txt']);
    gitOk(workDir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'seed']);
    const trustedHead = gitOk(workDir, ['rev-parse', 'HEAD']);
    assert.match(trustedHead, /^[a-f0-9]{40}$/);

    const unrelatedLease = '{"schemaVersion":1,"activeLeases":["lane-alpha"]}\n';
    const unrelatedReceipt =
      '{"schemaVersion":1,"receipts":["receipt-001"]}\n';
    const leaseBlob = gitOk(workDir, ['hash-object', '-w', '--stdin'], {
      input: unrelatedLease
    });
    const receiptBlob = gitOk(workDir, ['hash-object', '-w', '--stdin'], {
      input: unrelatedReceipt
    });
    const seedIndex = join(tmpDir, 'seed.index');
    const seedGitEnv = {...process.env, GIT_INDEX_FILE: seedIndex};
    gitOk(workDir, [
      'update-index', '--add', '--cacheinfo',
      `100644,${leaseBlob},state/work-queue-leases.json`
    ], {env: seedGitEnv});
    gitOk(workDir, [
      'update-index', '--add', '--cacheinfo',
      `100644,${receiptBlob},ledger/dispatch-receipts.json`
    ], {env: seedGitEnv});
    const seedTree = gitOk(workDir, ['write-tree'], {env: seedGitEnv});
    const seedCommit = gitOk(workDir, [
      '-c', 'commit.gpgsign=false', 'commit-tree', seedTree,
      '-m', 'seed unrelated queue files'
    ]);
    gitOk(workDir, [
      'push', '-q', 'origin', `${seedCommit}:refs/heads/work-queue`
    ]);

    gitOk(brokerDir, ['init', '-q']);
    gitOk(brokerDir, ['config', 'user.name', 'broker']);
    gitOk(brokerDir, ['config', 'user.email', 'broker@users.noreply.github.com']);
    gitOk(brokerDir, ['remote', 'add', 'origin', originDir]);
    brokerServer = createServer((req, res) => {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        const payload = JSON.parse(raw);
        const fetched = git(
          brokerDir,
          ['fetch', '-q', '--no-tags', 'origin', 'refs/heads/work-queue']
        );
        const currentOid = fetched.status === 0
          ? gitOk(brokerDir, ['rev-parse', 'FETCH_HEAD'])
          : '0'.repeat(40);
        if (payload.ref !== 'refs/heads/work-queue' ||
            currentOid !== payload.expectedOid) {
          res.writeHead(409, {'content-type': 'application/json'});
          res.end(JSON.stringify({ok: false, reason: 'CAS_CONFLICT', currentOid}));
          return;
        }
        const indexPath = join(tmpDir, 'broker.index');
        rmSync(indexPath, {force: true});
        const indexEnv = {...process.env, GIT_INDEX_FILE: indexPath};
        if (currentOid !== '0'.repeat(40)) {
          gitOk(brokerDir, ['read-tree', currentOid], {env: indexEnv});
        }
        for (const [path, content] of Object.entries(payload.files)) {
          const blob = gitOk(brokerDir, ['hash-object', '-w', '--stdin'], {
            input: content
          });
          gitOk(brokerDir, [
            'update-index', '--add', '--cacheinfo',
            `100644,${blob},${path}`
          ], {env: indexEnv});
        }
        const treeOid = gitOk(brokerDir, ['write-tree'], {env: indexEnv});
        const commitArgs = [
          '-c', 'commit.gpgsign=false', 'commit-tree', treeOid
        ];
        if (currentOid !== '0'.repeat(40)) {
          commitArgs.push('-p', currentOid);
        }
        commitArgs.push('-m', 'chore(work-queue): broker CAS update');
        const nextOid = gitOk(brokerDir, commitArgs);
        const pushed = git(brokerDir, [
          'push', '-q', 'origin', `${nextOid}:refs/heads/work-queue`
        ]);
        if (pushed.status !== 0) {
          res.writeHead(409, {'content-type': 'application/json'});
          res.end(JSON.stringify({ok: false, reason: 'CAS_CONFLICT'}));
          return;
        }
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({
          ok: true,
          ref: 'refs/heads/work-queue',
          previousOid: currentOid,
          treeOid,
          oid: nextOid
        }));
      });
    });
    await new Promise(resolveListen =>
      brokerServer.listen(0, '127.0.0.1', resolveListen)
    );
    const brokerUrl =
      `http://127.0.0.1:${brokerServer.address().port}/work-queue-cas`;

    const mockFetchPath = join(tmpDir, 'mock-fetch.mjs');
    writeFileSync(mockFetchPath, [
      `const mainSha = ${JSON.stringify(trustedHead)};`,
      'const apiBase = "https://api.github.com/repos/Jamula/SoftwareFactory";',
      'const json = body => new Response(JSON.stringify(body), {' +
        'status: 200, headers: {"content-type": "application/json"}});',
      'globalThis.fetch = async rawUrl => {',
      '  const url = String(rawUrl);',
      '  if (url === apiBase) return json({' +
        'id: 1471342715, full_name: "Jamula/SoftwareFactory", fork: false});',
      '  if (url === apiBase + "/branches/main") return json({' +
        'name: "main", protected: true, commit: {sha: mainSha}});',
      '  if (url.startsWith(apiBase + "/issues?")) return json([]);',
      '  if (url.startsWith(apiBase + "/pulls?")) return json([]);',
      '  if (url === apiBase + "/issues/5" && ' +
        'process.env.FACTORY_TEST_ISSUE_RATE_LIMIT === "true") ' +
        'return new Response("rate limit", {status: 429});',
      '  if (url === apiBase + "/issues/5") return json({' +
        'number: 5, state: "open", repository_url: apiBase});',
      '  return new Response("unexpected url: " + url, {status: 404});',
      '};'
    ].join('\n'), 'utf8');

    const parseOutputs = text => Object.fromEntries(
      text.trim().split('\n').filter(Boolean).map(line => {
        const separator = line.indexOf('=');
        return [line.slice(0, separator), line.slice(separator + 1)];
      })
    );
    const gitEnv = {
      GIT_DIR: join(workDir, '.git'),
      GIT_WORK_TREE: workDir
    };
    const baseEnv = {
      ...process.env,
      ...gitEnv,
      NODE_OPTIONS: `--import=${pathToFileURL(mockFetchPath).href}`,
      FACTORY_GHAW_ENABLED: 'true',
      FACTORY_EXPECTED_WORKFLOW_PATH:
        '.github/workflows/factory-orchestrator.lock.yml',
      GITHUB_REPOSITORY: 'Jamula/SoftwareFactory',
      GITHUB_REPOSITORY_ID: '1471342715',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REF_PROTECTED: 'true',
      GITHUB_WORKFLOW_REF:
        'Jamula/SoftwareFactory/.github/workflows/' +
        'factory-orchestrator.lock.yml@refs/heads/main',
      GITHUB_WORKFLOW_SHA: trustedHead,
      GITHUB_SHA: trustedHead,
      GITHUB_RUN_ID: '46100001',
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      FACTORY_GHAW_MODE: 'shadow',
      FACTORY_ISSUE_NUMBER: '5',
      FACTORY_PULL_NUMBER: '',
      FACTORY_PULL_HEAD: '',
      FACTORY_WORKFLOW_RUN_ID: '',
      FACTORY_CHECK_HEAD: '',
      FACTORY_WORKFLOW_HEAD_REPO_ID: '',
      FACTORY_MAIN_HEAD: trustedHead
    };
    const runEval = (runnerDir, extraEnv = {}, prepare = () => {}) => {
      mkdirSync(runnerDir, {recursive: true});
      prepare(runnerDir);
      const outputPath = join(runnerDir, 'github-output.txt');
      writeFileSync(outputPath, '', 'utf8');
      const run = spawnSync('bash', ['-c', evalScript], {
        cwd: repoRoot,
        env: {
          ...baseEnv,
          ...extraEnv,
          RUNNER_TEMP: runnerDir,
          GITHUB_OUTPUT: outputPath
        },
        encoding: 'utf8'
      });
      return {run, outputPath, runnerDir};
    };

    const smoke = runEval(join(tmpDir, 'smoke'), {
      FACTORY_GHAW_MODE: 'smoke'
    });
    assert.equal(smoke.run.status, 0, smoke.run.stderr);
    assert.match(smoke.run.stdout, /SHADOW_PLAN/);
    const verifyOnly = runEval(join(tmpDir, 'verify'), {
      FACTORY_GHAW_MODE: 'verify-lock'
    });
    assert.equal(verifyOnly.run.status, 0, verifyOnly.run.stderr);
    assert.doesNotMatch(verifyOnly.run.stdout, /SHADOW_PLAN/);
    const unsupportedMode = runEval(join(tmpDir, 'unsupported'), {
      FACTORY_GHAW_MODE: 'live-dispatch'
    });
    assert.notEqual(unsupportedMode.run.status, 0);

    const zeroSnapshot = runEval(
      join(tmpDir, 'zero-snapshot'),
      {},
      runnerDir => writeFileSync(
        join(runnerDir, 'factory-event-journal-snapshot.json'),
        '',
        'utf8'
      )
    );
    assert.notEqual(zeroSnapshot.run.status, 0);

    const zeroCursor = runEval(
      join(tmpDir, 'zero-cursor'),
      {},
      runnerDir => writeFileSync(
        join(runnerDir, 'factory-recovery-cursor.json'),
        '',
        'utf8'
      )
    );
    assert.notEqual(zeroCursor.run.status, 0);

    const invalidCursor = runEval(
      join(tmpDir, 'invalid-cursor'),
      {},
      runnerDir => writeFileSync(
        join(runnerDir, 'factory-recovery-cursor.json'),
        JSON.stringify({schemaVersion: 1, pullCursor: -1}),
        'utf8'
      )
    );
    assert.notEqual(invalidCursor.run.status, 0);

    const oversizedCursor = runEval(
      join(tmpDir, 'oversized-cursor'),
      {},
      runnerDir => writeFileSync(
        join(runnerDir, 'factory-recovery-cursor.json'),
        'x'.repeat(4097),
        'utf8'
      )
    );
    assert.notEqual(oversizedCursor.run.status, 0);

    const blockedEval = runEval(
      join(tmpDir, 'blocked-no-checkpoint'),
      {GITHUB_SHA: 'b'.repeat(40)}
    );
    assert.notEqual(blockedEval.run.status, 0);
    assert.match(blockedEval.run.stdout, /"reason":"TRUST_UNKNOWN"/);
    assert.equal(existsSync(join(
      blockedEval.runnerDir,
      'factory-work-queue-handoff.json'
    )), false);
    const blockedOutputs = parseOutputs(
      readFileSync(blockedEval.outputPath, 'utf8')
    );
    assert.equal(blockedOutputs.evaluation_completed, 'false');
    assert.equal(blockedOutputs.handoff_sha256, undefined);

    const scanOutput = join(tmpDir, 'scan-output.txt');
    writeFileSync(scanOutput, '', 'utf8');
    const scanRun = spawnSync('bash', ['-c', scanScript], {
      cwd: repoRoot,
      env: {...process.env, GITHUB_OUTPUT: scanOutput},
      encoding: 'utf8'
    });
    assert.equal(scanRun.status, 0, scanRun.stderr);
    assert.equal(
      readFileSync(scanOutput, 'utf8').trim(),
      'scan_verified=true'
    );

    const workQueueOid = () =>
      gitOk(originDir, ['--git-dir', originDir, 'rev-parse', 'refs/heads/work-queue']);
    const runPersist = async ({
      evaluation,
      persistEnabled = false,
      workQueueBrokerUrl = ''
    } = {}) => {
      assert.ok(evaluation);
      const outputs = parseOutputs(readFileSync(evaluation.outputPath, 'utf8'));
      const persistRunner = mkdtempSync(join(tmpDir, 'persist-'));
      mkdirSync(join(persistRunner, 'factory-handoff'), {recursive: true});
      copyFileSync(
        join(evaluation.runnerDir, 'factory-work-queue-handoff.json'),
        join(
          persistRunner,
          'factory-handoff',
          'factory-work-queue-handoff.json'
        )
      );
      try {
        const {stdout, stderr} = await execFileAsync('bash', [
          '-c', persistScript
        ], {
          cwd: repoRoot,
          env: {
            ...process.env,
            ...gitEnv,
            GITHUB_ACTIONS: 'false',
            RUNNER_TEMP: persistRunner,
            FACTORY_GHAW_PERSIST_ENABLED: String(persistEnabled),
            FACTORY_WORK_QUEUE_BROKER_URL: workQueueBrokerUrl,
            EXPECTED_HANDOFF_SHA256: outputs.handoff_sha256,
            EXPECTED_WORK_QUEUE_OID: outputs.expected_work_queue_oid
          }
        });
        return {status: 0, stdout, stderr, persistRunner};
      } catch (error) {
        return {
          status: error.code ?? 1,
          stdout: error.stdout ?? '',
          stderr: error.stderr ?? '',
          persistRunner
        };
      }
    };

    const runnerOne = join(tmpDir, 'runner-one');
    const firstEval = runEval(runnerOne);
    assert.equal(firstEval.run.status, 0, firstEval.run.stderr);
    assert.match(firstEval.run.stdout, /"reconciled":true/);
    assert.match(firstEval.run.stdout, /"reason":"SHADOW_RECONCILED"/);

    const initialWorkQueueOid = workQueueOid();
    const stagedPersist = await runPersist({evaluation: firstEval});
    assert.equal(stagedPersist.status, 0, stagedPersist.stderr);
    assert.match(stagedPersist.stdout, /"staged":true/);
    assert.match(stagedPersist.stdout, /"reason":"CAS_CANDIDATE_STAGED"/);
    assert.equal(workQueueOid(), initialWorkQueueOid);
    const stagedCandidate = JSON.parse(readFileSync(join(
      stagedPersist.persistRunner,
      'factory-work-queue-staged',
      'work-queue-cas-staged.json'
    ), 'utf8'));
    assert.deepEqual(stagedCandidate, {
      schemaVersion: 1,
      protocol: 'v3',
      staged: true,
      ref: 'refs/heads/work-queue',
      expectedOid: initialWorkQueueOid,
      expectedTreeOid: stagedCandidate.expectedTreeOid,
      handoffSha256: parseOutputs(
        readFileSync(firstEval.outputPath, 'utf8')
      ).handoff_sha256
    });
    assert.match(stagedCandidate.expectedTreeOid, /^[a-f0-9]{40}$/);

    const missingBrokerPersist = await runPersist({
      evaluation: firstEval,
      persistEnabled: true
    });
    assert.notEqual(missingBrokerPersist.status, 0);
    assert.match(
      `${missingBrokerPersist.stdout}\n${missingBrokerPersist.stderr}`,
      /BROKER_UNCONFIGURED/
    );
    assert.equal(workQueueOid(), initialWorkQueueOid);

    const firstPersist = await runPersist({
      evaluation: firstEval,
      persistEnabled: true,
      workQueueBrokerUrl: brokerUrl
    });
    assert.equal(firstPersist.status, 0, firstPersist.stderr);
    assert.equal(
      spawnSync('git', [
        '--git-dir', originDir, 'show',
        'refs/heads/work-queue:state/work-queue-leases.json'
      ], {encoding: 'utf8'}).stdout,
      unrelatedLease
    );
    assert.equal(
      spawnSync('git', [
        '--git-dir', originDir, 'show',
        'refs/heads/work-queue:ledger/dispatch-receipts.json'
      ], {encoding: 'utf8'}).stdout,
      unrelatedReceipt
    );

    const stalePersist = await runPersist({
      evaluation: firstEval,
      persistEnabled: true,
      workQueueBrokerUrl: brokerUrl
    });
    assert.notEqual(stalePersist.status, 0);
    assert.match(
      `${stalePersist.stdout}\n${stalePersist.stderr}`,
      /CAS_CONFLICT|CAS conflict|expected .* actual/i
    );

    const freshReplay = runEval(join(tmpDir, 'runner-two'));
    assert.equal(freshReplay.run.status, 0, freshReplay.run.stderr);
    assert.doesNotMatch(freshReplay.run.stdout, /"reconciled":true/);
    assert.match(freshReplay.run.stdout, /"reconciled":false/);
    assert.match(freshReplay.run.stdout, /"reason":"DUPLICATE_DELIVERY"/);

    const retryRunId = 'retry-checkpoint-1';
    const blockedWithCheckpoint = runEval(
      join(tmpDir, 'blocked-with-checkpoint'),
      {
        FACTORY_TEST_ISSUE_RATE_LIMIT: 'true',
        GITHUB_RUN_ID: retryRunId
      }
    );
    assert.equal(blockedWithCheckpoint.run.status, 0, blockedWithCheckpoint.run.stderr);
    assert.match(blockedWithCheckpoint.run.stdout, /"reconciled":false/);
    assert.match(blockedWithCheckpoint.run.stdout, /"reason":"EVIDENCE_UNKNOWN"/);
    const checkpointOutputs = parseOutputs(
      readFileSync(blockedWithCheckpoint.outputPath, 'utf8')
    );
    assert.equal(checkpointOutputs.evaluation_completed, 'false');
    assert.equal(checkpointOutputs.evaluation_reason, 'EVIDENCE_UNKNOWN');
    assert.match(checkpointOutputs.handoff_sha256, /^[a-f0-9]{64}$/);
    const checkpointHandoff = JSON.parse(readFileSync(join(
      blockedWithCheckpoint.runnerDir,
      'factory-work-queue-handoff.json'
    ), 'utf8'));
    const checkpointRetry = checkpointHandoff.snapshot.entries.find(
      entry => entry.deliveryId === retryRunId
    );
    assert.ok(checkpointRetry);
    assert.equal(checkpointRetry.completed, false);
    assert.ok(Number.isSafeInteger(checkpointRetry.retryAfter));

    const retryPersist = await runPersist({
      evaluation: blockedWithCheckpoint,
      persistEnabled: true,
      workQueueBrokerUrl: brokerUrl
    });
    assert.equal(retryPersist.status, 0, retryPersist.stderr);
    const persistedRetrySnapshot = JSON.parse(gitOk(originDir, [
      '--git-dir', originDir, 'show',
      'refs/heads/work-queue:state/event-journal-snapshot.json'
    ]));
    const persistedRetry = persistedRetrySnapshot.entries.find(
      entry => entry.deliveryId === retryRunId
    );
    assert.ok(persistedRetry);
    assert.equal(persistedRetry.completed, false);
    assert.equal(persistedRetry.retryAfter, checkpointRetry.retryAfter);

    const surfaceFailure = spawnSync('bash', ['-c', surfaceScript], {
      cwd: repoRoot,
      env: {
        ...process.env,
        FACTORY_EVALUATION_COMPLETED:
          checkpointOutputs.evaluation_completed,
        FACTORY_EVALUATION_REASON: checkpointOutputs.evaluation_reason
      },
      encoding: 'utf8'
    });
    assert.notEqual(surfaceFailure.status, 0);
    assert.match(
      `${surfaceFailure.stdout}\n${surfaceFailure.stderr}`,
      /blocked after verified checkpoint persistence: EVIDENCE_UNKNOWN/
    );

    const freshRetry = runEval(
      join(tmpDir, 'fresh-retry-runner'),
      {
        FACTORY_TEST_ISSUE_RATE_LIMIT: 'true',
        GITHUB_RUN_ID: retryRunId
      }
    );
    assert.equal(freshRetry.run.status, 0, freshRetry.run.stderr);
    assert.match(freshRetry.run.stdout, /"reconciled":false/);
    assert.match(freshRetry.run.stdout, /"reason":"CLAIM_PENDING"/);
    const freshRetryHandoff = JSON.parse(readFileSync(join(
      freshRetry.runnerDir,
      'factory-work-queue-handoff.json'
    ), 'utf8'));
    const restoredRetry = freshRetryHandoff.snapshot.entries.find(
      entry => entry.deliveryId === retryRunId
    );
    assert.ok(restoredRetry);
    assert.equal(restoredRetry.completed, false);
    assert.equal(restoredRetry.retryAfter, persistedRetry.retryAfter);
  } finally {
    if (brokerServer !== null) {
      await new Promise(resolveClose => brokerServer.close(resolveClose));
    }
    rmSync(tmpDir, {recursive: true, force: true});
  }
});
