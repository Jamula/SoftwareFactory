import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isTargetGitObjectId} from '../engineering-factory/consumer-onboarding.mjs';
import {
  evaluateAutonomousStage0,
  planAutonomousStage1Wiring
} from './autonomous-onboarding.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 8;
const MAX_ITEMS = 256;
const sha40 = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const repoSlug = value => typeof value === 'string' &&
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const plain = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const nextPage = response => /\brel="next"/.test(response.headers.get('link') ?? '');

const incomplete = (reason = 'DISCOVERY_INVENTORY_INCOMPLETE', extra = {}) =>
  Object.freeze({valid: false, ready: false, reason, ...extra});

const blockedCollectorResult = reason => Object.freeze({
  valid: false,
  ready: false,
  reason,
  stage0: Object.freeze({valid: false, ready: false, reason}),
  stage1: null
});

async function readJson(response) {
  if (!response?.body) throw new Error('READ_FAILED');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf8', {fatal: true});
  let size = 0;
  let raw = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('RESPONSE_LIMIT');
      raw += decoder.decode(value, {stream: true});
    }
    raw += decoder.decode();
    return JSON.parse(raw);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function getJson(request, url, allow404 = false) {
  const response = await request(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28'
    }
  });
  if (response.status === 404 && allow404) {
    const body = await readJson(response);
    return body?.message === 'Branch not protected'
      ? {present: false, value: null, response}
      : incomplete();
  }
  if (!response.ok) throw new Error('DISCOVERY_INVENTORY_INCOMPLETE');
  return {present: true, value: await readJson(response), response};
}

async function getPages(request, url) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const separator = url.includes('?') ? '&' : '?';
    const current = await getJson(request, `${url}${separator}per_page=100&page=${page}`);
    if (!Array.isArray(current.value)) throw new Error('DISCOVERY_INVENTORY_INCOMPLETE');
    items.push(...current.value);
    if (items.length > MAX_ITEMS) throw new Error('DISCOVERY_INVENTORY_INCOMPLETE');
    if (!nextPage(current.response)) return items;
  }
  throw new Error('DISCOVERY_INVENTORY_INCOMPLETE');
}

async function getStablePages(request, url) {
  const first = await getPages(request, url);
  const second = await getPages(request, url);
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    throw new Error('DISCOVERY_INVENTORY_INCOMPLETE');
  }
  return first;
}

function addCheck(checks, name, appId) {
  const previous = checks.get(name);
  if (previous !== undefined && previous !== appId) return false;
  checks.set(name, appId);
  return true;
}

function normalizeRulesetDetails(details) {
  const byId = new Map();
  for (const item of details) {
    if (!plain(item) || !positive(item.id) ||
        !Array.isArray(item.bypass_actors) || item.bypass_actors.length !== 0 ||
        byId.has(item.id)) return null;
    byId.set(item.id, item);
  }
  return byId;
}

