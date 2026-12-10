import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {
  ACTIVE_ISSUE_CLAIM_LABELS,
  ISSUE_READINESS_MAX_BATCH_SIZE,
  ISSUE_READINESS_MAX_BODY_BYTES,
  ISSUE_READINESS_REASON_CODES,
  PRIMARY_ISSUE_CLAIM_LABEL,
  auditRepositoryIssueReadiness,
  buildIssueClaimStampPayload,
  evaluateIssueReadiness,
  evaluateUniversalIssueClaim,
  hasSubstantiveIssueReadinessContent,
  isIssueReadinessPlaceholder,
  normalizeIssueReadinessHeading,
  normalizeIssueReadinessMarkup,
  parseIssueReadinessSections,
  readAutonomousIssueIdentity,
  readIssueIdentity,
  reconcileAutonomousIssueTrigger,
  reconcileIssueTrigger,
  stripIssueReadinessHiddenMarkupLine,
  stripReadinessHtmlTags,
  updateReadinessRawHtmlBlocks
} from '../../tools/engineering-factory/issue-event.mjs';

const workflowSha = 'a'.repeat(40);
const baseEnv = {
 GITHUB_EVENT_NAME: 'issues',
 GITHUB_REPOSITORY_ID: '1471342715',
 GITHUB_WORKFLOW_REF: 'Jamula/SoftwareFactory/.github/workflows/shadow-reconcile.yml@refs/heads/main',
 GITHUB_REF: 'refs/heads/main',
 GITHUB_REF_PROTECTED: 'true',
 GITHUB_WORKFLOW_SHA: workflowSha,
 GITHUB_SHA: workflowSha,
 FACTORY_CHECKOUT_SHA: workflowSha,
 FACTORY_ISSUE_NUMBER: '42',
 GITHUB_RUN_ID: '123'
};
const issue = {
 number: 42, state: 'open',
 repository_url: 'https://api.github.com/repos/Jamula/SoftwareFactory',
 title: 'untrusted issue text', body: 'never returned'
};
const identity = {reason: 'IDENTITY_ONLY', number: 42, state: 'open'};
const deny = (result, reason) => assert.deepEqual(result, {
 shadow: true, evidenceComplete: false, reconciled: false, reason
});

test('reads only bounded public issue identity and returns fresh state', async () => {
 let calls = 0;
 const result = await readIssueIdentity(42, async (url, options) => {
  calls++;
  assert.equal(url, 'https://api.github.com/repos/Jamula/SoftwareFactory/issues/42');
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.authorization, undefined);
  return new Response(JSON.stringify(issue));
 });
 assert.deepEqual(result, {shadow:true,evidenceComplete:false,reason:'IDENTITY_ONLY',number:42,state:'open'});
 assert.equal(calls, 1);
 assert.equal((await readIssueIdentity(0, () => assert.fail('unexpected read'))).reason, 'INVALID_ISSUE');
});

test('rejects pull requests, wrong repositories, invalid states and malformed issue identities', async () => {
 for (const change of [
  {pull_request:{}}, {repository_url:'https://api.github.com/repos/other/repo'},
  {state:'unknown'}, {number:43}
 ]) {
  const result = await readIssueIdentity(42, async () => new Response(JSON.stringify({...issue,...change})));
  assert.equal(result.reason, 'IDENTITY_UNKNOWN');
 }
 assert.equal((await readIssueIdentity(42, async () => new Response('null'))).reason, 'IDENTITY_UNKNOWN');
 assert.equal((await readIssueIdentity(42, async () => new Response('invalid'))).reason, 'READ_FAILED');
});

test('fails closed for rate limits, HTTP failures, oversized bodies and transport errors', async () => {
 for (const status of [403,429])
  assert.equal((await readIssueIdentity(42, async () => new Response(null,{status}))).reason,'RATE_OR_PERMISSION_UNKNOWN');
 for (const status of [404,204])
  assert.equal((await readIssueIdentity(42, async () => new Response(null,{status}))).reason,'READ_FAILED');
 assert.equal((await readIssueIdentity(42, async () => new Response('x'.repeat(524289)))).reason,'RESPONSE_LIMIT');
 assert.equal((await readIssueIdentity(42, async () => {throw Error('offline');})).reason,'READ_FAILED');
});

test('reconciles trusted issue events against a fresh issue read and drops text', async () => {
 const times = [100, 145];
 const result = await reconcileIssueTrigger(baseEnv, {
  clock: () => times.shift(),
  readIdentity: async number => {
   assert.equal(number, 42);
   return {...identity, state:'closed'};
  }
 });
 assert.deepEqual(result, {
  shadow:true,evidenceComplete:false,reconciled:true,reason:'ISSUE_IDENTITY_MATCHED',
  repositoryId:1471342715,number:42,state:'closed',workflowSha,runId:'123',observedMs:45
 });
 assert.equal(JSON.stringify(result).includes('untrusted'), false);
});

test('rejects untrusted workflow provenance and invalid event numbers before network reads', async () => {
 let reads = 0;
 const deps = {clock:()=>100,readIdentity:async()=>{reads++;return identity;}};
 for (const change of [
  {GITHUB_EVENT_NAME:'pull_request'}, {GITHUB_REPOSITORY_ID:'1'},
  {GITHUB_WORKFLOW_REF:'untrusted'}, {GITHUB_REF:'refs/heads/other'}, {GITHUB_REF_PROTECTED:'false'},
  {GITHUB_WORKFLOW_SHA:'bad'}, {GITHUB_SHA:'b'.repeat(40)},
  {FACTORY_CHECKOUT_SHA:'c'.repeat(40)}
 ]) deny(await reconcileIssueTrigger({...baseEnv,...change},deps),'TRUST_UNKNOWN');
 for (const value of [undefined,'0','42\n','9007199254740992'])
  deny(await reconcileIssueTrigger({...baseEnv,FACTORY_ISSUE_NUMBER:value},deps),'INVALID_ISSUE');
 deny(await reconcileIssueTrigger({...baseEnv,GITHUB_RUN_ID:'invalid id'},deps),'INVALID_EVENT');
 assert.equal(reads,0);
});

test('rejects stale, failed and incomplete authoritative issue reads', async () => {
 const resolve = (value, clock=()=>100) => reconcileIssueTrigger(baseEnv,{clock,readIdentity:async()=>value});
 deny(await resolve({reason:'RATE_OR_PERMISSION_UNKNOWN'}),'RATE_OR_PERMISSION_UNKNOWN');
 deny(await resolve({reason:'READ_FAILED'}),'READ_FAILED');
 deny(await resolve({reason:'IDENTITY_ONLY'}),'IDENTITY_UNKNOWN');
 deny(await resolve({...identity,number:43}),'IDENTITY_UNKNOWN');
 deny(await resolve({...identity,state:'unknown'}),'IDENTITY_UNKNOWN');
 deny(await reconcileIssueTrigger(baseEnv,{clock:()=>100,readIdentity:()=>{throw Error('offline');}}),'READ_FAILED');
 const times=[100,120101];
 deny(await reconcileIssueTrigger(baseEnv,{clock:()=>times.shift(),readIdentity:async()=>identity}),'STALE_EVENT');
});

test('supports a protected-main manual reconcile with an explicit issue number and custom scope', async () => {
 const result = await reconcileIssueTrigger({...baseEnv,GITHUB_EVENT_NAME:'workflow_dispatch'}, {
  clock:()=>100,readIdentity:async()=>identity
 });
 assert.equal(result.reconciled,true);
 assert.equal(result.reason,'ISSUE_IDENTITY_MATCHED');
 assert.equal(result.number,42);

 assert.equal((await readIssueIdentity(42, () => assert.fail('unexpected'), null)).reason, 'TRUST_UNKNOWN');
 deny(await reconcileIssueTrigger(null, {}), 'TRUST_UNKNOWN');
 deny(await reconcileIssueTrigger(baseEnv, null), 'TRUST_UNKNOWN');
 deny(await reconcileIssueTrigger({...baseEnv, get GITHUB_EVENT_NAME() { throw Error('getter'); }}, {}), 'TRUST_UNKNOWN');
 deny(await reconcileIssueTrigger(baseEnv, {get clock() { throw Error('getter'); }}), 'TRUST_UNKNOWN');

 const scopedEnv = {
  ...baseEnv,
  GITHUB_REPOSITORY_ID: '3030',
  GITHUB_REF: 'refs/heads/trunk',
  GITHUB_WORKFLOW_REF: 'Jamula/Spellbook/.github/workflows/shadow-reconcile.yml@refs/heads/trunk'
 };
 const scopedResult = await reconcileIssueTrigger(scopedEnv, {
  clock: () => 200,
  scope: {repository: 'Jamula/Spellbook', repositoryId: 3030, branch: 'trunk'},
  request: async url => {
   assert.equal(url, 'https://api.github.com/repos/Jamula/Spellbook/issues/42');
   return new Response(JSON.stringify({
    number: 42, state: 'open', repository_url: 'https://api.github.com/repos/Jamula/Spellbook'
   }));
  }
 });
 assert.equal(scopedResult.reconciled, true);
 assert.equal(scopedResult.repositoryId, 3030);
});

