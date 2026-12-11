import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evaluateUniversalIssueClaim} from '../../tools/engineering-coordinator/work-queue-cas.mjs';

const apiRoot='https://api.github.com/repos/Jamula/SoftwareFactory';
const proofPath='tests/engineering-factory/live-cas-proof.test.mjs';
async function readJson(url) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10_000),headers:{
    accept:'application/vnd.github+json',
    'X-GitHub-Api-Version':'2022-11-28'
  }});
  assert.equal(response.ok,true,`GitHub metadata read failed: ${response.status}`);
  return response.json();
}

test('live hosted proof rejects an active refs heads work-queue lease', {timeout:30_000}, async()=> {
  const [issue,ref,content]=await Promise.all([
    readJson(`${apiRoot}/issues/194`),
    readJson(`${apiRoot}/git/ref/heads/work-queue`),
    readJson(`${apiRoot}/contents/state/work-queue-state.json?ref=${encodeURIComponent('refs/heads/work-queue')}`)
  ]);
  assert.equal(content.encoding,'base64');
  const state=JSON.parse(Buffer.from(content.content.replace(/\n/g,''),'base64').toString('utf8'));
  const result=evaluateUniversalIssueClaim({
    repository:'Jamula/SoftwareFactory',
    repositoryId:1471342715,
    candidate:{issueNumber:194,lane:'live-cas-contender',ownedPaths:[proofPath],generation:2},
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
    nowMs:Date.now()
  });
  console.log(JSON.stringify({runId:process.env.GITHUB_RUN_ID??null,ref:'refs/heads/work-queue',refOid:ref.object.sha,stateSequence:state.sequence,leaseWorkId:state.entries[0]?.workId,resultReason:result.reason}));
  assert.equal(result.eligible,false);
  assert.equal(result.reason,'DUPLICATE_ISSUE_CLAIM');
});