function normalizeProtection(rulesets, classic, branchProtected, ruleDetails) {
  const details = normalizeRulesetDetails(ruleDetails);
  if (!details) return null;
  const checks = new Map();
  let approvals = 0;
  let strictUpToDate = false;
  let squashMergeQueue = false;
  for (const rule of rulesets) {
    if (!plain(rule)) return null;
    if (['pull_request', 'required_status_checks', 'merge_queue'].includes(rule.type) &&
        !details.has(rule.ruleset_id)) return null;
    if (rule.type === 'merge_queue') {
      if (rule.parameters?.merge_method !== 'SQUASH') return null;
      squashMergeQueue = true;
    }
    if (rule.type === 'pull_request') {
      const count = rule.parameters?.required_approving_review_count;
      if (!Number.isSafeInteger(count) || count < 0) return null;
      approvals = Math.max(approvals, count);
    }
    if (rule.type === 'required_status_checks') {
      strictUpToDate ||= rule.parameters?.strict_required_status_checks_policy === true;
      if (!Array.isArray(rule.parameters?.required_status_checks)) return null;
      for (const check of rule.parameters.required_status_checks) {
        if (typeof check?.context !== 'string' || !positive(check.integration_id)) return null;
        if (!addCheck(checks, check.context, check.integration_id)) return null;
      }
    }
  }
  if (classic.present) {
    const protection = classic.value;
    if (!plain(protection)) return null;
    const legacy = protection.required_status_checks;
    strictUpToDate ||= legacy?.strict === true;
    for (const check of legacy?.checks ?? []) {
      if (typeof check?.context !== 'string' || !positive(check.app_id)) return null;
      if (!addCheck(checks, check.context, check.app_id)) return null;
    }
    const review = protection.required_pull_request_reviews;
    const bypass = review?.bypass_pull_request_allowances;
    const reviewVerified = protection.enforce_admins?.enabled === true &&
      (!review || (plain(bypass) && Array.isArray(bypass.users) &&
        Array.isArray(bypass.teams) && Array.isArray(bypass.apps) &&
        bypass.users.length === 0 && bypass.teams.length === 0 &&
        bypass.apps.length === 0));
    if (review && !reviewVerified) return null;
    if (review && (typeof review.required_approving_review_count !== 'number' ||
        !Number.isSafeInteger(review.required_approving_review_count) ||
        review.required_approving_review_count < 0)) return null;
    approvals = Math.max(
      approvals,
      review?.required_approving_review_count ?? 0
    );
  }
  return {
    requiredChecks: [...checks].map(([name, appId]) => ({name, appId}))
      .sort((left, right) => left.name.localeCompare(right.name)),
    formalApprovedReview: approvals > 0,
    strictUpToDate,
    squashMergeQueue,
    mergeMethod: squashMergeQueue ? 'squash' : 'other',
    protected: branchProtected
  };
}