test('Linux workflow Bash guard rejects case variants, mismatched repo IDs and unprotected refs before checkout', {skip:process.platform==='win32'},()=>{
 const workflow=readFileSync(new URL('../../.github/workflows/shadow-reconcile.yml',import.meta.url),'utf8');
 const start=workflow.indexOf('        run: |',workflow.indexOf('id: optin'));
 const end=workflow.indexOf('      # Never check out',start);
 assert.ok(start>=0&&end>start);
 const guard=workflow.slice(start,end).split('\n').slice(1).map(line=>line.replace(/^          /,'')).join('\n');
 const dir=mkdtempSync(join(tmpdir(),'issue-optin-'));const output=join(dir,'outputs');
 try{
  const env={...process.env,GITHUB_REPOSITORY:'Jamula/SoftwareFactory',GITHUB_REPOSITORY_ID:'1471342715',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',GITHUB_EVENT_NAME:'workflow_dispatch',FACTORY_SHADOW_ENABLED:'true',FACTORY_ISSUE_EVENT_SHADOW_ENABLED:'true',FACTORY_PULL_EVENT_SHADOW_ENABLED:'true',FACTORY_CHECK_EVENT_SHADOW_ENABLED:'true',FACTORY_MAIN_EVENT_SHADOW_ENABLED:'true',FACTORY_ISSUE_NUMBER:'42',FACTORY_WORKFLOW_RUN_ID:'501',GITHUB_OUTPUT:output};
  for(const overrides of [{GITHUB_REF:'refs/heads/Main'},{GITHUB_REF:'refs/heads/other'},{GITHUB_REF_PROTECTED:'false'},{GITHUB_REF_PROTECTED:''},{GITHUB_REPOSITORY:'jamula/SoftwareFactory'},{GITHUB_REPOSITORY_ID:'999'},{FACTORY_SHADOW_ENABLED:'TRUE'},{}]){
   rmSync(output,{force:true});execFileSync('bash',['--noprofile','--norc','-c',guard],{env:{...env,...overrides}});
   const result=readFileSync(output,'utf8');
   if(Object.keys(overrides).length){assert.equal(result,'enabled=false\n');}else{assert.equal(result,'enabled=true\nissue_enabled=true\n');}
  }
  for(const [eventCase,expected] of [
   [{GITHUB_EVENT_NAME:'pull_request_target'},'enabled=true\npull_enabled=true\n'],
   [{GITHUB_EVENT_NAME:'issues'},'enabled=true\nissue_enabled=true\n'],
   [{GITHUB_EVENT_NAME:'workflow_run'},'enabled=true\ncheck_enabled=true\n'],
   [{GITHUB_EVENT_NAME:'workflow_run',FACTORY_CHECK_EVENT_SHADOW_ENABLED:'TRUE'},'enabled=true\n'],
   [{GITHUB_EVENT_NAME:'push'},'enabled=true\nmain_enabled=true\n'],
   [{GITHUB_EVENT_NAME:'push',FACTORY_MAIN_EVENT_SHADOW_ENABLED:'false'},'enabled=true\n']
  ]){
   rmSync(output,{force:true});execFileSync('bash',['--noprofile','--norc','-c',guard],{env:{...env,...eventCase}});
   assert.equal(readFileSync(output,'utf8'),expected);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('universal GitHub-native issue claim lock, expired bot lease reclamation, and pre-go onboarding gate (#194)', async () => {
 assert.deepEqual(ACTIVE_ISSUE_CLAIM_LABELS, ['in-progress', 'claimed', 'agent-working']);
 assert.equal(PRIMARY_ISSUE_CLAIM_LABEL, 'in-progress');
 assert.equal(typeof buildIssueClaimStampPayload, 'function');
 assert.equal(typeof evaluateUniversalIssueClaim, 'function');

 // readIssueIdentity extracts bounded assignees & active claim labels while stripping untrusted prose
 const claimedRead = await readIssueIdentity(42, async () => new Response(JSON.stringify({
  ...issue,
  assignees: [{login: 'cyrusjamula'}, 'cyrusjamula', {login: 'copilot-swe-agent[bot]'}],
  labels: [{name: 'enhancement', description: 'untrusted prose'}, ' In-Progress ', {name: 'AGENT-WORKING'}, 'in-progress']
 })));
 assert.deepEqual(claimedRead, {
  shadow: true,
  evidenceComplete: false,
  reason: 'IDENTITY_ONLY',
  number: 42,
  state: 'open',
  assignees: ['cyrusjamula', 'copilot-swe-agent[bot]'],
  claimLabels: ['in-progress', 'agent-working']
 });
 assert.equal(JSON.stringify(claimedRead).includes('untrusted'), false);

 // Malformed assignees and labels fail closed with IDENTITY_UNKNOWN
 for (const badField of [
  {assignees: null},
  {assignees: [null]},
  {assignees: [{login: 'bad login!'}]},
  {assignees: [{}]},
  {labels: null},
  {labels: [{}]},
  {labels: [{name: ''}]}
 ]) {
  const badRes = await readIssueIdentity(42, async () => new Response(JSON.stringify({...issue, ...badField})));
  assert.equal(badRes.reason, 'IDENTITY_UNKNOWN');
 }

 // Pre-go onboarding consent rejects BEFORE any network read — even if issue has @copilot assigned
 let networkReads = 0;
 const countingIdentity = async () => {
  networkReads++;
  return {...identity, assignees: ['copilot-swe-agent[bot]']};
 };
 const spellbookScope = {repository: 'Jamula/Spellbook', repositoryId: 3030, branch: 'trunk'};
 const spellbookEnv = {
  ...baseEnv,
  GITHUB_REPOSITORY_ID: '3030',
  GITHUB_REF: 'refs/heads/trunk',
  GITHUB_WORKFLOW_REF: 'Jamula/Spellbook/.github/workflows/shadow-reconcile.yml@refs/heads/trunk'
 };
 const validSpellbookConsent = {
  repository: 'Jamula/Spellbook',
  repositoryId: 3030,
  stage: 'STAGE_2_AUTONOMOUS_ACCEPTED',
  userGoApproved: true,
  approvedBy: 'cyrusjamula',
  approvedIssues: [42]
 };
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 100,
  readIdentity: countingIdentity,
  onboardingConsent: {...validSpellbookConsent, stage: 'DISCOVERY', userGoApproved: false}
 }), 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 100,
  readIdentity: countingIdentity,
  onboardingConsent: {...validSpellbookConsent, sharedWorkflowAvailable: false}
 }), 'SHARED_WORKFLOW_UNAVAILABLE');
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 100,
  readIdentity: countingIdentity,
  onboardingConsent: {...validSpellbookConsent, approvedIssues: [99]}
 }), 'ISSUE_NOT_IN_APPROVED_ONBOARDING_SCOPE');
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 100,
  readIdentity: countingIdentity,
  onboardingConsent: {...validSpellbookConsent, repositoryId: 1471342715}
 }), 'CROSS_REPO_CANDIDATE_REJECTED');
 assert.equal(networkReads, 0);

 // Rejects assigned, claim-labeled, linked-open-PR, and active-CAS-leased issues
 deny(await reconcileIssueTrigger(baseEnv, {
  clock: () => 200,
  readIdentity: async () => ({...identity, assignees: ['cyrusjamula']})
 }), 'ISSUE_ALREADY_ASSIGNED');

 for (const claimLabel of ['in-progress', 'claimed', 'agent-working']) {
  deny(await reconcileIssueTrigger(baseEnv, {
   clock: () => 200,
   readIdentity: async () => ({...identity, claimLabels: [claimLabel]})
  }), 'ISSUE_CLAIM_LABEL_ACTIVE');
 }

 deny(await reconcileIssueTrigger(baseEnv, {
  clock: () => 200,
  readIdentity: async () => identity,
  openLinkedPullRequests: [{number: 77, isDraft: true}]
 }), 'ACTIVE_LINKED_PR_EXISTS');

 const baseCasEntry = {
  workId: '3030:issue:42',
  targetType: 'issue',
  repository: 'Jamula/Spellbook',
  repositoryId: 3030,
  issueNumber: 42,
  pullNumber: null,
  headSha: null,
  lane: 'ios',
  ownedPaths: ['ios/App.swift'],
  status: 'leased',
  generation: 1,
  attempts: 1,
  maxAttempts: 2,
  workerId: 'spellbook-w1',
  runId: 901,
  runAttempt: 1,
  claimedAtMs: 100,
  leaseTtlMs: 60_000,
  leaseExpiresAtMs: 60_100,
  maxExecutionMs: 120_000,
  executionDeadlineMs: 120_100,
  harness: 'copilot-cloud-agent',
  agentLogin: 'copilot-swe-agent[bot]'
 };
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => ({...identity, assignees: [], claimLabels: []}),
  onboardingConsent: validSpellbookConsent,
  openLinkedPullRequests: [],
  activeLeases: [baseCasEntry],
  candidateLane: 'src',
  candidatePaths: ['src/main.ts'],
  candidateGeneration: 2
 }), 'DUPLICATE_ISSUE_CLAIM');

 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => ({...identity, assignees: [], claimLabels: []}),
  onboardingConsent: validSpellbookConsent,
  openLinkedPullRequests: [],
  activeLeases: [{...baseCasEntry, workId: '3030:issue:11', issueNumber: 11}],
  candidateLane: 'ios',
  candidatePaths: ['ios/Other.swift'],
  candidateGeneration: 2
 }), 'PATH_CONFLICT');

 // reconcileAutonomousIssueTrigger requires explicit assignees + claimLabels ownership evidence, onboardingConsent, linked-PR inventory, and active CAS leases
 const explicitEmptyIdentity = {...identity, assignees: [], claimLabels: []};
 const strictFetchMissingOwnership = await readAutonomousIssueIdentity(42, async () => new Response(JSON.stringify(issue)));
 assert.equal(strictFetchMissingOwnership.reason, 'IDENTITY_UNKNOWN');
 const strictFetchEmptyOwnership = await readAutonomousIssueIdentity(42, async () => new Response(JSON.stringify({
  ...issue,
  assignees: [],
  labels: [{name: 'enhancement'}]
 })));
 assert.deepEqual(strictFetchEmptyOwnership, {
  shadow: true,
  evidenceComplete: false,
  reason: 'IDENTITY_ONLY',
  number: 42,
  state: 'open',
  assignees: [],
  claimLabels: []
 });

 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, null), 'TRUST_UNKNOWN');
 const extraGetterOpts = {scope: spellbookScope};
 Object.defineProperty(extraGetterOpts, 'extraTrap', {
  enumerable: true,
  get() { throw new Error('unlisted getter must never run'); }
 });
 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, extraGetterOpts), 'TRUST_UNKNOWN');
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  enforceUniversalClaim: 'yes'
 }), 'TRUST_UNKNOWN');
 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: countingIdentity
 }), 'PRE_GO_ONBOARDING_CONSENT_REQUIRED');
 // Incomplete identity omitting assignees/claimLabels fails closed in strict mode
 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => identity,
  onboardingConsent: validSpellbookConsent,
  readLinkedPullRequests: async () => [],
  readActiveLeases: async () => [],
  candidateLane: 'src',
  candidatePaths: ['src/main.ts'],
  candidateGeneration: 1
 }), 'IDENTITY_UNKNOWN');
 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => explicitEmptyIdentity,
  onboardingConsent: validSpellbookConsent
 }), 'LINKED_PR_INVENTORY_REQUIRED');
 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => explicitEmptyIdentity,
  onboardingConsent: validSpellbookConsent,
  readLinkedPullRequests: async () => []
 }), 'ACTIVE_LEASES_REQUIRED');
 // Null linked-PR inventory MUST fail closed (never coerce null -> [])
 deny(await reconcileAutonomousIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => explicitEmptyIdentity,
  onboardingConsent: validSpellbookConsent,
  readLinkedPullRequests: async () => null,
  readActiveLeases: async () => [],
  candidateLane: 'src',
  candidatePaths: ['src/main.ts'],
  candidateGeneration: 1
 }), 'INVALID_ISSUE_CLAIM_STATE');
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => explicitEmptyIdentity,
  openLinkedPullRequests: null
 }), 'INVALID_ISSUE_CLAIM_STATE');
 const autonomousMatched = await reconcileAutonomousIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  request: async () => new Response(JSON.stringify({
   number: 42,
   state: 'open',
   repository_url: 'https://api.github.com/repos/Jamula/Spellbook',
   assignees: [],
   labels: [{name: 'P0'}]
  })),
  onboardingConsent: validSpellbookConsent,
  readLinkedPullRequests: async () => [],
  readActiveLeases: async () => [],
  candidateLane: 'src',
  candidatePaths: ['src/main.ts'],
  candidateGeneration: 1
 });
 assert.equal(autonomousMatched.reconciled, true);
 assert.equal(autonomousMatched.reason, 'ISSUE_IDENTITY_MATCHED');

 // Custom readIdentity returning non-claim label, sparse array, proxy, or invalid assignees fails closed with IDENTITY_UNKNOWN
 const sparseArr = [];
 sparseArr[1] = 'alice';
 for (const badIdentity of [
  {...identity, claimLabels: ['enhancement']},
  {...identity, assignees: sparseArr},
  {...identity, assignees: new Proxy(['alice'], {})}
 ]) {
  deny(await reconcileIssueTrigger(baseEnv, {
   clock: () => 200,
   readIdentity: async () => badIdentity
  }), 'IDENTITY_UNKNOWN');
 }
 const getterCurrent = {...identity};
 Object.defineProperty(getterCurrent, 'assignees', {enumerable: true, get() { throw Error('getter'); }});
 deny(await reconcileIssueTrigger(baseEnv, {
  clock: () => 200,
  readIdentity: async () => getterCurrent
 }), 'IDENTITY_UNKNOWN');

 // Reclaiming expiredBotLease without activeLeases fails closed with ACTIVE_LEASES_REQUIRED
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 70_000,
  readIdentity: async () => ({
   ...identity,
   assignees: ['copilot-swe-agent[bot]'],
   claimLabels: ['in-progress']
  }),
  onboardingConsent: validSpellbookConsent,
  harness: 'copilot-cloud-agent',
  candidateGeneration: 2,
  expiredBotLease: {
   repositoryId: 3030,
   issueNumber: 42,
   harness: 'copilot-cloud-agent',
   agentLogin: 'copilot-swe-agent[bot]',
   generation: 1,
   expiresAtMs: 60_100
  }
 }), 'ACTIVE_LEASES_REQUIRED');

 // Reclaims expired bot lease owned by the same authorized harness with newer generation AND verified activeLeases
 const reclaimed = await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 70_000,
  readIdentity: async () => ({
   ...identity,
   assignees: ['copilot-swe-agent[bot]'],
   claimLabels: ['in-progress']
  }),
  onboardingConsent: validSpellbookConsent,
  openLinkedPullRequests: [],
  activeLeases: [],
  candidateLane: 'ios',
  candidatePaths: ['ios/App.swift'],
  harness: 'copilot-cloud-agent',
  candidateGeneration: 2,
  expiredBotLease: {
   repositoryId: 3030,
   issueNumber: 42,
   harness: 'copilot-cloud-agent',
   agentLogin: 'copilot-swe-agent[bot]',
   generation: 1,
   expiresAtMs: 60_100
  }
 });
 assert.equal(reclaimed.reconciled, true);
 assert.equal(reclaimed.reason, 'ISSUE_IDENTITY_MATCHED');
 assert.equal(reclaimed.repositoryId, 3030);

 const reclaimedWithCas = await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 70_000,
  readIdentity: async () => ({
   ...identity,
   assignees: ['copilot-swe-agent[bot]'],
   claimLabels: ['in-progress']
  }),
  onboardingConsent: validSpellbookConsent,
  openLinkedPullRequests: [],
  activeLeases: [baseCasEntry],
  candidateLane: 'ios',
  candidatePaths: ['ios/App.swift'],
  candidateGeneration: 2,
  harness: 'copilot-cloud-agent'
 });
 assert.equal(reclaimedWithCas.reconciled, true);
 assert.equal(reclaimedWithCas.reason, 'ISSUE_IDENTITY_MATCHED');

 // Missing lease inventory with openLinkedPullRequests or onboardingConsent MUST fail closed with ACTIVE_LEASES_REQUIRED
 deny(await reconcileIssueTrigger(baseEnv, {
  clock: () => 200,
  readIdentity: async () => ({...identity, assignees: [], claimLabels: []}),
  openLinkedPullRequests: []
 }), 'ACTIVE_LEASES_REQUIRED');
 deny(await reconcileIssueTrigger(spellbookEnv, {
  scope: spellbookScope,
  clock: () => 500,
  readIdentity: async () => ({...identity, assignees: [], claimLabels: []}),
  onboardingConsent: validSpellbookConsent,
  openLinkedPullRequests: []
 }), 'ACTIVE_LEASES_REQUIRED');
});

