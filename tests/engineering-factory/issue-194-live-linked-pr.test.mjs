import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evaluateUniversalIssueClaim} from '../../tools/engineering-coordinator/work-queue-cas.mjs';

const apiRoot='https://api.github.com/repos/Jamula/SoftwareFactory';
const proofPath='tests/engineering-factory/issue-194-live-linked-pr.test.mjs';
async function readJson(path) {
  const response=await fetch(path,{redirect:'error',signal:AbortSignal.timeout(10_000),headers:{
    accept:'application/vnd.github+json',
    'X-GitHub-Api-Version':'2022-11-28'
  }});
  assert.equal(response.ok,true,`GitHub metadata read failed: ${response.status}`);
  return response.json();
}

test('live hosted proof rejects an open PR linked to issue 194', {timeout:30_000}, async()=> {
  const issue=await readJson(`${apiRoot}/issues/194`);
  let linkedPullRequests=[];
  for(let attempt=0;attempt<5 && linkedPullRequests.length===0;attempt++) {
    const timeline=await readJson(`${apiRoot}/issues/194/timeline?per_page=100`);
    const numbers=[...new Set(timeline
      .filter(event=>event.event==='cross-referenced' && event.source?.issue?.pull_request)
      .map(event=>event.source.issue.number))];
    for(const number of numbers) {
      const pr=await readJson(`${apiRoot}/pulls/${number}`);
      if(pr.state==='open') linkedPullRequests.push({number,isDraft:pr.draft,state:'open'});
    }
    if(linkedPullRequests.length===0 && attempt<4) await new Promise(resolve=>setTimeout(resolve,2_000));
  }
  assert.ok(linkedPullRequests.length>0,'expected an open linked PR on issue 194');
  const result=evaluateUniversalIssueClaim({
    repository:'Jamula/SoftwareFactory',
    repositoryId:1471342715,
    candidate:{issueNumber:194,lane:'live-proof-194',ownedPaths:[proofPath],generation:1},
    githubIssue:{
      number:194,
      state:issue.state,
      assignees:issue.assignees.map(item=>item.login),
      labels:issue.labels.map(item=>item.name),
      openLinkedPullRequests:linkedPullRequests
    },
    activeLeases:[],
    onboardingConsent:{
      repository:'Jamula/SoftwareFactory',
      repositoryId:1471342715,
      stage:'STAGE_2_AUTONOMOUS_ACCEPTED',
      userGoApproved:true,
      approvedBy:'cyrusjamula',
      approvedIssues:[194]
    },
    nowMs:Date.now()
  });
  console.log(JSON.stringify({runId:process.env.GITHUB_RUN_ID??null,headSha:process.env.GITHUB_SHA??null,linkedPullRequests,resultReason:result.reason}));
  assert.equal(result.eligible,false);
  assert.equal(result.reason,'ACTIVE_LINKED_PR_EXISTS');
});