export async function collectPublicOnboardingMetadata({
  repository,
  repositoryId,
  request = fetch,
  classicProtectionEvidence,
  classicProtectionReaderApproved = false,
  nowMs = Date.now()
}) {
  if (!repoSlug(repository) || !positive(repositoryId) || !Number.isSafeInteger(nowMs)) {
    return incomplete();
  }
  const encodedRepository = repository.split('/').map(encodeURIComponent).join('/');
  const root = `https://api.github.com/repos/${encodedRepository}`;
  try {
    const identity = (await getJson(request, root)).value;
    if (!plain(identity) || identity.id !== repositoryId ||
        identity.full_name !== repository || identity.visibility !== 'public' ||
        typeof identity.default_branch !== 'string') {
      return incomplete('DISCOVERY_REPOSITORY_ID_MISMATCH');
    }
    const branch = encodeURIComponent(identity.default_branch);
    let classicProtection;
    if (classicProtectionEvidence !== undefined) {
      const supplied = classicProtectionEvidence;
      if (!plain(supplied) ||
          supplied.verified !== true ||
          supplied.repository !== repository ||
          supplied.repositoryId !== repositoryId ||
          supplied.defaultBranch !== identity.default_branch ||
          !Number.isSafeInteger(supplied.observedAtMs) ||
          supplied.observedAtMs > nowMs ||
          nowMs - supplied.observedAtMs > 300_000 ||
          !['absent', 'present'].includes(supplied.state) ||
          (supplied.state === 'absent' && supplied.protection !== null) ||
          (supplied.state === 'present' && !plain(supplied.protection))) {
        return incomplete('CLASSIC_PROTECTION_EVIDENCE_INVALID');
      }
      classicProtection = supplied.state === 'absent'
        ? {present: false, value: null}
        : {present: true, value: supplied.protection};
    } else if (!classicProtectionReaderApproved) {
      return incomplete('CLASSIC_PROTECTION_EVIDENCE_REQUIRED');
    }
    const [branchResult, rules, liveClassicProtection, milestones, issues, pulls] = await Promise.all([
      getJson(request, `${root}/branches/${branch}`),
      getStablePages(request, `${root}/rules/branches/${branch}`),
      classicProtection
        ? Promise.resolve(classicProtection)
        : getJson(request, `${root}/branches/${branch}/protection`, true),
      getStablePages(request, `${root}/milestones?state=open`),
      getStablePages(request, `${root}/issues?state=open`),
      getStablePages(request, `${root}/pulls?state=open`)
    ]);
    const classic = liveClassicProtection;
    if (!classic.present && classic.reason) return incomplete();
    const headSha = branchResult.value?.commit?.sha;
    const treeSha = branchResult.value?.commit?.commit?.tree?.sha;
    if (!isTargetGitObjectId(headSha) || !isTargetGitObjectId(treeSha) ||
        treeSha.length !== headSha.length ||
        branchResult.value?.name !== identity.default_branch) {
      return incomplete();
    }
    const rulesetIds = [...new Set(rules
      .filter(rule => ['pull_request', 'required_status_checks', 'merge_queue']
        .includes(rule?.type))
      .map(rule => rule?.ruleset_id))];
    if (rulesetIds.some(id => !positive(id))) return incomplete();
    const ruleDetails = await Promise.all(rulesetIds.map(id =>
      getJson(request, `${root}/rulesets/${id}`).then(result => result.value)));
    const tree = (await getJson(
      request,
      `${root}/git/trees/${treeSha}?recursive=1`
    )).value;
    if (!plain(tree) || tree.sha !== treeSha || tree.truncated !== false ||
        !Array.isArray(tree.tree) ||
        tree.tree.some(entry => !plain(entry) ||
          !['blob', 'tree', 'commit'].includes(entry.type) ||
          typeof entry.path !== 'string' || entry.path.length === 0 ||
          !isTargetGitObjectId(entry.sha) || entry.sha.length !== headSha.length)) {
      return incomplete();
    }
    const openIssues = issues.filter(issue => !Object.hasOwn(issue, 'pull_request'));
    const openIssueCounts = new Map();
    const openItemCounts = new Map();
    for (const item of issues) {
      if (!positive(item?.number) || item?.state !== 'open') return incomplete();
      const milestoneNumber = item?.milestone?.number;
      if (!positive(milestoneNumber)) continue;
      openItemCounts.set(milestoneNumber, (openItemCounts.get(milestoneNumber) ?? 0) + 1);
      if (!Object.hasOwn(item, 'pull_request')) {
        openIssueCounts.set(milestoneNumber, (openIssueCounts.get(milestoneNumber) ?? 0) + 1);
      }
    }
    if (milestones.some(item =>
      item.open_issues !== (openItemCounts.get(item.number) ?? 0))) return incomplete();
    const metadata = Object.freeze({
      repository,
      repositoryId,
      visibility: 'public',
      defaultBranch: identity.default_branch,
      headSha,
      treeSha,
      observedAtMs: nowMs,
      protection: normalizeProtection(
        rules, classic, branchResult.value.protected, ruleDetails
      ),
      existingFiles: Object.freeze(tree.tree
        .filter(entry => entry.type !== 'tree')
        .map(entry => entry.path)
        .filter(path =>
          path.toLowerCase() === 'codeowners' ||
          path.toLowerCase() === 'docs/codeowners' ||
          path.toLowerCase() === '.github' ||
          path.toLowerCase() === '.vscode' ||
          path.toLowerCase().startsWith('.github/') ||
          path.toLowerCase().startsWith('.vscode/'))),
      milestones: Object.freeze(milestones.map(item => Object.freeze({
        number: item.number,
        title: item.title,
        state: item.state,
        description: item.description ?? '',
        openIssues: openIssueCounts.get(item.number) ?? 0,
        closedIssues: item.closed_issues
      }))),
      issues: Object.freeze(openIssues.map(item => Object.freeze({
        number: item.number,
        title: item.title,
        state: item.state,
        milestoneNumber: item.milestone?.number ?? null,
        body: item.body ?? ''
      }))),
      openPullRequests: Object.freeze(pulls.map(item => Object.freeze({
        number: item.number,
        title: item.title,
        state: item.state,
        isDraft: item.draft === true,
        headRefName: item.head?.ref,
        headSha: item.head?.sha,
        baseRefName: item.base?.ref
      })))
    });
    const rerun = (await getJson(request, `${root}/branches/${branch}`)).value;
    if (rerun?.name !== identity.default_branch || rerun.commit?.sha !== headSha ||
        rerun.commit?.commit?.tree?.sha !== treeSha ||
        !metadata.protection ||
        metadata.milestones.some(item => !positive(item.number) ||
          !Number.isSafeInteger(item.openIssues) || item.state !== 'open') ||
        metadata.issues.some(item => !positive(item.number) || item.state !== 'open') ||
        metadata.openPullRequests.some(item => !positive(item.number) ||
          !sha40(item.headSha) || item.state !== 'open')) {
      return incomplete();
    }
    return Object.freeze({valid: true, ready: true, reason: 'PUBLIC_METADATA_COLLECTED', metadata});
  } catch {
    return incomplete();
  }
}