test('deterministic issue readiness gate validates milestone, entry/exit criteria, success metrics, and batch audits (#227)', () => {
 assert.equal(ISSUE_READINESS_MAX_BODY_BYTES, 262_144);
 assert.equal(ISSUE_READINESS_MAX_BATCH_SIZE, 1000);
 assert.deepEqual(ISSUE_READINESS_REASON_CODES, [
  'ISSUE_READY',
  'INVALID_ISSUE_READINESS_INPUT',
  'ISSUE_NOT_OPEN',
  'MISSING_MILESTONE',
  'MILESTONE_NOT_OPEN',
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 const validBody = [
  '## Problem Statement',
  'Untrusted prose with $(whoami) and `echo secret-prose` must never execute or leak.',
  '',
  '## Entry Criteria',
  '- [x] Claim lock #194 merged on main.',
  '',
  '## Exit Criteria',
  '### Functional',
  '- [ ] Deterministic readiness evaluator enforced.',
  '```bash',
  'npm run test:coverage',
  '```',
  '',
  '## What Success Looks Like',
  '- **100% of admitted autonomous issues** pass readiness verification.'
 ].join('\r\n');

 const validIssue = {
  number: 227,
  state: 'open',
  title: '[M01.14 P0] Enforce deterministic issue readiness gate',
  milestone: {number: 1, title: 'M01 - Autonomous SoftwareFactory', state: 'open'},
  body: validBody
 };

 const readyRes = evaluateIssueReadiness(validIssue);
 assert.deepEqual(readyRes, {
  shadow: true,
  mutatesGitHub: false,
  ready: true,
  reason: 'ISSUE_READY',
  reasons: [],
  number: 227,
  milestoneNumber: 1,
  checks: {
   milestone: true,
   entryCriteria: true,
   exitCriteria: true,
   successMetrics: true
  }
 });
 assert.equal(Object.isFrozen(readyRes), true);
 assert.equal(Object.isFrozen(readyRes.reasons), true);
 assert.equal(Object.isFrozen(readyRes.checks), true);
 assert.equal(JSON.stringify(readyRes).includes('secret-prose'), false);
 assert.equal(JSON.stringify(readyRes).includes('Autonomous SoftwareFactory'), false);

 // Alternate canonical headings, GraphQL uppercase OPEN states, omitted optional fields, and null-prototype input
 const altIssue = Object.assign(Object.create(null), {
  number: 228,
  state: 'OPEN',
  milestone: Object.assign(Object.create(null), {title: 'M02', state: 'OPEN'}),
  body: [
   '### Entry Criteria:',
   '1. Prerequisite lane green.',
   '### Acceptance Criteria ###',
   '* [ ] Coverage >= 98% lines / 95% branches.',
   '#### Success Metrics:',
   '> Zero regressions on main.',
   '## Notes',
   'Additional non-required notes.'
  ].join('\n')
 });
 const altRes = evaluateIssueReadiness(altIssue, {maxBodyBytes: 4096});
 assert.equal(altRes.ready, true);
 assert.equal(altRes.milestoneNumber, null);
 assert.deepEqual(altRes.checks, {
  milestone: true,
  entryCriteria: true,
  exitCriteria: true,
  successMetrics: true
 });

 // Omitted state fails closed; closed issue fails with ISSUE_NOT_OPEN
 const noStateReady = evaluateIssueReadiness({
  number: 229,
  milestone: {number: 2, title: 'M02', state: 'open'},
  body: validBody
 });
 assert.equal(noStateReady.reason, 'INVALID_ISSUE_READINESS_INPUT');
 assert.equal(auditRepositoryIssueReadiness([{
  number: 229, milestone: {title: 'M02', state: 'open'}, body: validBody
 }]).valid, false);

 for (const closedState of ['closed', 'CLOSED']) {
  const closedRes = evaluateIssueReadiness({...validIssue, state: closedState});
  assert.equal(closedRes.ready, false);
  assert.equal(closedRes.reason, 'ISSUE_NOT_OPEN');
  assert.deepEqual(closedRes.reasons, ['ISSUE_NOT_OPEN']);
 }

 // Missing and closed milestones
 for (const missingMilestoneIssue of [
  {number: 10, state: 'open', milestone: null, body: validBody},
  {number: 10, state: 'open', body: validBody},
  {number: 10, state: 'open', milestone: undefined, body: validBody}
 ]) {
  const res = evaluateIssueReadiness(missingMilestoneIssue);
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'MISSING_MILESTONE');
  assert.deepEqual(res.reasons, ['MISSING_MILESTONE']);
  assert.equal(res.checks.milestone, false);
 }

 const closedMilestone = evaluateIssueReadiness({
  ...validIssue,
  milestone: {number: 1, title: 'M00', state: 'CLOSED'}
 });
 assert.equal(closedMilestone.ready, false);
 assert.equal(closedMilestone.reason, 'MILESTONE_NOT_OPEN');
 assert.deepEqual(closedMilestone.reasons, ['MILESTONE_NOT_OPEN']);

 // Null/empty body reports all three missing section codes in canonical order
 const emptyBodyRes = evaluateIssueReadiness({number: 11, state: 'open', milestone: null, body: null});
 assert.equal(emptyBodyRes.ready, false);
 assert.equal(emptyBodyRes.reason, 'MISSING_MILESTONE');
 assert.deepEqual(emptyBodyRes.reasons, [
  'MISSING_MILESTONE',
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 // Empty sections, HTML comments (closed & unclosed), placeholders, empty code fences, and headings inside code fences fail closed
 const fencedSpoofBody = [
  '## Problem Statement',
  '```markdown',
  '## Entry Criteria',
  '- fake entry inside backtick fence',
  '## Exit Criteria',
  '- fake exit inside backtick fence',
  '```',
  '~~~markdown',
  '## What Success Looks Like',
  '- fake metrics inside tilde fence',
  '~~~'
 ].join('\n');
 const spoofRes = evaluateIssueReadiness({...validIssue, body: fencedSpoofBody});
 assert.equal(spoofRes.ready, false);
 assert.deepEqual(spoofRes.reasons, [
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 const placeholderBody = [
  '## Entry Criteria',
  '<!--',
  'hidden comment should not count',
  '-->',
  '- [ ]',
  '---',
  '```bash',
  '```',
  '## Exit Criteria',
  '> _No response_',
  '### Subheading Only',
  '## What Success Looks Like',
  '<!-- unclosed comment should not count',
  '- real looking text inside unclosed comment'
 ].join('\n');
 const placeholderRes = evaluateIssueReadiness({...validIssue, body: placeholderBody});
 assert.equal(placeholderRes.ready, false);
 assert.deepEqual(placeholderRes.reasons, [
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 // HTML comment spanning multiple headings (even containing a code fence) fails closed
 const spanningCommentRes = evaluateIssueReadiness({
  ...validIssue,
  body: [
   '<!--',
   '```markdown',
   '## Entry Criteria',
   'Hidden entry',
   '## Exit Criteria',
   'Hidden exit',
   '## Success Metrics',
   'Hidden metric',
   '-->'
  ].join('\n')
 });
 assert.equal(spanningCommentRes.ready, false);
 assert.deepEqual(spanningCommentRes.reasons, [
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 // Unclosed HTML comment before headings hides subsequent sections until EOF
 const unclosedBeforeHeadingsRes = evaluateIssueReadiness({
  ...validIssue,
  body: [
   '## Entry Criteria',
   '- Visible entry',
   '<!-- unclosed comment before remaining headings',
   '## Exit Criteria',
   '- Hidden exit',
   '## Success Metrics',
   '- Hidden metric'
  ].join('\n')
 });
 assert.equal(unclosedBeforeHeadingsRes.ready, false);
 assert.deepEqual(unclosedBeforeHeadingsRes.reasons, [
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 // Inline HTML comments on headings/content, code fence inside comment, fence right after comment close, and literal <!-- inside fenced code block
 const fenceAfterCommentRes = evaluateIssueReadiness({
  ...validIssue,
  body: [
   '<!--',
   '-->```markdown',
   '## Entry Criteria',
   '- Fake entry inside fence opened immediately after comment close',
   '```'
  ].join('\n')
 });
 assert.equal(fenceAfterCommentRes.ready, false);
 assert.deepEqual(fenceAfterCommentRes.reasons, [
  'MISSING_ENTRY_CRITERIA',
  'MISSING_EXIT_CRITERIA',
  'MISSING_SUCCESS_METRICS'
 ]);

 const inlineAndFencedCommentRes = evaluateIssueReadiness({
  ...validIssue,
  body: [
   '<!--',
   '```markdown',
   '-->',
   '<!-- note -->## Entry Criteria',
   '<!-- hidden -->',
   '<!-- prefix -->- Visible entry item',
   '## Exit Criteria <!-- trailing note -->',
   '```html',
   '<!-- literal html comment opener inside code fence',
   '## Fake Heading Inside Fence',
   '<div>ok</div>',
   '```',
   '## Success Metrics',
   '- Verified after fenced html snippet'
  ].join('\n')
 });
 assert.equal(inlineAndFencedCommentRes.ready, false);
 assert.equal(inlineAndFencedCommentRes.reason, 'MISSING_EXIT_CRITERIA');
 assert.deepEqual(inlineAndFencedCommentRes.checks, {
  milestone: true,
  entryCriteria: true,
  exitCriteria: false,
  successMetrics: true
 });

 for (const empty of ['\u200b\u200d', '...', '<br>', '&nbsp;', '&nbsp', '&#160;', '&#00000000160;', '&#x200b;', '- [ ] **', 'T\u200bBD']) {
  const res = evaluateIssueReadiness({
   ...validIssue,
   body: `## Entry Criteria\n${empty}\n## Exit Criteria\n${empty}\n## Success Metrics\n${empty}`
  });
  assert.deepEqual(res.reasons, ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']);
 }
 assert.equal(evaluateIssueReadiness({
  ...validIssue,
  body: '## Entry Criteria\n準備\n## Exit Criteria\n١\n## Success Metrics\n成功'
 }).ready, true);
 assert.equal(evaluateIssueReadiness({
  ...validIssue,
  body: '## Entry Criteria\n<https://example.invalid/entry>\n## Exit Criteria\n<mailto:example@example.invalid>\n## Success Metrics\n<example@example.invalid>'
 }).ready, true);
 assert.deepEqual(evaluateIssueReadiness({
  ...validIssue,
  body: '\t## Entry Criteria\nready\n\t## Exit Criteria\nready\n\t## Success Metrics\nready'
 }).reasons, ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']);
 const longMarkers = `a${'*'.repeat(100_000)}b`;
 const longHeading = `# a${' '.repeat(100_000)}b`;
 assert.equal(evaluateIssueReadiness({
  ...validIssue,
  body: `## Entry Criteria\n${longMarkers}\n${longHeading}\n## Exit Criteria\nok\n## Success Metrics\nok`
 }).ready, true);
 for (const separator of ['\r', '\u2028', '\u2029']) {
  const res = evaluateIssueReadiness({
   ...validIssue,
   body: `# a${' '.repeat(100_000)}${separator}b\n${validBody}`
  });
  assert.equal(res.ready, true);
 }

 // Missing single sections individually
 const missingEntry = evaluateIssueReadiness({
  ...validIssue,
  body: '## Entry Criteria\nTBD\n## Exit Criteria\n- Tests pass\n## What Success Looks Like\n- 0 regressions'
 });
 assert.deepEqual(missingEntry.reasons, ['MISSING_ENTRY_CRITERIA']);

 const missingExit = evaluateIssueReadiness({
  ...validIssue,
  body: '## Entry Criteria\n- Ready\n## Exit Criteria\nN/A\n## What Success Looks Like\n- 0 regressions'
 });
 assert.deepEqual(missingExit.reasons, ['MISSING_EXIT_CRITERIA']);

 const missingSuccess = evaluateIssueReadiness({
  ...validIssue,
  body: '## Entry Criteria\n- Ready\n## Exit Criteria\n- Tests pass\n## What Success Looks Like\n...'
 });
 assert.deepEqual(missingSuccess.reasons, ['MISSING_SUCCESS_METRICS']);

 // Proxies (active & revoked), getters, symbols, non-enumerable props, custom prototypes, PRs, plural milestones, control chars, and invalid options fail closed without running traps
 let trapCalls = 0;
 const trap = () => {
  trapCalls++;
  throw new Error('trap must never execute');
 };
 const revokedIssue = Proxy.revocable(validIssue, {get: trap, ownKeys: trap});
 revokedIssue.revoke();
 const getterIssue = {...validIssue};
 Object.defineProperty(getterIssue, 'extraTrap', {enumerable: true, get: trap});
 const nonEnumIssue = {...validIssue};
 Object.defineProperty(nonEnumIssue, 'hidden', {enumerable: false, value: 1});
 const symbolIssue = {...validIssue, [Symbol('k')]: 1};
 const getterMilestone = {number: 1, title: 'M01', state: 'open'};
 Object.defineProperty(getterMilestone, 'trap', {enumerable: true, get: trap});
 const getterOpts = {};
 Object.defineProperty(getterOpts, 'maxBodyBytes', {enumerable: true, get: trap});
 const tooManyKeys = Object.fromEntries(Array.from({length: 65}, (_, i) => [`k${i}`, i]));

 for (const badIssue of [
  null,
  undefined,
  [],
  'issue',
  Object.create(validIssue),
  new Proxy(validIssue, {get: trap, ownKeys: trap}),
  revokedIssue.proxy,
  getterIssue,
  nonEnumIssue,
  symbolIssue,
  tooManyKeys,
  {...validIssue, pull_request: {}},
  {...validIssue, milestones: [validIssue.milestone]},
  {...validIssue, number: 0},
  {...validIssue, number: '227'},
  {...validIssue, state: 123},
  {...validIssue, state: 'draft'},
  {...validIssue, title: ''},
  {...validIssue, title: 42},
  {...validIssue, title: 'x'.repeat(513)},
  {...validIssue, title: 'bad\u001btitle'},
  {...validIssue, title: 'bad\ntitle'},
  {...validIssue, title: 'bad\u202etitle'},
  {number: 1, state: 'open', milestone: validIssue.milestone},
  {...validIssue, body: 123},
  {...validIssue, body: `${validBody}\u0000`},
  {...validIssue, body: `${validBody}\u001b[31m`},
  {...validIssue, body: `${validBody}\u202e`},
  {...validIssue, milestone: [validIssue.milestone]},
  {...validIssue, milestone: 'M01'},
  {...validIssue, milestone: new Proxy(validIssue.milestone, {get: trap})},
  {...validIssue, milestone: getterMilestone},
  {...validIssue, milestone: {title: '', state: 'open'}},
  {...validIssue, milestone: {title: 'x'.repeat(257), state: 'open'}},
  {...validIssue, milestone: {title: 'M\u001b01', state: 'open'}},
  {...validIssue, milestone: {title: 'M01', state: 1}},
  {...validIssue, milestone: {title: 'M01', state: 'archived'}},
  {...validIssue, milestone: {number: 0, title: 'M01', state: 'open'}}
 ]) {
  const res = evaluateIssueReadiness(badIssue);
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'INVALID_ISSUE_READINESS_INPUT');
  assert.equal(res.number, null);
 }

 for (const badOpts of [
  null,
  'opts',
  [],
  new Proxy({}, {get: trap}),
  getterOpts,
  {unknown: true},
  {maxBodyBytes: 0},
  {maxBodyBytes: ISSUE_READINESS_MAX_BODY_BYTES + 1},
  {maxIssues: 5}
 ]) {
  assert.equal(evaluateIssueReadiness(validIssue, badOpts).reason, 'INVALID_ISSUE_READINESS_INPUT');
 }
 assert.equal(evaluateIssueReadiness(validIssue, {maxBodyBytes: 10}).reason, 'INVALID_ISSUE_READINESS_INPUT');

 // Batch auditRepositoryIssueReadiness
 const emptyAudit = auditRepositoryIssueReadiness([]);
 assert.deepEqual(emptyAudit, {
  shadow: true,
  mutatesGitHub: false,
  valid: true,
  ready: true,
  reason: 'ALL_ISSUES_READY',
  totalCount: 0,
  readyCount: 0,
  blockedCount: 0,
  results: [],
  reasonCounts: {}
 });

 const allReadyAudit = auditRepositoryIssueReadiness([
  validIssue,
  {...validIssue, number: 230}
 ], {maxIssues: 10, maxBodyBytes: 10_000});
 assert.equal(allReadyAudit.valid, true);
 assert.equal(allReadyAudit.ready, true);
 assert.equal(allReadyAudit.reason, 'ALL_ISSUES_READY');
 assert.equal(allReadyAudit.totalCount, 2);
 assert.equal(allReadyAudit.readyCount, 2);
 assert.equal(allReadyAudit.blockedCount, 0);
 assert.equal(Object.isFrozen(allReadyAudit.results), true);

 const mixedAudit = auditRepositoryIssueReadiness([
  validIssue,
  {number: 10, state: 'open', milestone: null, body: '## Entry Criteria\n- Ok\n## Exit Criteria\n- Ok'},
  {number: 11, state: 'open', milestone: {number: 1, title: 'M00', state: 'closed'}, body: ''}
 ]);
 assert.equal(mixedAudit.valid, true);
 assert.equal(mixedAudit.ready, false);
 assert.equal(mixedAudit.reason, 'ISSUE_READINESS_GAPS_FOUND');
 assert.equal(mixedAudit.totalCount, 3);
 assert.equal(mixedAudit.readyCount, 1);
 assert.equal(mixedAudit.blockedCount, 2);
 assert.deepEqual(mixedAudit.reasonCounts, {
  MILESTONE_NOT_OPEN: 1,
  MISSING_ENTRY_CRITERIA: 1,
  MISSING_EXIT_CRITERIA: 1,
  MISSING_MILESTONE: 1,
  MISSING_SUCCESS_METRICS: 2
 });
 assert.equal(JSON.stringify(mixedAudit).includes('secret-prose'), false);

 const sparseIssues = [];
 sparseIssues[1] = validIssue;
 for (const [badBatch, opts] of [
  [null, undefined],
  ['not-array', undefined],
  [new Proxy([validIssue], {get: trap}), undefined],
  [sparseIssues, undefined],
  [[validIssue, validIssue], undefined],
  [[validIssue, {...validIssue, number: 230}], {maxIssues: 1}],
  [[validIssue, {number: 0, body: ''}], undefined],
  [[validIssue], {maxIssues: 0}],
  [[validIssue], {maxIssues: ISSUE_READINESS_MAX_BATCH_SIZE + 1}],
  [[validIssue], {extra: true}]
 ]) {
  const res = auditRepositoryIssueReadiness(badBatch, opts);
  assert.equal(res.valid, false);
  assert.equal(res.ready, false);
  assert.equal(res.reason, 'INVALID_ISSUE_READINESS_INPUT');
  assert.equal(res.totalCount, 0);
 }
 assert.equal(trapCalls, 0);

 // Verify .github/ISSUE_TEMPLATE/factory-task.yml captures required readiness fields & renders compatibly
 const templateRaw = readFileSync(
  new URL('../../.github/ISSUE_TEMPLATE/factory-task.yml', import.meta.url),
  'utf8'
 );
 for (const expectedToken of [
  'name: SoftwareFactory Task',
  'label: Entry Criteria',
  'label: Exit Criteria',
  'label: What Success Looks Like',
  'open GitHub Milestone'
 ]) {
  assert.equal(templateRaw.includes(expectedToken), true, `template missing ${expectedToken}`);
 }
 const renderedFormReady = evaluateIssueReadiness({
  number: 300,
  state: 'open',
  milestone: {number: 1, title: 'M01', state: 'open'},
  body: [
   '### Problem Statement\nNeed deterministic readiness checks.',
   '### Scope\nEvaluate issues offline.',
   '### Entry Criteria\n- [x] Prior milestone ready',
   '### Exit Criteria\n- [ ] Tests pass at >=98%/95%',
   '### What Success Looks Like\n- 100% of autonomous issues verified'
  ].join('\n\n')
 });
 assert.equal(renderedFormReady.ready, true);
 const renderedFormBlankMetrics = evaluateIssueReadiness({
  number: 301,
  state: 'open',
  milestone: {number: 1, title: 'M01', state: 'open'},
  body: [
   '### Entry Criteria\n- [x] Prior milestone ready',
   '### Exit Criteria\n- [ ] Tests pass at >=98%/95%',
   '### What Success Looks Like\n_No response_'
  ].join('\n\n')
 });
 assert.deepEqual(renderedFormBlankMetrics.reasons, ['MISSING_SUCCESS_METRICS']);
});

test('issue readiness evaluates rendered inline-link labels instead of destinations', () => {
 const issue = {
  number: 302,
  state: 'open',
  milestone: {number: 1, title: 'M01', state: 'open'}
 };
 const placeholders = [
  '[TBD](https://example.invalid/placeholder)',
  '![***Pending***](<https://example.invalid/image> "status")',
  '[**No _response_**](https://example.invalid/a_(b) \'status\')',
  '[N\\/A\\!](https://example.invalid/escaped (status))'
 ];
 for (const placeholder of placeholders) {
  const result = evaluateIssueReadiness({
   ...issue,
   body: `## Entry Criteria\n${placeholder}\n## Exit Criteria\n${placeholder}\n## Success Metrics\n${placeholder}`
  });
  assert.deepEqual(
   result.reasons,
   ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'],
   placeholder
  );
 }

 const linkedCriteria = evaluateIssueReadiness({
  ...issue,
  body: [
   '## Entry Criteria',
   '- [**Inventory _complete_**](https://example.invalid/inventory "inventory")',
   '## Exit Criteria',
   '- ![`Tests` pass at **98%**](<https://example.invalid/tests> "tests")',
   '## Success Metrics',
   '- Coverage evidence remains available at https://example.invalid/evidence'
  ].join('\n')
 });
 assert.equal(linkedCriteria.ready, true);
 assert.equal(evaluateIssueReadiness({
  ...issue,
  body: [
   '## Entry Criteria',
   '- [TBD](https://example.invalid/entry) with named owner and due date',
   '## Exit Criteria',
   '- See [the release criteria](https://example.invalid/release) before merge',
   '## Success Metrics',
   '- Zero regressions are documented at https://example.invalid/results'
  ].join('\n')
 }).ready, true);

 assert.equal(
  normalizeIssueReadinessMarkup('[TBD](<https://example.invalid/a\\>b>)'),
  'TBD'
 );
 assert.equal(
  normalizeIssueReadinessMarkup('[TBD](https://example.invalid/a\\)b)'),
  'TBD'
 );
 assert.equal(
  normalizeIssueReadinessMarkup('[TBD](https://example.invalid "status \\"quoted\\"")'),
  'TBD'
 );
 assert.equal(
  normalizeIssueReadinessMarkup('[TBD](https://example.invalid (status \\(quoted\\)))'),
  'TBD'
 );
 for (const malformed of [
  '[TBD](<https://example.invalid/bad url>)',
  '[TBD](<https://example.invalid/unclosed)',
  '[TBD](https://example.invalid/unclosed',
  '[TBD](https://example.invalid title)',
  '[TBD](https://example.invalid "unclosed)',
  '[TBD](https://example.invalid (nested(title)))',
  '[TBD](https://example.invalid "title" trailing)',
  '[TBD(https://example.invalid)'
 ]) {
  const normalized = normalizeIssueReadinessMarkup(malformed);
  assert.notEqual(normalized, '', malformed);
  if (!malformed.startsWith('[TBD](<')) {
   assert.match(normalized, /https:\/\/example\.invalid/u, malformed);
  }
 }
 let deeplyNested = 'TBD';
 for (let depth = 0; depth < 17; depth++) {
  deeplyNested = `![${deeplyNested}](https://example.invalid/image)`;
 }
 assert.equal(normalizeIssueReadinessMarkup(deeplyNested), '');
});

test('issue readiness handles nested and unclosed hidden HTML elements', () => {
 const readyIssue = {
  number: 303,
  state: 'open',
  milestone: {number: 1, title: 'M01', state: 'open'}
 };
 const visibleSections = [
  '## Entry Criteria',
  '- Visible entry',
  '## Exit Criteria',
  '- Visible exit',
  '## Success Metrics',
  '- Visible success'
 ].join('\n');
 const hiddenSections = [
  '## Entry Criteria',
  '- Hidden entry',
  '## Exit Criteria',
  '- Hidden exit',
  '## Success Metrics',
  '- Hidden success'
 ].join('\n');

 for (const tag of ['script', 'style', 'template']) {
  const closedHidden = `<${tag} data-kind="template">\n${hiddenSections}\n</${tag}>\n${visibleSections}`;
  assert.equal(evaluateIssueReadiness({...readyIssue, body: closedHidden}).ready, true, tag);
  const splitOpening = `<${tag}
 data-kind="template">
${hiddenSections}
</${tag}>
${visibleSections}`;
  assert.equal(
   evaluateIssueReadiness({...readyIssue, body: splitOpening}).ready,
   true,
   `split ${tag} opening`
  );
  assert.deepEqual(
   evaluateIssueReadiness({
    ...readyIssue,
    body: `<${tag}
${hiddenSections}`
   }).reasons,
   ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'],
   `incomplete ${tag} opening`
  );
  assert.deepEqual(
   evaluateIssueReadiness({...readyIssue, body: `<${tag}>\n${hiddenSections}\n</${tag}>`}).reasons,
   ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'],
   tag
  );
  assert.deepEqual(
   evaluateIssueReadiness({
    ...readyIssue,
    body: `## Entry Criteria\n- Visible entry\n<${tag}>\n${hiddenSections.split('\n').slice(2).join('\n')}`
   }).reasons,
   ['MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'],
   tag
  );
  assert.deepEqual(
   evaluateIssueReadiness({
    ...readyIssue,
    body: `<${tag}>\n<${tag}>hidden wrapper</${tag}>\n${hiddenSections}\n</${tag}>`
   }).reasons,
   ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'],
   `nested ${tag}`
  );
 }

 const inlineNestedHidden = `<template><template>hidden wrapper</template>${hiddenSections}\n</template>`;
 assert.deepEqual(
  evaluateIssueReadiness({...readyIssue, body: inlineNestedHidden}).reasons,
  ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']
 );

 const commentedNestedClose = `<template><template><!-- </template> --></template>
${hiddenSections}
</template>`;
 assert.deepEqual(
  evaluateIssueReadiness({...readyIssue, body: commentedNestedClose}).reasons,
  ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']
 );

 const mixedNestedHidden = `<template><script><style>hidden wrapper</style></script></template>
${visibleSections}`;
 assert.equal(evaluateIssueReadiness({...readyIssue, body: mixedNestedHidden}).ready, true);

 const overDepth = `${'<template>'.repeat(17)}\n${hiddenSections}\n${'</template>'.repeat(17)}`;
 assert.deepEqual(
  evaluateIssueReadiness({...readyIssue, body: overDepth}).reasons,
  ['MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']
 );

 const inlineHidden = `## Entry <template>hidden</template> Criteria
- Visible <script>hidden</script> entry
## Exit <style>hidden</style> Criteria
- Visible exit
## What Success <template>hidden</template> Looks Like
- Visible success`;
 assert.equal(evaluateIssueReadiness({...readyIssue, body: inlineHidden}).ready, true);

 const inlineCodeMarkup = `## Entry Criteria
- Literal \`<script>\` and \`<style>\` opening tags are visible documentation
\`multiline code span
<template>
## Exit Criteria
- fake exit inside the inline span
\`
- Visible entry continuation
## Exit Criteria
- Visible exit
## Success Metrics
- Visible success`;
 assert.equal(evaluateIssueReadiness({...readyIssue, body: inlineCodeMarkup}).ready, true);

 const hiddenMarkupFence = `## Entry Criteria
- Visible entry
<template>hidden wrapper</template>\`\`\`markdown
## Exit Criteria
- Fake exit inside fenced code
## Success Metrics
- Fake success inside fenced code
\`\`\`
## Exit Criteria
- Visible exit`;
 assert.deepEqual(
  evaluateIssueReadiness({...readyIssue, body: hiddenMarkupFence}).reasons,
  ['MISSING_SUCCESS_METRICS']
 );

 const fencedHiddenLikeText = `## Entry Criteria
\`\`\`html
<script>
Visible fenced evidence
</script>
\`\`\`
## Exit Criteria
- Visible exit
## Success Metrics
- Visible success`;
 assert.deepEqual(
  evaluateIssueReadiness({...readyIssue, body: fencedHiddenLikeText}).reasons,
  ['MISSING_ENTRY_CRITERIA']
 );
});

test('issue readiness rejects parser ambiguities and placeholder encodings (#236)', () => {
 const issue = {
  number: 304,
  state: 'open',
  milestone: {number: 1, title: 'M01', state: 'open'}
 };
 const evaluateBody = body => evaluateIssueReadiness({...issue, body});
 const allMissing = [
  'MISSING_ENTRY_CRITERIA', 'MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS'
 ];
 const sections = (entry, exit = entry, success = entry) =>
  `## Entry Criteria\n${entry}\n## Exit Criteria\n${exit}\n## Success Metrics\n${success}`;

 for (const placeholder of [
  '&nbsp;',
  '- &nbsp;',
  '<em>TBD</em>.',
  '<strong>TBD</strong>.',
  'TBD.',
  'N/A.',
  'pending...',
  'TBD (owner pending).',
  'T&ZeroWidthSpace;BD',
  'T&zwj;BD',
  'T&NegativeThickSpace;BD',
  'T&NegativeThinSpace;BD',
  'T&InvisibleComma;BD',
  'T&ApplyFunction;BD',
  'T&NoBreak;BD',
  'T<span>B</span>D'
 ]) {
  assert.deepEqual(evaluateBody(sections(placeholder)).reasons, allMissing, placeholder);
 }
 assert.deepEqual(
  evaluateBody([
   '## Entry Criteria',
   'TBD',
   '```text',
   '',
   '```',
   '## Exit Criteria',
   '<em>TBD</em>',
   '```text',
   'still empty',
   '```',
   '## Success Metrics',
   '```text',
   '- fake metric',
   '```'
  ].join('\n')).reasons,
  allMissing
 );
 assert.deepEqual(
  evaluateBody([
   '## Entry Criteria',
   '- genuine entry',
   '###### Notes',
   '- text below an unrelated h6 must not extend the entry section',
   '## Exit Criteria',
   'N/A',
   '##### Notes',
   '- fake exit',
   '## Success Metrics',
   'pending',
   '###### Notes',
   '- fake success'
  ].join('\n')).reasons,
  ['MISSING_EXIT_CRITERIA', 'MISSING_SUCCESS_METRICS']
 );

 for (const spoof of [
  `<pre>\n${sections('Fake', 'Fake', 'Fake')}\n</pre>`,
  `<template data-suffix=">">\n${sections('Fake', 'Fake', 'Fake')}\n</template>`,
  `<template data-close="</template>">\n${sections('Fake', 'Fake', 'Fake')}\n</template>`,
  `<div data-note="\n  > quoted">\n${sections('Fake', 'Fake', 'Fake')}\n</div>`
 ]) {
  assert.deepEqual(evaluateBody(spoof).reasons, allMissing, spoof.slice(0, 60));
 }
 assert.equal(
  evaluateBody(`\`unclosed inline\n\n${sections('Fake', 'Fake', 'Fake')}`).ready,
  true,
  'unmatched inline code is literal after a block boundary'
 );
 assert.deepEqual(
  evaluateBody(`\`\n${sections('Fake', 'Fake', 'Fake')}\n\``).reasons,
  allMissing,
  'matched multiline inline code cannot define readiness sections'
 );
 assert.equal(
  evaluateBody(`    <!-- hidden-looking indented code\n${sections('Fake', 'Fake', 'Fake')}`).ready,
  true,
  'indented code cannot open an HTML comment'
 );

 assert.equal(evaluateBody([
  '<h2 data-note=">">Entry Criteria</h2>:',
  '- real entry',
  '<h5>Exit / Acceptance Criteria</h5>',
  '- real exit (TBD reference is merely context)',
  '<h6 data-note=">">What Success Looks Like</h6>:',
  '- real success'
 ].join('\n')).ready, true);
 assert.equal(evaluateBody(sections(
  '- [**Owner approved**](https://example.invalid/entry) (TBD details elsewhere)',
  '- [Tests pass](https://example.invalid/exit) by merge',
  '- <strong>98% line coverage</strong> at exact head'
 )).ready, true);
});

test('issue readiness public helpers cover malformed markup and bounded parser states (#236)', () => {
 assert.equal(normalizeIssueReadinessMarkup('&gt; &colon; &sol; &amp; &lt;'), '> : / & <');
 assert.equal(normalizeIssueReadinessMarkup('A&unknown;B'), 'A B');
 assert.equal(normalizeIssueReadinessMarkup('&#x110000;'), '');
 assert.equal(normalizeIssueReadinessMarkup('&#0;'), '');
 assert.equal(normalizeIssueReadinessMarkup('&#1;'), '');
 assert.equal(normalizeIssueReadinessMarkup(null), '');
 assert.equal(normalizeIssueReadinessMarkup('<span title=">">T</span>B'), 'TB');
 assert.equal(normalizeIssueReadinessMarkup('<header>A</header><header>B</header>'), 'A B');
 assert.equal(normalizeIssueReadinessMarkup('<9not-a-tag> literal'), '<9not-a-tag> literal');
 assert.equal(normalizeIssueReadinessMarkup('<https:example.invalid>'), '<https:example.invalid>');
 assert.equal(stripReadinessHtmlTags('<strong'), '<strong');
 assert.equal(stripReadinessHtmlTags('<'), '<');
 assert.equal(
  stripReadinessHtmlTags('<strong data-note="unfinished'),
  '<strong data-note="unfinished'
 );
 assert.equal(stripReadinessHtmlTags('<strong!bad>'), '<strong!bad>');
 assert.equal(stripReadinessHtmlTags('<https:example.invalid>'), '<https:example.invalid>');
 assert.equal(stripReadinessHtmlTags('<strong title=">">T</strong>B'), 'TB');
 assert.equal(normalizeIssueReadinessMarkup(String.raw`- ready with \`literal\``),
  String.raw`- ready with \`literal\``);

 assert.equal(normalizeIssueReadinessHeading(' **_Entry Criteria_** '), 'Entry Criteria');
 assert.equal(normalizeIssueReadinessHeading('Entry Criteria :::  '), 'Entry Criteria');
 assert.equal(isIssueReadinessPlaceholder('   '), true);
 assert.equal(isIssueReadinessPlaceholder('....'), true);
 assert.equal(isIssueReadinessPlaceholder('---'), true);
 assert.equal(isIssueReadinessPlaceholder(' TBD (owner) ... '), true);
 assert.equal(hasSubstantiveIssueReadinessContent(null), false);
 assert.equal(hasSubstantiveIssueReadinessContent([null]), false);
 assert.equal(hasSubstantiveIssueReadinessContent(['---', '....', 'TBD (owner pending) .!!']), false);
 assert.equal(hasSubstantiveIssueReadinessContent(['TBD (owner pending']), true);
 assert.equal(hasSubstantiveIssueReadinessContent(['TBD (owner (nested))']), true);

 const hiddenOpen = stripIssueReadinessHiddenMarkupLine('<template data-note="');
 assert.equal(hiddenOpen.hiddenTags.length, 0);
 assert.notEqual(hiddenOpen.pendingHiddenTag, '');
 const hiddenStarted = stripIssueReadinessHiddenMarkupLine(
  'continued">',
  hiddenOpen.inComment,
  hiddenOpen.hiddenTags,
  hiddenOpen.pendingHiddenTag
 );
 assert.deepEqual(hiddenStarted.hiddenTags, ['template']);
 const hiddenPendingClose = stripIssueReadinessHiddenMarkupLine(
  '</template data-note="',
  hiddenStarted.inComment,
  hiddenStarted.hiddenTags
 );
 assert.notEqual(hiddenPendingClose.pendingHiddenTag, '');
 const hiddenClosed = stripIssueReadinessHiddenMarkupLine(
  'continued">',
  hiddenPendingClose.inComment,
  hiddenPendingClose.hiddenTags,
  hiddenPendingClose.pendingHiddenTag
 );
 assert.deepEqual(hiddenClosed.hiddenTags, []);
 const malformedInsideHidden = stripIssueReadinessHiddenMarkupLine(
  '<custom data-note="',
  false,
  ['template']
 );
 assert.notEqual(malformedInsideHidden.pendingHiddenTag, '');
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine('</template>').hiddenTags,
  []
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine('</template>', false, ['template']).hiddenTags,
  []
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine('<custom>', false, ['template']).hiddenTags,
  ['template']
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine('</custom data-note="').pendingHiddenTag,
  '\u0000h:/custom:"'
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine('>', false, [], '\u0000h:custom:').hiddenTags,
  []
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine('>', false, [], '\u0000h:bad name:').hiddenTags,
  ['*']
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine(
    '>',
    false,
    Array(16).fill('template'),
    '\u0000h:template:'
  ).hiddenTags,
  ['*']
 );
 assert.deepEqual(
  stripIssueReadinessHiddenMarkupLine(
    '<template>',
    false,
    Array(16).fill('template')
  ).hiddenTags,
  ['*']
 );

 const repeatedMalformedLinks = `${'[x]('.repeat(10_000)}[TBD](\t`;
 assert.equal(
  normalizeIssueReadinessMarkup(repeatedMalformedLinks).includes('https://'),
  false,
  'malformed links remain literal while destination scanning stays bounded'
 );
 assert.equal(normalizeIssueReadinessMarkup('[TBD]( \t)'), 'TBD');
 assert.ok(normalizeIssueReadinessMarkup(
  `${'[x]('.repeat(10_000)}[TBD](<https://example.invalid)`
 ).length > 0);

 const invalidBacktickInfoFence = [
  '```markdown`invalid',
  '## Entry Criteria',
  '- real entry',
  '## Exit Criteria',
  '- real exit',
  '## Success Metrics',
  '- real success'
 ].join('\n');
 assert.deepEqual(parseIssueReadinessSections(invalidBacktickInfoFence), {
  entryCriteria: true,
  exitCriteria: true,
  successMetrics: true
 });
 assert.deepEqual(parseIssueReadinessSections([
  '````markdown',
  '## Entry Criteria',
  '- hidden entry',
  '```',
  '## Exit Criteria',
  '- hidden exit',
  '```` trailing',
  '## Success Metrics',
  '- hidden success',
  '````'
 ].join('\n')), {
  entryCriteria: false,
  exitCriteria: false,
  successMetrics: false
 });

 assert.deepEqual(parseIssueReadinessSections([
  '<!-- template -->```markdown',
  '## Entry Criteria',
  '- hidden entry',
  '```',
  '## Exit Criteria',
  '- real exit',
  '## Success Metrics',
  '- real success'
 ].join('\n')), {
  entryCriteria: false,
  exitCriteria: true,
  successMetrics: true
 });
  assert.deepEqual(parseIssueReadinessSections([
   '####### Entry Criteria',
   '##Entry Criteria',
   '- fake entry',
   '## Exit Criteria',
   '- real exit',
   '## Success Metrics',
   '- real success'
  ].join('\n')), {
   entryCriteria: false,
   exitCriteria: true,
   successMetrics: true
  });
  assert.deepEqual(parseIssueReadinessSections([
   '<h7>Entry Criteria</h7>',
   '<h2x>Entry Criteria</h2x>',
   '<h2>Entry Criteria',
   '<h2>Entry Criteria</h2> trailing',
   '## Exit Criteria',
   '- real exit',
   '## Success Metrics',
   '- real success'
  ].join('\n')), {
   entryCriteria: false,
   exitCriteria: true,
   successMetrics: true
  });
  assert.deepEqual(parseIssueReadinessSections([
   '## `Entry Criteria`',
   '- real entry',
   '## `Exit Criteria`',
   '- real exit',
   '## `What Success Looks Like`',
   '- real success'
  ].join('\n')), {
   entryCriteria: true,
   exitCriteria: true,
   successMetrics: true
  });

 const rawHeader = [
  '<header data-kind="template">',
  '## Entry Criteria',
  '- hidden fake entry',
  '## Exit Criteria',
  '- hidden fake exit',
  '## Success Metrics',
  '- hidden fake success',
  '</header>',
  '## Entry Criteria',
  '- real entry',
  '## Exit Criteria',
  '- real exit',
  '## Success Metrics',
  '- real success'
 ].join('\n');
 assert.deepEqual(parseIssueReadinessSections(rawHeader), {
  entryCriteria: true,
  exitCriteria: true,
  successMetrics: true
 });
 const overflowingRawHeaders = `${'<header>'.repeat(17)}\n` +
  '## Entry Criteria\nFake\n## Exit Criteria\nFake\n## Success Metrics\nFake';
 assert.deepEqual(parseIssueReadinessSections(overflowingRawHeaders), {
  entryCriteria: false,
  exitCriteria: false,
  successMetrics: false
 });
 assert.deepEqual(parseIssueReadinessSections([
  '<header>',
  '</header><footer>',
  '## Entry Criteria',
  'Fake entry',
  '## Exit Criteria',
  'Fake exit',
  '## Success Metrics',
  'Fake success',
  '</footer>',
  '## Entry Criteria',
  'Real entry',
  '## Exit Criteria',
  'Real exit',
  '## Success Metrics',
  'Real success'
 ].join('\n')), {
  entryCriteria: true,
  exitCriteria: true,
  successMetrics: true
 });

 const rawHtmlStack = [];
 assert.equal(updateReadinessRawHtmlBlocks('<header data-note="', rawHtmlStack), false);
 assert.deepEqual(rawHtmlStack, []);
 assert.equal(updateReadinessRawHtmlBlocks('<header>', rawHtmlStack), true);
 assert.deepEqual(rawHtmlStack, ['header']);
 assert.equal(updateReadinessRawHtmlBlocks('</main>', rawHtmlStack), true);
 assert.deepEqual(rawHtmlStack, ['header']);
 assert.equal(updateReadinessRawHtmlBlocks('</header>', rawHtmlStack), true);
 assert.deepEqual(rawHtmlStack, []);
 for (let index = 0; index < 17; index += 1) {
  updateReadinessRawHtmlBlocks('<header>', rawHtmlStack);
 }
 assert.equal(rawHtmlStack.length, 17);
 assert.equal(updateReadinessRawHtmlBlocks('</article>', rawHtmlStack), true);
 assert.equal(Object.hasOwn(rawHtmlStack, 16), false);
});
