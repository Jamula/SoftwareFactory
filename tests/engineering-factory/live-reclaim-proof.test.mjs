import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evaluateUniversalIssueClaim} from '../../tools/engineering-coordinator/work-queue-cas.mjs';
import {isIssueActivelyWorked,sortMilestoneIssues} from '../../tools/engineering-factory/factory-board.mjs';

const apiRoot='https://api.github.com/repos/Jamula/SoftwareFactory';
const proofPath='tests/engineering-factory/live-reclaim-proof.test.mjs';
async function readJson(url) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10_000),headers:{
    accept:'application/vnd.github+json',
    'X-GitHub-Api-Version':'2022-11-28'
  }});
  assert.equal(response.ok,true,`GitHub metadata read failed: ${response.status}`);
  return response.json();
}

test('live hosted proof reclaims an expired same-harness bot lease and the board sees it', {timeout:30_000}, async()=> {
  const [issue,ref,content]=await Promise.all([
    readJson(`${apiRoot}/issues/194`),
    readJson(`${apiRoot}/git/ref/heads/work-queue`),
    readJson(`${apiRoot}/contents/state/work-queue-state.json?ref=${encodeURIComponent('refs/heads/work-queue')}`)
  ]);
  assert.equal(content.encoding,'base64');
  const state=JSON.parse(Buffer.from(content.content.replace(/\n/g,''),'base64').toString('utf8'));
  const nowMs=Date.now();
  assert.ok(state.entries[0].leaseExpiresAtMs<=nowMs);
  const claim=evaluateUniversalIssueClaim({
    repository:'Jamula/SoftwareFactory',
    repositoryId:1471342715,
    harness:'copilot-cloud-agent',
    candidate:{issueNumber:194,lane:'live-reclaim-proof',ownedPaths:[proofPath],generation:2},
    githubIssue:{
      number:194,
      state:issue.state,
      assignees:issue.assignees.map(item=>item.login),
      labels:issue.labels.map(item=>item.name),
      openLinkedPullRequests:[]
    },
    activeLeases:state.entries,
    onboardingConsent:{
      repository:'Jamula/SoftwareFactory',
      repositoryId:1471342715,
      stage:'STAGE_2_AUTONOMOUS_ACCEPTED',
      userGoApproved:true,
      approvedBy:'cyrusjamula',
      approvedIssues:[194]
    },
    nowMs
  });
  const boardIssue={
    number:194,
    state:'OPEN',
    linkedPullNumbers:[],
    assignees:issue.assignees.map(item=>item.login),
    labels:issue.labels.map(item=>item.name)
  };
  const idle={number:999,state:'OPEN',linkedPullNumbers:[],assignees:[],labels:[]};
  const sorted=sortMilestoneIssues([idle,boardIssue]);
  console.log(JSON.stringify({runId:process.env.GITHUB_RUN_ID??null,ref:'refs/heads/work-queue',refOid:ref.object.sha,leaseWorkId:state.entries[0]?.workId,leaseExpiresAtMs:state.entries[0]?.leaseExpiresAtMs,claimEligible:claim.eligible,claimReason:claim.reason,reclaimedExpiredBotLease:claim.reclaimedExpiredBotLease,boardActivelyWorked:isIssueActivelyWorked(boardIssue),firstBoardIssue:sorted[0].number}));
  assert.equal(claim.eligible,true);
  assert.equal(claim.reason,'SHADOW_CLAIM_ELIGIBLE');
  assert.equal(claim.reclaimedExpiredBotLease,true);
  assert.equal(isIssueActivelyWorked(boardIssue),true);
  assert.equal(sorted[0].number,194);
});