export function evaluateCollectedOnboarding({
  collected,
  evidenceJson,
  pinnedFactorySha,
  stackProfile,
  ownerAuthorized,
  nowMs = Date.now()
}) {
  if (collected?.valid !== true || typeof evidenceJson !== 'string' ||
      evidenceJson.length === 0 || evidenceJson.length > 16_384) {
    return incomplete();
  }
  let supplied;
  try {
    supplied = JSON.parse(evidenceJson);
  } catch {
    return incomplete();
  }
  if (!plain(supplied) || !plain(supplied.discovery) || !plain(supplied.evidence)) {
    return incomplete();
  }
  const metadata = collected.metadata;
  const discoveredRepository = {
    defaultBranch: metadata.defaultBranch,
    mergeMethod: metadata.protection.mergeMethod,
    checks: metadata.protection.requiredChecks,
    reviewers: supplied.discovery.reviewers,
    owners: supplied.discovery.owners,
    coverage: supplied.discovery.coverage,
    maxConcurrency: supplied.discovery.maxConcurrency,
    ...(Object.hasOwn(supplied.discovery, 'migrationFreezeClear')
      ? {migrationFreezeClear: supplied.discovery.migrationFreezeClear}
      : {}),
    ...(Object.hasOwn(supplied.discovery, 'requireExplicitApproval')
      ? {requireExplicitApproval: supplied.discovery.requireExplicitApproval}
      : {}),
    ...(Object.hasOwn(supplied.discovery, 'requireStrictUpToDate')
      ? {requireStrictUpToDate: supplied.discovery.requireStrictUpToDate}
      : {}),
    existingFiles: metadata.existingFiles
  };
  const stage0Input = {
    schemaVersion: 1,
    repository: metadata.repository,
    repositoryId: metadata.repositoryId,
    nowMs,
    maxAgeMs: 300_000,
    discovery: {
      repository: metadata.repository,
      repositoryId: metadata.repositoryId,
      headSha: metadata.headSha,
      observedAtMs: metadata.observedAtMs,
      pinnedFactorySha,
      stackProfile,
      mode: 'existing-repository',
      discoveredRepository,
      optInComponents: supplied.discovery.optInComponents ?? [],
      includeDependabot: supplied.discovery.includeDependabot ?? false,
      issueMilestoneAudit: {
        inventoryComplete: true,
        milestones: metadata.milestones,
        issues: metadata.issues,
        mutateConsumerMilestones: false
      }
    },
    evidence: {
      repository: {
        repository: metadata.repository,
        repositoryId: metadata.repositoryId,
        defaultBranch: metadata.defaultBranch,
        headSha: metadata.headSha,
        ownerAuthorized: ownerAuthorized === true,
        inventoryComplete: true,
        observedAtMs: metadata.observedAtMs
      },
      ruleset: {
        repository: metadata.repository,
        repositoryId: metadata.repositoryId,
        defaultBranch: metadata.defaultBranch,
        inventoryComplete: true,
        requiredChecks: metadata.protection.requiredChecks,
        formalApprovedReview: metadata.protection.formalApprovedReview,
        strictUpToDate: metadata.protection.strictUpToDate,
        squashMergeQueue: metadata.protection.squashMergeQueue,
        reviewers: supplied.discovery.reviewers,
        observedAtMs: metadata.observedAtMs
      },
      issues: {
        repository: metadata.repository,
        repositoryId: metadata.repositoryId,
        inventoryComplete: true,
        milestones: metadata.milestones,
        issues: metadata.issues,
        observedAtMs: metadata.observedAtMs
      },
      coverage: supplied.evidence.coverage,
      budget: supplied.evidence.budget,
      privacy: supplied.evidence.privacy
    }
  };
  const stage0 = evaluateAutonomousStage0(stage0Input);
  const stage1 = stage0.valid && stage0.ready
    ? planAutonomousStage1Wiring({stage0, evaluationNowMs: nowMs})
    : null;
  return Object.freeze({valid: Boolean(stage1?.valid), ready: Boolean(stage1?.ready), stage0, stage1});
}

export function writeReviewArtifacts(result, directory) {
  if (!result.stage0?.valid || !result.stage1?.valid ||
      !Array.isArray(result.stage1.plannedFiles)) {
    mkdirSync(directory, {recursive: true});
    writeFileSync(join(directory, 'report.json'),
      `${JSON.stringify({
        valid: false,
        ready: false,
        reason: result.stage1?.reason ??
          result.stage0?.reason ?? result.reason ?? 'DISCOVERY_INVENTORY_INCOMPLETE',
        remediationItems: result.stage0?.remediationItems ?? []
      }, null, 2)}\n`, 'utf8');
    return false;
  }
  mkdirSync(directory, {recursive: true});
  writeFileSync(join(directory, 'report.json'), `${JSON.stringify({
    valid: true,
    ready: true,
    stage0Reason: result.stage0.reason,
    stage1Reason: result.stage1.reason,
    repository: result.stage1.repository,
    repositoryId: result.stage1.repositoryId,
    classification: 'blocked-owner-action-required',
    stage0Ready: true,
    stage1DisabledPlanReady: true,
    liveActivation: false,
    liveMutations: 0,
    deployments: 0,
    copiedEngineFiles: result.stage1.copiedEngineFiles,
    overwrittenExistingFiles: result.stage1.overwrittenExistingFiles,
    gateRegressions: 0,
    plannedFileCount: result.stage1.plannedFiles.length,
    rollbackPlan: result.stage1.rollbackPlan,
    ownerGoGate: {
      ready: false,
      accepted: false,
      reason: 'LIVE_GO_TRANSITION_UNIMPLEMENTED',
      targetStage: 'live-autonomous-delivery'
    },
    hostingGate: {
      ready: false,
      accepted: false,
      reason: 'LIVE_HOSTED_CONSUMER_RECEIPT_REQUIRED',
      supportedTargetVisibility: 'public',
      privateTargetsSupported: false
    },
    readinessReport: result.stage0.readinessReport
  }, null, 2)}\n`, 'utf8');
  writeFileSync(join(directory, 'planned-files.json'),
    `${JSON.stringify({plannedFiles: result.stage1.plannedFiles}, null, 2)}\n`, 'utf8');
  return true;
}

export async function runCollector({
  environment = process.env,
  request = fetch,
  nowMs
} = {}) {
  let eventInputs = {};
  if (environment.GITHUB_EVENT_PATH) {
    try {
      const event = JSON.parse(readFileSync(environment.GITHUB_EVENT_PATH, 'utf8'));
      eventInputs = plain(event?.inputs) ? event.inputs : {};
    } catch {
      return false;
    }
  }
  const authenticatedRequest = (url, options) => request(url, {
    ...options,
    headers: {
      ...options.headers,
      ...(environment.TARGET_REPOSITORY_READ_TOKEN
        ? {authorization: `Bearer ${environment.TARGET_REPOSITORY_READ_TOKEN}`}
        : {}),
      'user-agent': 'softwarefactory-onboarding-collector'
    }
  });
  const evaluationEvidenceJson =
    environment.FACTORY_GHAW_ONBOARDING_EVALUATION_EVIDENCE ?? '';
  const dispatchOwnerAuthorized =
    eventInputs.owner_authorized === true ||
    eventInputs.owner_authorized === 'true';
  const dispatchRepository = eventInputs.target_repository;
  const dispatchRepositoryId = Number(eventInputs.target_repository_id);
  const targetRepository =
    environment.TARGET_REPOSITORY ?? dispatchRepository;
  const targetRepositoryId = Number(
    environment.TARGET_REPOSITORY_ID ?? eventInputs.target_repository_id
  );
  const targetMatchesDispatch =
    repoSlug(dispatchRepository) && positive(dispatchRepositoryId) &&
    targetRepository === dispatchRepository &&
    targetRepositoryId === dispatchRepositoryId;
  let result;
  if (!dispatchOwnerAuthorized) {
    result = blockedCollectorResult('ONBOARDING_OWNER_AUTHORIZATION_REQUIRED');
  } else if (!targetMatchesDispatch) {
    result = blockedCollectorResult('DISPATCH_TARGET_MISMATCH');
  }
  if (result) {
    const directory = join(
      environment.RUNNER_TEMP ?? '.',
      'softwarefactory-onboarding-review'
    );
    const ready = writeReviewArtifacts(result, directory);
    if (environment.GITHUB_OUTPUT) {
      appendFileSync(environment.GITHUB_OUTPUT, `ready=${ready}\n`, 'utf8');
    }
    return ready;
  }
  let classicProtectionEvidence;
  try {
    classicProtectionEvidence =
      JSON.parse(evaluationEvidenceJson)?.evidence?.classicProtection;
  } catch {
    classicProtectionEvidence = undefined;
  }
  const collected = await collectPublicOnboardingMetadata({
    repository: targetRepository,
    repositoryId: targetRepositoryId,
    request: authenticatedRequest,
    classicProtectionEvidence,
    classicProtectionReaderApproved:
      environment.TARGET_REPOSITORY_PROTECTION_READER_APPROVED === 'true' &&
        typeof environment.TARGET_REPOSITORY_READ_TOKEN === 'string' &&
        environment.TARGET_REPOSITORY_READ_TOKEN.length > 0,
    nowMs: nowMs ?? Date.now()
  });
  const evaluationNowMs = nowMs ?? Date.now();
  result = evaluateCollectedOnboarding({
    collected,
    evidenceJson: evaluationEvidenceJson,
    pinnedFactorySha:
      environment.PINNED_FACTORY_SHA ?? eventInputs.pinned_factory_sha,
    stackProfile: environment.STACK_PROFILE ?? eventInputs.stack_profile,
    ownerAuthorized: dispatchOwnerAuthorized,
    nowMs: evaluationNowMs
  });
  const directory = join(environment.RUNNER_TEMP ?? '.', 'softwarefactory-onboarding-review');
  const ready = writeReviewArtifacts(result, directory);
  if (environment.GITHUB_OUTPUT) {
    appendFileSync(environment.GITHUB_OUTPUT, `ready=${ready}\n`, 'utf8');
  }
  return ready;
}

export async function main(run = runCollector, processRef = process) {
  const ready = await run();
  if (!ready) processRef.exitCode = 1;
  return ready;
}

export async function runMainWhenInvoked({
  argv = process.argv,
  moduleUrl = import.meta.url,
  run = main
} = {}) {
  const script = argv?.[1];
  if (script && moduleUrl === pathToFileURL(script).href) {
    return run();
  }
  return false;
}

await runMainWhenInvoked();
