import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {Readable} from 'node:stream';
import {run,runCliIfDirect,MAX_INPUT_UTF8_BYTES,MAX_HOSTED_PERSISTENCE_INPUT_UTF8_BYTES} from '../../tools/engineering-factory/run.mjs';
import {createSignals,receiptStageRows} from '../../tools/engineering-factory/telemetry.mjs';
import {aggregateStage} from '../../tools/engineering-factory/stage-aggregate.mjs';
import {plan} from '../../tools/engineering-factory/shadow-runtime.mjs';
import {createChiefOfStaffHandoff} from '../../tools/engineering-coordinator/chief-of-staff.mjs';

function hostedProofFixture(now=1000,maxAge=200) {
 const repositoryId=1471342715,repository='Jamula/SoftwareFactory',headSha='a'.repeat(40);
 const ref='refs/heads/work-queue',preWriteOid='8'.repeat(40),postWriteOid='9'.repeat(40);
 const reference={kind:'priority',id:1,source:'issue',sourceId:214,digest:'b'.repeat(64)};
 const handoff=createChiefOfStaffHandoff({repositoryId,repository,headSha,sequence:4,generation:2,
  createdAtMs:now-50,maxAgeMs:maxAge,writer:{source:'trusted-default-branch-workflow',
   workflowRunId:5001,runAttempt:1,actorType:'github-actions'},references:[reference]}).handoff;
 const run={evidenceSource:'github-actions-run',repositoryId,repository,host:'github-hosted',
  workflowPath:'.github/workflows/chief-of-staff.yml',runAttempt:1,sourceRef:'refs/heads/main',
  headSha,actorType:'github-actions',conclusion:'success'};
 const proof={schemaVersion:1,repositoryId,repository,authorizedRepositoryIds:[repositoryId],
  defaultBranchRef:'refs/heads/main',headSha,nowMs:now,maxAgeMs:maxAge,minSequence:4,minGeneration:2,
  writeRun:{...run,workflowRunId:5001,startedAtMs:now-70,completedAtMs:now-45},
  resumeRun:{...run,workflowRunId:5002,startedAtMs:now-40,completedAtMs:now-10,
   fetchedRecordOid:postWriteOid,fetchedAtMs:now-30},
  store:{evidenceSource:'github-protected-ref',repositoryId,repository,ref,rulesetId:28054442,
   protected:true,nonForceCasVerified:true,retentionDays:30,leastPrivilegeVerified:true,preWriteOid,postWriteOid},
  record:{evidenceSource:'github-ref-object',repositoryId,repository,ref,objectId:postWriteOid,
   committedAtMs:now-48,handoff},
  observations:[{...reference,repositoryId,observedAtMs:now-25,state:'current'}],nonAuthoritativeHints:[],
  outcomes:{liveDispatchOccurred:false,liveMergeOccurred:false,credentialsProvisioned:false,
   telemetryExportOccurred:false,paidUsageMicros:0}};
 const recovery={schemaVersion:1,repositoryId,repository,hostedResumeEvidence:proof,runRecords:[
  {workflowRunId:5001,runAttempt:1,repositoryId,repository,workerId:'worker-write',workId:'issue-214',
   idempotencyKey:'chief-214-recovery',leaseGeneration:2,leaseAcquiredAtMs:now-65,leaseExpiresAtMs:now-40,
   transition:'stopped',transitionAtMs:now-45,stopRequested:true,casUpdate:true,forceUpdate:false},
  {workflowRunId:5002,runAttempt:1,repositoryId,repository,workerId:'worker-resume',workId:'issue-214',
   idempotencyKey:'chief-214-recovery',leaseGeneration:3,leaseAcquiredAtMs:now-30,leaseExpiresAtMs:now+60000,
   transition:'restarted',transitionAtMs:now-30,stopRequested:false,casUpdate:true,forceUpdate:false}
 ]};
 return {proof,recovery};
}

test('runner exposes sanitized optional telemetry for available command stages',async()=>{
 const measurements=[],spans=[];
 const observe=createSignals({
  clock:()=>10,
  meter:{createCounter:()=>({add:(...args)=>measurements.push(args)}),
   createHistogram:()=>({record:(...args)=>measurements.push(args)})},
  tracer:{startSpan:name=>({setAttributes:attrs=>spans.push({name,attrs}),end(){}})}
 });
 const output=[],failures=[];
 const result={shadow:true,ready:[1,2],reason:'SHADOW_PLAN',private:'must not reach telemetry'};
 const inventory={shadow:true,evidenceComplete:false,private:'inventory detail'};
 const pull={shadow:true,evidenceComplete:false,reconciled:false,reason:'TRUST_UNKNOWN',private:'pull detail'};
 const issue={shadow:true,evidenceComplete:false,reconciled:false,reason:'READ_FAILED',private:'issue detail'};
 const options={observe,write:value=>output.push(value),fail:value=>failures.push(value)};
 assert.equal(await run([], {...options,replay:()=>result}),0);
 assert.equal(await run(['--inventory'], {...options,inventory:async()=>inventory}),0);
 assert.equal(await run(['--reconcile-pull'], {...options,reconcile:async()=>pull}),0);
 assert.equal(await run(['--reconcile-issue'], {...options,reconcileIssue:async()=>issue}),0);
 const attributes=measurements.filter((_,i)=>i%2===0).map(([,attrs])=>attrs);
 assert.deepEqual(attributes.map(({stage})=>stage),
  ['evaluate','reconcile','reconcile','reconcile']);
 assert.deepEqual(attributes.map(({outcome,reason})=>({outcome,reason})),[
  {outcome:'eligible',reason:'NONE'},
  {outcome:'unknown',reason:'NONE'},
  {outcome:'blocked',reason:'SECURITY'},
  {outcome:'failed',reason:'RUNTIME'}
 ]);
 const telemetry=JSON.stringify({measurements,spans});
 for(const privateValue of ['must not reach telemetry','inventory detail','pull detail','issue detail','TRUST_UNKNOWN','READ_FAILED'])
  assert.equal(telemetry.includes(privateValue),false);
 assert.equal(output.length,4);
 assert.equal(output[1],JSON.stringify(inventory));
 assert.equal(output[2],JSON.stringify(pull));
 assert.equal(output[3],JSON.stringify(issue));
 assert.deepEqual(failures,[]);
});

test('runner defaults to no-op observation and preserves command results',async()=>{
 const result={shadow:true,evidenceComplete:false,reason:'INVENTORY_ONLY'};
 const output=[];
 assert.equal(await run(['--inventory'],{inventory:async()=>result,write:value=>output.push(value)}),0);
 assert.deepEqual(output,[JSON.stringify(result)]);
});

test('identity-only reconciliation stays unknown and unrecognized reasons stay bounded',async()=>{
 const measurements=[],output=[];
 const observe=createSignals({
  meter:{createCounter:()=>({add:(...args)=>measurements.push(args)}),
   createHistogram:()=>({record:(...args)=>measurements.push(args)})},
  tracer:{startSpan:()=>({setAttributes(){},end(){}})}
 });
 const matched={shadow:true,evidenceComplete:false,reconciled:true,reason:'PULL_IDENTITY_MATCHED',private:'pull metadata'};
 const unrecognized={shadow:true,evidenceComplete:false,reconciled:true,reason:'sensitive failure detail',private:'issue metadata'};
 const options={observe,write:value=>output.push(value),fail:assert.fail};
 assert.equal(await run(['--reconcile-pull'],{...options,reconcile:async()=>matched}),0);
 assert.equal(await run(['--reconcile-issue'],{...options,reconcileIssue:async()=>unrecognized}),0);
 const attributes=measurements.filter((_,i)=>i%2===0).map(([,attrs])=>attrs);
 assert.deepEqual(attributes.map(({outcome,reason})=>({outcome,reason})),[
  {outcome:'unknown',reason:'NONE'},
  {outcome:'unknown',reason:'OTHER'}
 ]);
 assert.deepEqual(output,[JSON.stringify(matched),JSON.stringify(unrecognized)]);
 assert.equal(JSON.stringify({measurements,attributes}).includes('sensitive failure detail'),false);
 assert.equal(JSON.stringify({measurements,attributes}).includes('pull metadata'),false);
 assert.equal(JSON.stringify({measurements,attributes}).includes('issue metadata'),false);
});

test('explicit planner denials are blocked while no-ready-work stays unknown',async()=>{
 const measurements=[];
 const observe=createSignals({
  meter:{createCounter:()=>({add:(...args)=>measurements.push(args)}),
   createHistogram:()=>({record:(...args)=>measurements.push(args)})},
  tracer:{startSpan:()=>({setAttributes(){},end(){}})}
 });
 const reasons=['STOPPED','CAPACITY_UNKNOWN','INVALID_TASKS','UNKNOWN_DEPENDENCY',
  'DEPENDENCY_CYCLE','ACTIVE_OWNERSHIP_CONFLICT','NO_READY_WORK'];
 for(const reason of reasons)
  assert.equal(await run(['--smoke'],{observe,replay:()=>({shadow:true,ready:[],reason}),write:()=>{}}),1);
 const attributes=measurements.filter((_,i)=>i%2===0).map(([,attrs])=>attrs);
 assert.deepEqual(attributes.map(({outcome})=>outcome),[
  'blocked','blocked','blocked','blocked','blocked','blocked','unknown'
 ]);
 assert.deepEqual(attributes.map(({reason})=>reason),[
  'POLICY','QUOTA','INVALID_EVIDENCE','DEPENDENCY','DEPENDENCY','POLICY','NONE'
 ]);
});

test('runner rejects unsupported commands without invoking telemetry',async()=>{
 const writes=[],failures=[];
 assert.equal(await run(['--unknown'],{observe:()=>assert.fail('telemetry must not run'),
  write:value=>writes.push(value),fail:value=>failures.push(value)}),2);
 assert.deepEqual(writes,[]);
 assert.match(failures[0],/^Usage:/);
});

test('runner prepares hosted-persistence evidence receipts without activating live operations',async()=>{
 const head='a'.repeat(40);
 const input={
  schemaVersion:1,
  repositoryId:1471342715,
  repository:'Jamula/SoftwareFactory',
  authorizedRepositoryIds:[1471342715],
  defaultBranchRef:'refs/heads/main',
  headSha:head,
  nowMs:2000,
  maxAgeMs:1000,
  controlPlane:{
   evidenceSource:'github-read-only-control-plane',
   repositoryId:1471342715,
   repository:'Jamula/SoftwareFactory',
   defaultBranchRef:'refs/heads/main',
   headSha:head,
   observedAtMs:1900,
   ref:'refs/heads/work-queue',
   refPresent:true,
   refOid:'b'.repeat(40),
   rulesetId:42,
   protected:true,
   nonForceCasVerified:true,
   retentionDays:30,
   writerSource:'owner-approved-broker',
   writerId:'broker-214',
   writerRef:'refs/heads/work-queue',
   writerCapabilities:['read','write-non-force'],
   leastPrivilegeVerified:true,
   githubHostedExecutionVerified:true,
   persistEnabled:false,
   brokerConfigured:true,
   stopVerified:true,
   rollbackVerified:true
  },
  queueState:{evidenceSource:'github-work-queue-state',repositoryId:1471342715,repository:'Jamula/SoftwareFactory',
   ref:'refs/heads/work-queue',refOid:'b'.repeat(40),observedAtMs:1900,
   state:{schemaVersion:1,protocol:'v3',sequence:0,nextGeneration:1,entries:[],recoveryReceipts:[]}},
  ownerApproval:{
   evidenceSource:'github-owner-decision',
   repositoryId:1471342715,
   repository:'Jamula/SoftwareFactory',
   approvalId:9,
   scope:'synthetic-two-run-reconstruction-recovery',
   headSha:head,
   approved:true,
   revoked:false,
   approver:'repo-owner',
   actorType:'human',
   approvedAtMs:1800,
   requester:'proof-requester',
   writerId:'broker-214',
   writerRef:'refs/heads/work-queue',
   writerCapabilities:['write-non-force','read'],
   authorizedApprovers:['repo-owner']
  },
  budget:{
   includedOnly:true,overageDisabled:true,authorityVerified:true,hardStopEnforced:true,
   paidUsageMicros:0,remaining:20,reserved:2,active:1,maxActive:4,unitsPerRun:3,observedAtMs:1900
  }
 };
 const rawOut=[],receiptOut=[],blockedOut=[],mismatchOut=[];
 assert.equal(await run(['--verify-hosted-persistence'],{
  input,clock:()=>2001,write:v=>rawOut.push(JSON.parse(v))
 }),0);
 assert.equal(rawOut[0].reason,'HOSTED_PERSISTENCE_GATE_SATISFIED');
 assert.equal(rawOut[0].ready,true);
 assert.equal(rawOut[0].accepted,false);
 assert.equal(rawOut[0].liveActivation,false);
 assert.equal(rawOut[0].requiredHostedRuns,2);

 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{
  input,clock:()=>2001,env:{},write:v=>receiptOut.push(JSON.parse(v))
 }),0);
 assert.equal(receiptOut[0].stage,'evaluate');
 assert.equal(receiptOut[0].outcome,'eligible');
 assert.equal(receiptOut[0].reason,'NONE');

 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{
  input:{...input,controlPlane:{...input.controlPlane,refPresent:false,refOid:null},
   queueState:{...input.queueState,refOid:null}},
  clock:()=>2001,env:{},write:v=>blockedOut.push(JSON.parse(v))
 }),0);
 assert.equal(blockedOut[0].outcome,'blocked');
 assert.equal(blockedOut[0].reason,'SECURITY');

 assert.equal(await run(['--verify-hosted-persistence'],{
  input:{...input,controlPlane:{...input.controlPlane,repositoryId:8}},
  verifyHostedPersistence:()=>assert.fail('must not evaluate cross-repository evidence'),clock:()=>2001,
  write:v=>mismatchOut.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchOut[0].reason,'HOSTED_REPOSITORY_MISMATCH');
 const expectedFlags={shadow:true,accepted:false,ready:false,liveActivation:false,liveDispatch:false,
  liveMerge:false,credentialsProvisioned:false,externalCallsMade:false,hostedPersistenceVerified:false,
  independentGitHubAttestationRequired:true};
 for(const value of [mismatchOut[0]]) {
  for(const [key,flag] of Object.entries(expectedFlags)) assert.equal(value[key],flag);
 }
 for(const change of [
  {repository:'Other/Repo'}, {defaultBranchRef:'refs/heads/release'},
  {controlPlane:{...input.controlPlane,repository:'Other/Repo'}},
  {controlPlane:{...input.controlPlane,defaultBranchRef:'refs/heads/release'}},
  {ownerApproval:{...input.ownerApproval,repository:'Other/Repo'}},
  {queueState:{...input.queueState,repository:'Other/Repo'}}
 ]) {
  const output=[];
  assert.equal(await run(['--verify-hosted-persistence'],{input:{...input,...change},
  verifyHostedPersistence:()=>assert.fail('must not evaluate mismatched binding'),clock:()=>2001,
   write:v=>output.push(JSON.parse(v))}),0);
  assert.equal(output[0].reason,'HOSTED_REPOSITORY_MISMATCH');
  for(const [key,flag] of Object.entries(expectedFlags)) assert.equal(output[0][key],flag);
 }
 const generic=[];
 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{
  env:{FACTORY_INPUT_JSON:'{'},clock:()=>2001,write:v=>generic.push(JSON.parse(v))
 }),1);
 assert.equal(generic[0].reason,'INVALID_EVIDENCE');
 const invalid=[];
 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{
  input,verifyHostedPersistence:()=>({ready:true,reason:'HOSTED_PERSISTENCE_GATE_SATISFIED'}),
  env:{},clock:()=>2001,write:v=>invalid.push(JSON.parse(v))
 }),0);
 assert.equal(invalid[0].reason,'INVALID_EVIDENCE');
 assert.equal(invalid[0].outcome,'blocked');
 for(const [reason,expected] of [
  ['STALE_HOSTED_CONTROL_PLANE','STALE'],['INVALID_HOSTED_QUEUE_EVIDENCE','INVALID_EVIDENCE'],
  ['STALE_BUDGET','STALE'],['INVALID_BUDGET','INVALID_EVIDENCE'],
  ['HOSTED_REPOSITORY_MISMATCH','SECURITY'],['SELF_APPROVAL_FORBIDDEN','REVIEW'],
  ['HOSTED_OWNER_APPROVAL_HEAD_MISMATCH','STALE'],['ACTIVE_WORK_QUEUE_ENTRY','LEASE'],
  ['READ_FAILED','RUNTIME'],['CLOCK_UNAVAILABLE','RUNTIME']
 ]) {
  const out=[];
  assert.equal(await run(['--verify-hosted-persistence','--receipt'],{input,
   verifyHostedPersistence:()=>({ready:false,reason}),env:{},clock:()=>2001,write:v=>out.push(JSON.parse(v))}),0);
  assert.equal(out[0].reason,expected);
  assert.equal(out[0].outcome,['READ_FAILED','CLOCK_UNAVAILABLE'].includes(reason)?'failed':'blocked');
 }
 const queueReceipt=[];
 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{input,
  verifyHostedPersistence:()=>({ready:false,reason:'HOSTED_PERSISTENCE_GATE_BLOCKED',
   blockers:['ACTIVE_WORK_QUEUE_ENTRY','OWNER_LIVE_ACTIVATION_REQUIRED']}),
  env:{},clock:()=>2001,write:v=>queueReceipt.push(JSON.parse(v))}),0);
 assert.equal(queueReceipt[0].reason,'LEASE');
 const provenance=[];
 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{input,
  verifyHostedPersistence:()=>({ready:false,reason:'HOSTED_PERSISTENCE_GATE_BLOCKED',
   blockers:['HOSTED_QUEUE_RECOVERY_PROVENANCE_UNVERIFIED']}),
  env:{},clock:()=>2001,write:v=>provenance.push(JSON.parse(v))}),0);
 assert.equal(provenance[0].reason,'INVALID_EVIDENCE');
 const nonplain=[],failures=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,verifyHostedPersistence:()=>null,
  env:{},clock:()=>2001,write:v=>nonplain.push(JSON.parse(v))}),0);
 assert.equal(nonplain[0].reason,'EVIDENCE_UNKNOWN');
 const unknown=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,verifyHostedPersistence:()=>({ready:false,reason:'UNRECOGNIZED'}),
  env:{},clock:()=>2001,write:v=>unknown.push(JSON.parse(v))}),0);
 assert.equal(unknown[0].reason,'UNRECOGNIZED');
 const genericHook=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,
  verifyHostedPersistence:()=>({ready:false,reason:'READ_FAILED',liveActivation:true,ownerDecisionRequests:[{code:'test'}]}),
  env:{},clock:()=>2001,write:v=>genericHook.push(JSON.parse(v))}),0);
 for(const [key,flag] of Object.entries(expectedFlags)) assert.equal(genericHook[0][key],flag);
 assert.deepEqual(genericHook[0].ownerDecisionRequests,[{code:'test'}]);
 assert.equal(await run(['--verify-hosted-persistence'],{input,verifyHostedPersistence:()=>{throw Error('private');},
  env:{},clock:()=>2001,write:v=>nonplain.push(JSON.parse(v)),fail:v=>failures.push(v)}),1);
 assert.deepEqual(failures,['FACTORY_RUN_FAILED']);
 assert.equal(nonplain[1].reason,'READ_FAILED');
 for(const [key,flag] of Object.entries(expectedFlags)) assert.equal(nonplain[1][key],flag);
 const thrownReceipt=[];
 assert.equal(await run(['--verify-hosted-persistence','--receipt'],{input,
  verifyHostedPersistence:()=>{throw Error('private');},env:{},clock:()=>2001,
  write:v=>thrownReceipt.push(JSON.parse(v)),fail:()=>{}}),1);
 assert.equal(thrownReceipt[0].outcome,'failed');
 assert.equal(thrownReceipt[0].reason,'RUNTIME');
 const side=[],sideReceipt=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,verifyHostedPersistence:()=>{throw Error('private');},
  env:{},clock:()=>2001,write:v=>side.push(JSON.parse(v)),writeReceipt:v=>sideReceipt.push(v),fail:()=>{}}),1);
 assert.equal(side[0].reason,'READ_FAILED');
 assert.equal(sideReceipt[0].stage,'evaluate');
 assert.equal(sideReceipt[0].reason,'RUNTIME');
 const clockInput=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,verifyHostedPersistence:value=>{
  clockInput.push(value); return {ready:false,reason:'CLOCK_CHECK'};},env:{},clock:()=>3000,write:()=>{}}),0);
 assert.equal(clockInput[0].nowMs,3000);
 assert.equal(input.nowMs,2000);
 const stale=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,env:{},clock:()=>4000,
  write:v=>stale.push(JSON.parse(v))}),0);
 assert.equal(stale[0].reason,'STALE_HOSTED_CONTROL_PLANE');
 const unavailable=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input,env:{},clock:()=>NaN,
  write:v=>unavailable.push(JSON.parse(v))}),0);
 assert.equal(unavailable[0].reason,'CLOCK_UNAVAILABLE');
 assert.equal(await run(['--verify-hosted-persistence'],{input:{...input,nowMs:'invalid'},env:{},clock:()=>2001,
  write:v=>unavailable.push(JSON.parse(v))}),0);
 assert.equal(unavailable[1].reason,'INVALID_HOSTED_PERSISTENCE_GATE');
 const consumer=[];
 assert.equal(await run(['--verify-hosted-persistence'],{
  repositoryId:8,repository:'Other/Repo',input:{...input,repositoryId:8},env:{},clock:()=>2001,
  verifyHostedPersistence:()=>assert.fail('consumer branch must be trusted'),
  write:v=>consumer.push(JSON.parse(v))
 }),0);
 assert.equal(consumer[0].reason,'HOSTED_REPOSITORY_MISMATCH');
 const trustedConsumer=[];
 assert.equal(await run(['--verify-hosted-persistence'],{
  repositoryId:8,repository:'Other/Repo',branch:'release',env:{},clock:()=>2001,
  input:{repositoryId:8,repository:'Other/Repo',defaultBranchRef:'refs/heads/release'},
  verifyHostedPersistence:()=>({ready:false,reason:'HOSTED_PERSISTENCE_GATE_BLOCKED',blockers:[]}),
  write:v=>trustedConsumer.push(JSON.parse(v))
 }),0);
 assert.equal(trustedConsumer[0].reason,'HOSTED_PERSISTENCE_GATE_BLOCKED');
 let getterCalls=0;
 const options={input,env:{},clock:()=>2001,write:()=>{},verifyHostedPersistence:undefined};
 Object.defineProperty(options,'verifyHostedPersistence',{enumerable:true,get(){getterCalls++;throw Error('getter');}});
 assert.equal(await run(['--verify-hosted-persistence'],options),1);
 assert.equal(getterCalls,0);
 const entries=Array.from({length:250},(_,index)=>{
  const issueNumber=214+index;
  return {workId:`1471342715:issue:${issueNumber}`,targetType:'issue',repository:'Jamula/SoftwareFactory',
   repositoryId:1471342715,issueNumber,pullNumber:null,headSha:null,lane:`lane-${index}`,
   ownedPaths:Array.from({length:8},(_,path)=>`src/${index}-${path}-${'a'.repeat(145)}.mjs`),status:'requeued',
   generation:index+1,attempts:1,maxAttempts:3,workerId:'worker-1',runId:51,runAttempt:1,
   claimedAtMs:1800,leaseTtlMs:100,leaseExpiresAtMs:1900,maxExecutionMs:1000,executionDeadlineMs:2800};
 });
 const large={...input,queueState:{...input.queueState,state:{...input.queueState.state,entries,sequence:500,nextGeneration:251}}};
 assert.ok(Buffer.byteLength(JSON.stringify(large),'utf8')>MAX_INPUT_UTF8_BYTES);
 const largeOut=[];
 assert.equal(await run(['--verify-hosted-persistence'],{input:{...large,queueState:{...large.queueState,
  state:{...large.queueState.state,sequence:251}}},env:{},clock:()=>2001,
  write:v=>largeOut.push(JSON.parse(v))}),0);
 assert.equal(largeOut[0].reason,'INVALID_HOSTED_QUEUE_EVIDENCE');
 assert.equal(await run(['--verify-hosted-persistence'],{input:large,env:{},clock:()=>2001,
  write:v=>largeOut.push(JSON.parse(v))}),0);
 assert.equal(largeOut[1].ready,true);
 assert.equal(await run(['--verify-hosted-persistence'],{input:JSON.stringify(large),env:{},clock:()=>2001,
  write:v=>largeOut.push(JSON.parse(v))}),0);
 assert.equal(largeOut[2].ready,true);
 const oversized=' '.repeat(MAX_HOSTED_PERSISTENCE_INPUT_UTF8_BYTES+1);
 assert.equal(await run(['--verify-hosted-persistence'],{input:oversized,env:{},clock:()=>2001,
  write:v=>largeOut.push(JSON.parse(v))}),1);
 assert.equal(largeOut[3].reason,'RESPONSE_LIMIT');
 const stdinOut=[];
 assert.equal(await run(['--verify-hosted-persistence','--input-stdin'],{
  stdin:Readable.from([JSON.stringify(large)]),env:{},clock:()=>2001,
  write:v=>stdinOut.push(JSON.parse(v))
 }),0);
 assert.equal(stdinOut[0].ready,true);
 assert.equal(await run(['--verify-hosted-persistence','--input-stdin'],{
  stdin:Readable.from([Buffer.alloc(MAX_HOSTED_PERSISTENCE_INPUT_UTF8_BYTES+1)]),env:{},clock:()=>2001,
  write:v=>stdinOut.push(JSON.parse(v))
 }),1);
 assert.equal(stdinOut[1].reason,'RESPONSE_LIMIT');
 assert.equal(await run(['--verify-hosted-persistence','--input-stdin'],{
  stdin:Readable.from([Buffer.from([255])]),env:{},clock:()=>2001,
  write:v=>stdinOut.push(JSON.parse(v))
 }),1);
 assert.equal(stdinOut[2].reason,'EVIDENCE_UNKNOWN');
 assert.equal(await run(['--verify-hosted-persistence','--input-stdin'],{
  input,stdin:Readable.from([JSON.stringify(input)]),env:{},clock:()=>2001,
  write:v=>stdinOut.push(JSON.parse(v))
 }),1);
 assert.equal(stdinOut[3].reason,'EVIDENCE_UNKNOWN');
 let stdinGetterCalls=0;
 const badStream={};
 Object.defineProperty(badStream,Symbol.asyncIterator,{get(){stdinGetterCalls++;throw Error('getter');}});
 assert.equal(await run(['--verify-hosted-persistence','--input-stdin'],{
  stdin:badStream,env:{},clock:()=>2001,write:v=>stdinOut.push(JSON.parse(v))
 }),1);
 assert.equal(stdinOut[4].reason,'EVIDENCE_UNKNOWN');
 assert.equal(stdinGetterCalls,0);
 assert.equal(await run(['--inventory','--input-stdin'],{env:{},write:()=>{},fail:()=>{}}),2);
 const now=Date.now();
 const executableInput={...large,nowMs:now,maxAgeMs:60000,
  controlPlane:{...large.controlPlane,observedAtMs:now-100},
  queueState:{...large.queueState,observedAtMs:now-100,state:{...large.queueState.state,
   entries:large.queueState.state.entries.map(entry=>({...entry,claimedAtMs:now-200,
    leaseExpiresAtMs:now-100,executionDeadlineMs:now+800}))}},
  ownerApproval:{...large.ownerApproval,approvedAtMs:now-100},
  budget:{...large.budget,observedAtMs:now-100}};
 const childEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  !key.startsWith('FACTORY_')&&!key.startsWith('GITHUB_')));
 const subprocess=spawnSync(process.execPath,['tools/engineering-factory/run.mjs','--verify-hosted-persistence',
  '--input-stdin','--receipt'],{input:JSON.stringify(executableInput),encoding:'utf8',
  env:{...childEnv,GITHUB_ACTIONS:'false'},maxBuffer:1024*1024,timeout:15000});
 assert.equal(subprocess.status,0,subprocess.stderr||subprocess.error?.message);
 const subprocessReceipt=JSON.parse(subprocess.stdout);
 assert.equal(subprocessReceipt.valid,true);
 assert.equal(subprocessReceipt.stage,'evaluate');
 assert.equal(subprocessReceipt.outcome,'eligible',JSON.stringify(subprocessReceipt));
 let inheritedCalls=0;
 const inherited=Object.create({get input(){inheritedCalls++;throw Error('getter');}});
 assert.equal(await run(['--verify-hosted-persistence'],inherited),1);
 assert.equal(inheritedCalls,0);
 let clockGetterCalls=0;
 const badClock={env:{},write:()=>{}};
 Object.defineProperty(badClock,'clock',{get(){clockGetterCalls++;throw Error('clock getter');}});
 assert.equal(await run(['--verify-hosted-persistence'],badClock),1);
 assert.equal(clockGetterCalls,0);
});

test('hosted resume and recovery CLI commands validate evidence without attesting or activating it',async()=>{
 const {proof,recovery}=hostedProofFixture();
 const opts={env:{},clock:()=>1001};
 const invoke=async(command,input,extra={})=>{
  const output=[];
  const code=await run(command,{...opts,input,...extra,write:value=>output.push(JSON.parse(value))});
  return {code,value:output[0]};
 };
 const raw=await invoke(['--verify-hosted-resume'],proof);
 assert.equal(raw.code,0);
 assert.equal(raw.value.reason,'HOSTED_RESUME_EVIDENCE_VALID');
 assert.equal(raw.value.accepted,true);
 assert.equal(raw.value.hostedResumeEvidenceValidated,true);
 assert.equal(raw.value.hostedPersistenceVerified,false);
 assert.equal(raw.value.independentGitHubAttestationRequired,true);
 assert.equal(raw.value.liveDispatch,false);
 assert.equal(raw.value.liveMerge,false);
 const receipt=await invoke(['--verify-hosted-resume','--receipt'],proof);
 assert.equal(receipt.value.stage,'evaluate');
 assert.equal(receipt.value.outcome,'eligible');
 assert.equal(receipt.value.reason,'NONE');
 assert.equal(receipt.value.valid,true);
 assert.equal(JSON.stringify(receipt.value).includes('ownerDecisionRequests'),false);
 const synthetic=await invoke(['--verify-hosted-recovery'],recovery);
 assert.equal(synthetic.code,0);
 assert.equal(synthetic.value.reason,'SYNTHETIC_RECOVERY_RECEIPT_VALID');
 assert.equal(synthetic.value.accepted,false);
 assert.equal(synthetic.value.syntheticReceiptValidated,true);
 assert.equal(synthetic.value.hostedResumeEvidenceValidated,true);
 assert.equal(synthetic.value.hostedPersistenceVerified,false);
 assert.equal(synthetic.value.fencedLeaseGeneration,2);
 assert.equal(synthetic.value.recoveredLeaseGeneration,3);
 assert.equal((await invoke(['--verify-hosted-recovery','--receipt'],recovery)).value.outcome,'eligible');
 assert.equal((await invoke(['--verify-hosted-resume','--receipt'],{...proof,nowMs:'invalid'})).code,0);
 assert.equal((await invoke(['--verify-hosted-resume'],{...proof,nowMs:'invalid'})).value.reason,'INVALID_HOSTED_PROOF_INPUT');
 assert.equal((await invoke(['--verify-hosted-recovery'],{...recovery,hostedResumeEvidence:{...proof,nowMs:'invalid'}})).value.reason,
  'INVALID_HOSTED_PROOF_INPUT');
 assert.equal((await invoke(['--verify-hosted-resume'],undefined)).value.reason,'INVALID_HOSTED_PROOF_INPUT');
 assert.equal((await invoke(['--verify-hosted-recovery'],{...recovery,hostedResumeEvidence:null})).value.reason,
  'INVALID_RECOVERY_RECEIPT_INPUT');
 for(const command of ['--verify-hosted-resume','--verify-hosted-recovery']) {
  const input=command==='--verify-hosted-resume'?proof:recovery;
  assert.equal((await invoke([command],input,{clock:()=>NaN})).value.reason,'CLOCK_UNAVAILABLE');
  assert.equal((await invoke([command],input,{repositoryId:8,repository:'Other/Repo',branch:'main'})).value.reason,
   'HOSTED_REPOSITORY_MISMATCH');
  assert.equal((await invoke([command],input,{input:undefined,env:{FACTORY_INPUT_JSON:'{'}})).code,1);
  assert.equal((await invoke([command,'--input-stdin'],undefined,{stdin:Readable.from([JSON.stringify(input)])})).code,0);
  assert.equal((await invoke([command,'--input-stdin'],undefined,{stdin:Readable.from([Buffer.from([255])])})).value.reason,
   'EVIDENCE_UNKNOWN');
  assert.equal((await invoke([command,'--input-stdin'],undefined,{stdin:Readable.from([' '.repeat(MAX_HOSTED_PERSISTENCE_INPUT_UTF8_BYTES+1)])})).value.reason,
   'RESPONSE_LIMIT');
 }
 assert.equal((await invoke(['--verify-hosted-resume'],{...proof,record:{...proof.record,repositoryId:8}})).value.reason,
  'HOSTED_REPOSITORY_MISMATCH');
 assert.equal((await invoke(['--verify-hosted-recovery'],{...recovery,runRecords:recovery.runRecords.map((run,index)=>
  index===0?{...run,repository:'Other/Repo'}:run)})).value.reason,'HOSTED_REPOSITORY_MISMATCH');
 assert.equal((await invoke(['--verify-hosted-resume','--receipt'],{...proof,store:{...proof.store,protected:false}})).value.reason,
  'SECURITY');
 assert.equal((await invoke(['--verify-hosted-recovery','--receipt'],{...recovery,runRecords:recovery.runRecords.map((run,index)=>
  index===1?{...run,workerId:recovery.runRecords[0].workerId}:run)})).value.reason,'LEASE');
 assert.equal((await invoke(['--verify-hosted-recovery'],{...recovery,runRecords:recovery.runRecords.map((run,index)=>
  index===1?{...run,leaseExpiresAtMs:1000}:run)})).value.reason,'STALE_RECOVERY_LEASE');
 const stale=await invoke(['--verify-hosted-resume'],proof,{clock:()=>1600});
 assert.equal(stale.value.reason,'STALE_HOSTED_RUN');
 const recoveryStale=await invoke(['--verify-hosted-recovery'],recovery,{clock:()=>1600});
 assert.equal(recoveryStale.value.reason,'STALE_HOSTED_RUN');
 const changed=await invoke(['--verify-hosted-resume'],{...proof,nowMs:900},{verifyHostedResume:input=>{
  assert.equal(input.nowMs,1001);
  return {shadow:true,accepted:false,reason:'HOSTED_RECORD_MISSING',hostedBlockers:[],private:'must stay private'};
 }});
 assert.equal(changed.value.reason,'HOSTED_RECORD_MISSING');
 assert.equal(JSON.stringify(changed.value).includes('must stay private'),false);
 const recoveryHook=await invoke(['--verify-hosted-recovery'],recovery,{verifyHostedRecovery:input=>{
  assert.equal(input.hostedResumeEvidence.nowMs,1001);
  return null;
 }});
 assert.equal(recoveryHook.value.reason,'EVIDENCE_UNKNOWN');
 assert.equal((await invoke(['--verify-hosted-resume'],proof,{verifyHostedResume:()=>({accepted:true,reason:'HOSTED_RESUME_EVIDENCE_VALID'})})).value.reason,
  'EVIDENCE_UNKNOWN');
 let getterCalls=0;
 for(const [command,hook] of [['--verify-hosted-resume','verifyHostedResume'],['--verify-hosted-recovery','verifyHostedRecovery']]) {
  const options={env:{},write:()=>{},fail:()=>{}};
  Object.defineProperty(options,hook,{get(){getterCalls++;throw Error('getter');}});
  assert.equal(await run([command],options),1);
 }
 assert.equal(getterCalls,0);
 const failed=await invoke(['--verify-hosted-recovery'],recovery,{verifyHostedRecovery:()=>{throw Error('private');},fail:()=>{}});
 assert.equal(failed.code,1);
 assert.equal(failed.value.reason,'READ_FAILED');
 assert.equal(failed.value.syntheticReceiptValidated,false);
 const failedReceipt=await invoke(['--verify-hosted-resume','--receipt'],proof,{
  verifyHostedResume:()=>{throw Error('private');},fail:()=>{}});
 assert.equal(failedReceipt.value.outcome,'failed');
 assert.equal(failedReceipt.value.reason,'RUNTIME');
 const childEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  !key.startsWith('FACTORY_')&&!key.startsWith('GITHUB_')));
 const child=spawnSync(process.execPath,['tools/engineering-factory/run.mjs','--verify-hosted-recovery',
  '--input-stdin','--receipt'],{input:JSON.stringify(hostedProofFixture(Date.now(),60000).recovery),encoding:'utf8',
  env:{...childEnv,GITHUB_ACTIONS:'false'},maxBuffer:1024*1024,timeout:15000});
 assert.equal(child.status,0,child.stderr||child.error?.message);
 assert.equal(JSON.parse(child.stdout).outcome,'eligible',child.stdout);
});

test('hosted resume and recovery receipts preserve inherited stale and security denials',async()=>{
 const {proof,recovery}=hostedProofFixture();
 const cases=[
  ['STALE_HANDOFF_GENERATION','STALE',input=>({...input,minSequence:5})],
  ['STALE_HANDOFF','STALE',input=>({...input,record:{...input.record,handoff:{
   ...input.record.handoff,headSha:'c'.repeat(40)}}})],
  ['HANDOFF_INTEGRITY_MISMATCH','SECURITY',input=>({...input,record:{...input.record,handoff:{
   ...input.record.handoff,handoffDigest:'c'.repeat(64)}}})],
  ['UNTRUSTED_HINT_AUTHORITY_FORBIDDEN','SECURITY',input=>({...input,nonAuthoritativeHints:[
   {source:'session-summary',kind:'priority',id:1,claimsApproval:true,claimsCompletion:false}]})]
 ];
 for(const command of ['--verify-hosted-resume','--verify-hosted-recovery']) {
  const wrap=input=>command==='--verify-hosted-resume'?input:{...recovery,hostedResumeEvidence:input};
  const hook=command==='--verify-hosted-resume'?'verifyHostedResume':'verifyHostedRecovery';
  const invoke=async(input,extra={})=>{
   const output=[];
   assert.equal(await run([command,'--receipt'],{input:wrap(input),env:{},clock:()=>1001,
    ...extra,write:value=>output.push(JSON.parse(value))}),0);
   return output[0];
  };
  for(const [reason,category,mutate] of cases) {
   const raw=[];
   assert.equal(await run([command],{input:wrap(mutate(proof)),env:{},clock:()=>1001,
    write:value=>raw.push(JSON.parse(value))}),0);
   assert.equal(raw[0].reason,reason);
   const receipt=await invoke(mutate(proof));
   assert.equal(receipt.outcome,'blocked');
   assert.equal(receipt.reason,category);
   assert.equal(JSON.stringify(receipt).includes(reason),false);
  }
  for(const [reason,category] of [
   ['STALE_OBSERVATION','STALE'],['EVIDENCE_REVOKED','STALE'],
   ['UNTRUSTED_HANDOFF_WRITER','SECURITY'],['EVIDENCE_CONFLICT','SECURITY'],
   ['INVALID_CONTEXT','INVALID_EVIDENCE'],['INVALID_HANDOFF','INVALID_EVIDENCE'],
   ['INVALID_REFERENCE','INVALID_EVIDENCE'],['DUPLICATE_REFERENCE','INVALID_EVIDENCE'],
   ['INVALID_WRITER','INVALID_EVIDENCE'],['INVALID_HINT','INVALID_EVIDENCE'],
   ['INVALID_OBSERVATION','INVALID_EVIDENCE'],['DUPLICATE_OBSERVATION','INVALID_EVIDENCE'],
   ['EVIDENCE_MISSING','INVALID_EVIDENCE']
  ]) {
   const receipt=await invoke(proof,{[hook]:()=>({shadow:true,accepted:false,reason})});
   assert.equal(receipt.outcome,'blocked');
   assert.equal(receipt.reason,category);
  }
 }
});

test('runner sanitizes command failures through its fixed error channel',async()=>{
 const writes=[],failures=[];
 assert.equal(await run(['--inventory'],{inventory:async()=>{throw Error('private detail');},
  write:value=>writes.push(value),fail:value=>failures.push(value)}),1);
 assert.deepEqual(writes,[]);
 assert.deepEqual(failures,['FACTORY_RUN_FAILED']);
});

test('standalone synthetic smoke remains runnable without telemetry configuration',async()=>{
 const script='C:/synthetic/engineering-factory/run.mjs';let exitCode;
 const invoked=await runCliIfDirect(script,pathToFileURL(script).href,['--smoke'],value=>{exitCode=value;});
 assert.equal(invoked,true);
 assert.equal(exitCode,0);
 let calls=0;
 assert.equal(await runCliIfDirect(script,pathToFileURL('C:/other/run.mjs').href,['--smoke'],()=>{calls++;}),false);
 assert.equal(calls,0);
});

test('native planner capacity denials report blocked quota without changing CLI results',async()=>{
 const measured=[],output=[];
 const observe=createSignals({
  meter:{createCounter:()=>({add:(_value,attrs)=>measured.push(attrs)}),
   createHistogram:()=>({record(){}})},
  tracer:{startSpan:()=>({setAttributes(){},end(){}})}
 });
 const base={enabled:true,stop:false,capacity:2,quotaVerified:true,
  tasks:[{id:1,priority:0,state:'approved',dependencies:[],paths:['src/api']}]};
 for(const overrides of [{quotaVerified:false},{quotaVerified:undefined},{capacity:0},{capacity:51},{capacity:undefined}]){
  const actual=plan({...base,...overrides});
  assert.equal(actual.reason,'CAPACITY_UNKNOWN');
  assert.equal(await run(['--smoke'],{replay:()=>plan({...base,...overrides}),observe,
   write:value=>output.push(JSON.parse(value)),fail:assert.fail}),1);
  assert.deepEqual(output.at(-1),{mode:'synthetic',...actual,liveDispatch:false,liveMerge:false});
  assert.deepEqual(measured.at(-1),{stage:'evaluate',outcome:'blocked',reason:'QUOTA'});
 }
 assert.equal(measured.length,5);
 assert.equal(JSON.stringify(measured).includes('CAPACITY_UNKNOWN'),false);
});

test('runner emits sanitized laptop-free receipts across commands without requiring an OTLP collector',async()=>{
 let now=5000;
 const clock=()=>{now+=15;return now;};
 const hostedToken=['github', '_pat_', 'secret123'].join('');
 const hostedEnv={
  GITHUB_ACTIONS:'true',
  RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_REPOSITORY_ID:'1471342715',
  GITHUB_RUN_ID:'778899',
  GITHUB_RUN_ATTEMPT:'2',
  GITHUB_ACTOR:'private-actor-name',
  COPILOT_GITHUB_TOKEN:hostedToken
 };
 const smokeOut=[],hostedPullOut=[],localIssueOut=[],inventoryOut=[];
 assert.equal(await run(['--receipt'],{clock,env:hostedEnv,write:v=>smokeOut.push(JSON.parse(v))}),0);
 assert.equal(smokeOut[0].schemaVersion,1);
 assert.equal(smokeOut[0].valid,true);
 assert.equal(smokeOut[0].source,'synthetic');
 assert.equal(smokeOut[0].receiptId,'gh-778899-2-smoke');
 assert.equal(smokeOut[0].stage,'evaluate');
 assert.equal(smokeOut[0].outcome,'eligible');
 assert.equal(smokeOut[0].reason,'NONE');
 assert.equal(smokeOut[0].durationMs,15);
 assert.deepEqual(smokeOut[0].cost,{state:'unknown',verified:false,currency:null,amountMicros:null});

 const pullResult={
  shadow:true,evidenceComplete:false,reconciled:false,reason:'PROTECTIONS_UNVERIFIED',
  head:'a'.repeat(40),privateBody:'raw pr body'
 };
 assert.equal(await run(['--reconcile-pull','--receipt'],{
  clock,env:hostedEnv,reconcile:async()=>pullResult,
  cost:{verified:true,currency:'USD',amountMicros:0},
  humanTouches:{verified:true,count:0},
  write:v=>hostedPullOut.push(JSON.parse(v))
 }),0);
 assert.equal(hostedPullOut[0].valid,true);
 assert.equal(hostedPullOut[0].source,'github-hosted');
 assert.equal(hostedPullOut[0].receiptId,'gh-778899-2-reconcile-pull');
 assert.equal(hostedPullOut[0].outcome,'blocked');
 assert.equal(hostedPullOut[0].reason,'SECURITY');
 assert.deepEqual(hostedPullOut[0].cost,{state:'verified-zero',verified:true,currency:'USD',amountMicros:0});
 assert.deepEqual(hostedPullOut[0].humanTouches,{state:'verified',verified:true,count:0});
 const pullJson=JSON.stringify(hostedPullOut[0]);
 for(const leak of ['private-actor-name',hostedToken,'raw pr body','a'.repeat(40),'PROTECTIONS_UNVERIFIED'])
  assert.equal(pullJson.includes(leak),false);

 assert.equal(await run(['--receipt','--reconcile-issue'],{
  clock,env:{},receiptId:'local-reconcile-issue-fixed',
  reconcileIssue:async()=>({shadow:true,reconciled:false,reason:'LEASE_HELD'}),
  write:v=>localIssueOut.push(JSON.parse(v))
 }),0);
 assert.equal(localIssueOut[0].source,'synthetic');
 assert.equal(localIssueOut[0].receiptId,'local-reconcile-issue-fixed');
 assert.equal(localIssueOut[0].outcome,'blocked');
 assert.equal(localIssueOut[0].reason,'LEASE');
 assert.deepEqual(receiptStageRows(localIssueOut[0]),receiptStageRows(localIssueOut[0]));

 // Repeated local runs receive distinct IDs even at identical timestamps and aggregate without DUPLICATE_EVIDENCE
 const localSamples=[];
 for(let i=0;i<5;i++){
  let sampleTick=0;
  assert.equal(await run(['--inventory','--receipt'],{
   clock:()=>(sampleTick++===0?1000:1010+i),
   env:{},
   inventory:async()=>({shadow:true,issues:[9],pulls:[],evidenceComplete:false,liveDispatch:false,liveMerge:false}),
   write:v=>localSamples.push(JSON.parse(v))
  }),0);
 }
 assert.equal(new Set(localSamples.map(r=>r.receiptId)).size,5);
 const localRows=localSamples.flatMap(r=>receiptStageRows(r).rows);
 assert.deepEqual(aggregateStage(localRows,{
  repositoryId:1471342715,stage:'reconcile',from:1000,to:2000,
  complete:true,source:'synthetic',observedMs:2000,nowMs:2100,maxAgeMs:5000
 }),{state:'synthetic',reason:'MEASURED_FIXTURE',sampleCount:5,p50:12,p95:14});

 const sideReceipts=[];
 assert.equal(await run(['--inventory'],{
  clock,
  env:{GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY_ID:'1471342715',GITHUB_RUN_ID:'101'},
  inventory:async()=>({shadow:true,issues:[9],pulls:[],evidenceComplete:false,liveDispatch:false,liveMerge:false}),
  write:v=>inventoryOut.push(JSON.parse(v)),
  writeReceipt:r=>{sideReceipts.push(r);throw Error('sink failure ignored');}
 }),0);
 assert.deepEqual(inventoryOut[0].issues,[9]);
 assert.equal(sideReceipts.length,1);
 assert.equal(sideReceipts[0].receiptId,'gh-101-1-inventory');
 assert.equal(sideReceipts[0].source,'github-hosted');

 // Maximum supported readInventory capacity (499 issues + 499 pulls) produces a valid receipt
 const maxInventoryReceipts=[];
 assert.equal(await run(['--inventory','--receipt'],{
  clock,env:hostedEnv,
  inventory:async()=>({
   shadow:true,
   repository:'Jamula/SoftwareFactory',
   issues:Array.from({length:499},(_,i)=>i+1),
   pulls:Array.from({length:499},(_,i)=>i+1001),
   evidenceComplete:false,
   liveDispatch:false,
   liveMerge:false
  }),
  write:v=>maxInventoryReceipts.push(JSON.parse(v))
 }),0);
 assert.equal(maxInventoryReceipts[0].valid,true);

 // Self-hosted or untrusted hosted env, clock failure, and command throws fail closed without leaking details
 for(const badEnv of [
  {GITHUB_ACTIONS:'true',GITHUB_REPOSITORY_ID:'1471342715',GITHUB_RUN_ID:'101'},
  {GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'self-hosted',GITHUB_REPOSITORY_ID:'1471342715',GITHUB_RUN_ID:'101'},
  {GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY_ID:'999',GITHUB_RUN_ID:'101'},
  {GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY_ID:'1471342715',GITHUB_RUN_ID:'bad_id'},
  {GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY_ID:'1471342715',GITHUB_RUN_ID:'101',GITHUB_RUN_ATTEMPT:'0'}
 ]){
  const badHosted=[];
  assert.equal(await run(['--reconcile-pull','--receipt'],{
   clock,env:badEnv,
   reconcile:async()=>({shadow:true,reconciled:true,reason:'PULL_IDENTITY_MATCHED'}),
   write:v=>badHosted.push(JSON.parse(v))
  }),1);
  assert.equal(badHosted[0].valid,false);
 }

 let calls=0;
 const reversedReceipts=[];
 assert.equal(await run(['--smoke','--receipt'],{
  clock:()=>(++calls===1?100:50),env:{},
  replay:()=>({shadow:true,ready:[1],reason:'SHADOW_PLAN'}),
  write:v=>reversedReceipts.push(JSON.parse(v)),
  writeReceipt:()=>{}
 }),1);
 assert.equal(reversedReceipts[0].valid,true);
 assert.equal(reversedReceipts[0].durationMs,null);

 const brokenClockReceipts=[];
 assert.equal(await run(['--smoke','--receipt'],{
  clock:()=>{throw Error('clock broken');},env:{},
  write:v=>brokenClockReceipts.push(JSON.parse(v))
 }),1);
 assert.equal(brokenClockReceipts[0].valid,false);

 const failedWrites=[],failedStderr=[],failedSide=[];
 assert.equal(await run(['--inventory','--receipt'],{
  clock,env:hostedEnv,
  inventory:async()=>{throw Error('secret stack trace');},
  write:v=>failedWrites.push(JSON.parse(v)),
  fail:v=>failedStderr.push(v),
  writeReceipt:r=>{failedSide.push(r);throw Error('sink failure');}
 }),1);
 assert.equal(failedWrites[0].outcome,'failed');
 assert.equal(failedWrites[0].reason,'RUNTIME');
 assert.equal(JSON.stringify(failedWrites[0]).includes('secret stack trace'),false);
 assert.deepEqual(failedStderr,['FACTORY_RUN_FAILED']);
 assert.equal(failedSide.length,1);

 const sideOnlyFailed=[],sideOnlyStderr=[];
 assert.equal(await run(['--inventory'],{
  clock,env:null,
  inventory:async()=>{throw Error('secret stack trace');},
  write:assert.fail,
  fail:v=>sideOnlyStderr.push(v),
  writeReceipt:r=>sideOnlyFailed.push(r)
 }),1);
 assert.equal(sideOnlyFailed[0].outcome,'failed');
 assert.deepEqual(sideOnlyStderr,['FACTORY_RUN_FAILED']);

 // Output-sink failure during --receipt is guarded, notifies writeReceipt, and exits 1 via fail channel
 const sinkThrowSide=[],sinkThrowStderr=[];
 assert.equal(await run(['--inventory','--receipt'],{
  clock,env:hostedEnv,
  inventory:async()=>({shadow:true,issues:[1],pulls:[],evidenceComplete:false,liveDispatch:false,liveMerge:false}),
  write:()=>{throw Error('stdout pipe closed');},
  fail:v=>sinkThrowStderr.push(v),
  writeReceipt:r=>sinkThrowSide.push(r)
 }),1);
 assert.equal(sinkThrowSide.length,1);
 assert.equal(sinkThrowSide[0].outcome,'failed');
 assert.equal(sinkThrowSide[0].reason,'RUNTIME');
 assert.equal(JSON.stringify(sinkThrowSide).includes('stdout pipe closed'),false);
 assert.deepEqual(sinkThrowStderr,['FACTORY_RUN_FAILED']);

 for(const invalidArgs of [['--receipt','--receipt'],['--smoke','--inventory','--receipt'],['--receipt','--unknown']]){
  const errs=[];
  assert.equal(await run(invalidArgs,{fail:v=>errs.push(v),write:assert.fail}),2);
  assert.match(errs[0],/^Usage:/);
 }
});

test('unified subcommands, parameterized repositoryId, and bounded JSON input enforce fail-closed contracts and receipts',async()=>{
 const {
  DEFAULT_REPOSITORY_ID,
  MAX_INPUT_UTF8_BYTES,
  evaluateProtectedSquash
 }=await import('../../tools/engineering-factory/run.mjs');
 const {M01_STRUCTURAL_PREREQUISITES}=await import('../../tools/engineering-factory/pilot-readiness.mjs');

 assert.equal(DEFAULT_REPOSITORY_ID,1471342715);
 assert.equal(MAX_INPUT_UTF8_BYTES,262_144);

 let now=10_000;
 const clock=()=>{now+=10;return now;};
 const nowMs=1_764_200_000_000;
 const workflowSha='a'.repeat(40);
 const baseSha='b'.repeat(40);

 // 1. --reconcile-event strips internal snapshot on stdout and maps receipts cleanly
 const eventEnv={
  GITHUB_ACTIONS:'true',
  RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_EVENT_NAME:'push',
  GITHUB_REPOSITORY_ID:'1471342715',
  GITHUB_REF:'refs/heads/main',
  GITHUB_WORKFLOW_REF:'Jamula/SoftwareFactory/.github/workflows/shadow-reconcile.yml@refs/heads/main',
  GITHUB_REF_PROTECTED:'true',
  GITHUB_WORKFLOW_SHA:workflowSha,
  GITHUB_SHA:workflowSha,
  FACTORY_CHECKOUT_SHA:workflowSha,
  FACTORY_MAIN_HEAD:workflowSha,
  GITHUB_RUN_ID:'556677'
 };
 const eventRequest=async url=>{
  if(url.endsWith('/repos/Jamula/SoftwareFactory')) {
   return new Response(JSON.stringify({id:1471342715,full_name:'Jamula/SoftwareFactory',fork:false}));
  }
  return new Response(JSON.stringify({name:'main',protected:true,commit:{sha:workflowSha}}));
 };
 const eventOut=[],eventReceiptOut=[];
 assert.equal(await run(['--reconcile-event'],{
  clock:()=>nowMs,
  env:eventEnv,
  reconcileEvent:(env,opts)=>import('../../tools/engineering-factory/event-envelope.mjs')
   .then(m=>m.reconcileEventTrigger(env,{...opts,clock:()=>nowMs,request:eventRequest})),
  write:v=>eventOut.push(JSON.parse(v))
 }),0);
 assert.equal(eventOut[0].reconciled,true);
 assert.equal(eventOut[0].reason,'SHADOW_RECONCILED');
 assert.equal('snapshot' in eventOut[0],false);

 assert.equal(await run(['--reconcile-event','--receipt'],{
  clock,
  env:eventEnv,
  input:{owner:'gh-aw-worker',leaseMs:15000},
  reconcileEvent:async(_env,opts)=>{
   assert.equal(opts.owner,'gh-aw-worker');
   return {shadow:true,evidenceComplete:false,reconciled:false,reason:'CLAIM_PENDING',snapshot:{nonPlain:()=>1}};
  },
  write:v=>eventReceiptOut.push(JSON.parse(v))
 }),0);
 assert.equal(eventReceiptOut[0].valid,true);
 assert.equal(eventReceiptOut[0].stage,'reconcile');
 assert.equal(eventReceiptOut[0].outcome,'blocked');
 assert.equal(eventReceiptOut[0].reason,'LEASE');

 // Non-plain or non-JSON fields outside snapshot fail closed in --reconcile-event
 for(const badEventReturn of [null,[],Object.create({}),{reason:'SHADOW_RECONCILED',bad:()=>1}]){
  const sanitized=[];
  assert.equal(await run(['--reconcile-event'],{
   env:{},
   reconcileEvent:async()=>badEventReturn,
   write:v=>sanitized.push(JSON.parse(v))
  }),0);
  assert.equal(sanitized[0].reason,'READ_FAILED');
 }
 const badEventInput=[];
 assert.equal(await run(['--reconcile-event'],{
  env:{},
  input:{disallowedKey:true},
  write:v=>badEventInput.push(JSON.parse(v))
 }),0);
 assert.equal(badEventInput[0].reason,'EVIDENCE_UNKNOWN');

 // 2. --plan-lanes invokes planner.mjs and normalizes output + receipts
 const validConfig={
  schemaVersion:1,
  project:{key:'sf',repository:'Jamula/SoftwareFactory',defaultBranch:'main'},
  execution:{mode:'shadow',enabled:true,stop:false},
  limits:{maxConcurrentLanes:2,leaseMs:30000,maxAttempts:3,baseDelayMs:100,maxDelayMs:1000},
  adapters:{workTracker:'mock',engineeringAgent:'mock',state:'sqlite'},
  lanes:[
   {id:'admission',owners:['tools/engineering-factory'],prompt:'prompts/factory.md'},
   {id:'docs',owners:['docs'],prompt:'prompts/docs.md'}
  ]
 };
 const planInput={
  config:validConfig,
  tasks:[
   {id:7,lane:'admission',state:'approved',priority:0,dependencies:[],paths:['tools/engineering-factory/cloud-agent-admission.mjs']},
   {id:8,lane:'docs',state:'approved',priority:1,dependencies:[],paths:['docs/cloud-agent-admission.md']}
  ]
 };
 const planOut=[],planReceiptOut=[],badPlanOut=[];
 assert.equal(await run(['--plan-lanes'],{
  env:{FACTORY_INPUT_JSON:JSON.stringify(planInput)},
  write:v=>planOut.push(JSON.parse(v))
 }),0);
 assert.equal(planOut[0].reason,'SHADOW_PLAN');
 assert.equal(planOut[0].liveDispatch,false);
 assert.equal(planOut[0].scheduled.length,2);

 assert.equal(await run(['--plan-lanes','--receipt'],{
  clock,
  env:eventEnv,
  input:planInput,
  write:v=>planReceiptOut.push(JSON.parse(v))
 }),0);
 assert.equal(planReceiptOut[0].valid,true);
 assert.equal(planReceiptOut[0].stage,'evaluate');
 assert.equal(planReceiptOut[0].outcome,'eligible');
 assert.equal(planReceiptOut[0].reason,'NONE');

 // Large valid plan with 501 owned/scheduled paths succeeds on both stdout and --receipt
 const paths501=Array.from({length:501},(_,i)=>`tools/engineering-factory/mod-${i}.mjs`);
 const largePlanInput={
  config:{
   ...validConfig,
   lanes:[{id:'admission',owners:paths501,prompt:'prompts/factory.md'}]
  },
  tasks:[{id:7,lane:'admission',state:'approved',priority:0,dependencies:[],paths:paths501}]
 };
 const largePlanRaw=[],largePlanReceipts=[],largeBlockedReceipts=[];
 assert.equal(await run(['--plan-lanes'],{
  env:{},input:largePlanInput,write:v=>largePlanRaw.push(JSON.parse(v))
 }),0);
 assert.equal(largePlanRaw[0].reason,'SHADOW_PLAN');
 assert.equal(largePlanRaw[0].scheduled[0].paths.length,501);

 assert.equal(await run(['--plan-lanes','--receipt'],{
  clock,env:eventEnv,input:largePlanInput,write:v=>largePlanReceipts.push(JSON.parse(v))
 }),0);
 assert.equal(largePlanReceipts[0].valid,true);
 assert.equal(largePlanReceipts[0].outcome,'eligible');
 assert.equal(largePlanReceipts[0].reason,'NONE');

 // Policy-blocked NO_READY_WORK with duplicate/unmapped blockedTasks compacts cleanly for receipts
 assert.equal(await run(['--plan-lanes','--receipt'],{
  clock,env:eventEnv,input:planInput,
  plan:async()=>({
   shadow:true,scheduled:[],reason:'NO_READY_WORK',
   blockedTasks:[{id:1,reason:'RISK_ABOVE_CEILING'},{id:2,reason:'RISK_ABOVE_CEILING'},{id:3}]
  }),
  write:v=>largeBlockedReceipts.push(JSON.parse(v))
 }),0);
 assert.equal(largeBlockedReceipts[0].valid,true);
 assert.equal(largeBlockedReceipts[0].outcome,'blocked');
 assert.equal(largeBlockedReceipts[0].reason,'POLICY');

 for(const invalidPlanInput of [undefined,{config:validConfig},{config:validConfig,tasks:[],extra:1}]){
  assert.equal(await run(['--plan-lanes'],{
   env:{},
   ...(invalidPlanInput===undefined?{}:{input:invalidPlanInput}),
   write:v=>badPlanOut.push(JSON.parse(v))
  }),0);
  assert.equal(badPlanOut.at(-1).reason,'INVALID_TASKS');
 }
 const invalidCfgOut=[];
 assert.equal(await run(['--plan-lanes'],{
  env:{},input:{config:null,tasks:[]},
  plan:()=>assert.fail('must not call plan on invalid config'),
  write:v=>invalidCfgOut.push(JSON.parse(v))
 }),0);
 assert.equal(invalidCfgOut[0].reason,'INVALID_PROJECT_CONFIG');
 assert.deepEqual(invalidCfgOut[0].ready,[]);

 // --plan-lanes enforces repository match and execution.enabled/stop gates BEFORE calling planLanes
 for(const [badExec,expectedReason] of [
  [{...validConfig,project:{...validConfig.project,repository:'Synthetic/FamilyTree'}},'PROVENANCE_MISMATCH'],
  [{...validConfig,execution:{...validConfig.execution,stop:true}},'STOPPED'],
  [{...validConfig,execution:{...validConfig.execution,enabled:false}},'STOPPED']
 ]){
  const out=[],rcpt=[];
  assert.equal(await run(['--plan-lanes'],{
   env:{},input:{config:badExec,tasks:planInput.tasks},
   plan:()=>assert.fail('must not invoke plan when repository mismatches or execution is stopped'),
   write:v=>out.push(JSON.parse(v))
  }),0);
  assert.equal(out[0].reason,expectedReason);
  assert.deepEqual(out[0].ready,[]);
  assert.deepEqual(out[0].scheduled,[]);

  assert.equal(await run(['--plan-lanes','--receipt'],{
   clock,env:eventEnv,input:{config:badExec,tasks:planInput.tasks},
   plan:()=>assert.fail('must not invoke plan when repository mismatches or execution is stopped'),
   write:v=>rcpt.push(JSON.parse(v))
  }),0);
  assert.equal(rcpt[0].valid,true);
  assert.equal(rcpt[0].outcome,'blocked');
  assert.equal(rcpt[0].reason,expectedReason==='STOPPED'?'POLICY':'SECURITY');
 }

 const customPlanNorm=[];
 assert.equal(await run(['--plan-lanes'],{
  env:{},input:{config:validConfig,tasks:[]},
  plan:async()=>({shadow:true,scheduled:[{id:1,lane:'docs',paths:['docs']}]}),
  write:v=>customPlanNorm.push(JSON.parse(v))
 }),0);
 assert.equal(customPlanNorm[0].reason,'SHADOW_PLAN');
 assert.equal(await run(['--plan-lanes'],{
  env:{},input:{config:validConfig,tasks:[]},
  plan:async()=>({shadow:true}),
  write:v=>customPlanNorm.push(JSON.parse(v))
 }),0);
 assert.equal(customPlanNorm[1].reason,'NO_READY_WORK');
 assert.equal(await run(['--plan-lanes'],{
  env:{},input:{config:validConfig,tasks:[]},
  plan:async()=>null,
  write:v=>customPlanNorm.push(JSON.parse(v))
 }),0);
 assert.equal(customPlanNorm[2].reason,'INVALID_TASKS');

 // 3. --evaluate-squash invokes protected-squash.mjs guardedSquashEvidence
 const reviewer='copilot-pull-request-reviewer[bot]';
 const checks=['build-test','upload-coverage-javascript','windows-aspire-runtime','CodeQL']
  .map((name,i)=>({name,appId:i+1}));
 const squashIntent={
  repository:'Jamula/SoftwareFactory',repositoryId:1471342715,branch:'main',
  number:42,expectedHead:workflowSha,expectedBase:baseSha
 };
 const squashEvidence={
  repository:'Jamula/SoftwareFactory',repositoryId:1471342715,branch:'main',
  number:42,head:workflowSha,base:baseSha,
  open:true,draft:false,stop:false,scopeVerified:true,nativeQueue:false,
  protection:{
   repository:'Jamula/SoftwareFactory',repositoryId:1471342715,branch:'main',
   base:baseSha,verified:true,protected:true,bypass:false,method:'squash',
   upToDate:true,review:true,threads:true,security:true,requiredChecks:checks
  },
  policy:{
   version:1,repository:'Jamula/SoftwareFactory',defaultBranch:'main',mergeMethod:'squash',
   mode:'shadow',killSwitch:false,checks,reviewers:[reviewer],coverage:{line:98,branch:95},
   owners:[{prefix:'src',owner:'synthetic-owner'}],maxActive:1,creditLimit:5,riskClasses:['low']
  },
  snapshot:{
   repository:'Jamula/SoftwareFactory',policySource:'trusted-default-branch',pr:42,issue:7,
   head:workflowSha,base:baseSha,observedHead:workflowSha,observedBase:baseSha,baseBranch:'main',
   rateLimited:false,remainingCredits:1,activeCount:0,providerReady:true,risk:'low',priority:1,
   paths:['src/a.mjs'],dependencies:[],acceptanceComplete:true,baseCompatible:true,mainHealthy:true,
   author:'author',agent:'copilot-swe-agent[bot]',
   checks:checks.map(c=>({...c,head:workflowSha,status:'completed',conclusion:'success'}))
  },
  reviewHistory:[{sequence:1,reviewer,head:workflowSha,state:'COMMENTED',summaryDisposition:'clear'}],
  coverageReports:[{component:'core',head:workflowSha,lines:98,lineTotal:100,branches:95,branchTotal:100}],
  expectedComponents:['core'],
  threads:{head:workflowSha,resolved:true},
  security:{head:workflowSha,clear:true},
  platformReview:{head:workflowSha,complete:true,independent:true,summaryDisposition:'clear',findings:[]}
 };
 const squashOut=[],squashReceiptOut=[];
 assert.equal(await run(['--evaluate-squash'],{
  env:{},input:{intent:squashIntent,evidence:squashEvidence},
  write:v=>squashOut.push(JSON.parse(v))
 }),0);
 assert.equal(squashOut[0].reason,'SHADOW_SQUASH_ELIGIBLE');
 assert.equal(squashOut[0].liveMerge,false);

 assert.equal(await run(['--evaluate-squash','--receipt'],{
  clock,env:eventEnv,input:{intent:squashIntent,evidence:squashEvidence},
  write:v=>squashReceiptOut.push(JSON.parse(v))
 }),0);
 assert.equal(squashReceiptOut[0].valid,true);
 assert.equal(squashReceiptOut[0].stage,'merge-shadow');
 assert.equal(squashReceiptOut[0].outcome,'eligible');
 assert.equal(squashReceiptOut[0].reason,'NONE');
 assert.equal(evaluateProtectedSquash(null).reason,'INTENT_UNKNOWN');
 assert.equal(evaluateProtectedSquash({intent:squashIntent,evidence:squashEvidence},'bad-binding').reason,'PROVENANCE_MISMATCH');

 // --evaluate-squash enforces FACTORY_EXPECTED_BRANCH and trusted repository name across omitted and inline scopes
 const releaseSquashRejected=[];
 assert.equal(await run(['--evaluate-squash'],{
  env:{FACTORY_EXPECTED_BRANCH:'release'},
  input:{intent:squashIntent,evidence:squashEvidence},
  write:v=>releaseSquashRejected.push(JSON.parse(v))
 }),0);
 assert.equal(releaseSquashRejected[0].reason,'PROVENANCE_MISMATCH');

 const releaseSquashIntent={...squashIntent,branch:'release'};
 const releaseSquashEvidence={
  ...squashEvidence,
  branch:'release',
  protection:{...squashEvidence.protection,branch:'release'},
  policy:{...squashEvidence.policy,defaultBranch:'release'},
  snapshot:{...squashEvidence.snapshot,baseBranch:'release'}
 };
 const releaseSquashOk=[];
 assert.equal(await run(['--evaluate-squash'],{
  env:{FACTORY_EXPECTED_BRANCH:'release'},
  input:{intent:releaseSquashIntent,evidence:releaseSquashEvidence},
  write:v=>releaseSquashOk.push(JSON.parse(v))
 }),0);
 assert.equal(releaseSquashOk[0].reason,'SHADOW_SQUASH_ELIGIBLE');

 // Conflicting targetBranch / baseRef / snapshot / policy repository or branch fields fail closed
 for(const badBranchOrRepoPatch of [
  {intent:{...squashIntent,targetBranch:'release'},evidence:squashEvidence},
  {intent:{...squashIntent,baseRef:'release'},evidence:squashEvidence},
  {intent:squashIntent,evidence:{...squashEvidence,snapshot:{...squashEvidence.snapshot,baseBranch:'release'}}},
  {intent:squashIntent,evidence:{...squashEvidence,snapshot:{...squashEvidence.snapshot,repository:'Other/Repo'}}},
  {intent:squashIntent,evidence:{...squashEvidence,policy:{...squashEvidence.policy,repository:'Other/Repo'}}},
  {intent:squashIntent,evidence:{...squashEvidence,protection:{...squashEvidence.protection,repository:'Other/Repo'}}}
 ]){
  const out=[];
  assert.equal(await run(['--evaluate-squash'],{
   env:{},input:badBranchOrRepoPatch,write:v=>out.push(JSON.parse(v))
  }),0);
  assert.equal(out[0].reason,'PROVENANCE_MISMATCH');
 }

 // 4. --verify-admission invokes cloud-agent-admission.mjs
 const meter={verified:true,paidOverageEnabled:false,overageHardStopUsdCents:0};
 const admissionInput={
  stop:false,
  repositoryId:1471342715,
  approvedRepositoryId:1471342715,
  repositoryVisibility:'private',
  personalPatInActionsSecrets:false,
  nowMs,
  model:{id:'gpt-5.4',allowlist:['gpt-5.4'],verifiedAvailable:true},
  harness:{kind:'copilot-cloud-automation',verified:true},
  billingEntitlement:{
   entitlementVerified:true,
   includedOnly:true,
   incrementalBilledUsdCents:0,
   meters:{aiCredits:meter,copilotPremiumRequests:meter,cloudSandboxesAndActions:meter},
   accounting:{
    accountingSource:'verified',
    isEstimated:false,
    observedAtMs:nowMs-1000,
    remainingIncludedAiCredits:500,
    remainingIncludedPremiumRequests:20,
    dailyAiCreditsUsed:10,
    runAiCreditsRequired:20,
    premiumRequestsRequired:1
   },
   ghAwCaps:{maxAiCredits:50,maxDailyAiCredits:200}
  },
  runner:{kind:'cloud-sandbox',verified:true,ephemeral:true,isolated:true},
  workerPool:{
   requestedWorkers:2,
   verifiedPriorWorkerTier:1,
   repoConcurrencyCap:4,
   verifiedWorkerCeiling:4,
   remainingIncludedSlots:4,
   reservations:[]
  },
  candidate:{
   issue:7,pr:null,lane:'admission',paths:['tools/engineering-factory/cloud-agent-admission.mjs'],
   leaseGeneration:1,leaseExpiresAtMs:nowMs+60000
  }
 };
 const admOut=[],admReceiptOut=[],admDeniedReceipt=[];
 assert.equal(await run(['--verify-admission'],{
  env:{},input:JSON.stringify(admissionInput),
  write:v=>admOut.push(JSON.parse(v))
 }),0);
 assert.equal(admOut[0].admitted,true);
 assert.equal(admOut[0].reason,'SHADOW_ALLOCATION');

 assert.equal(await run(['--verify-admission','--receipt'],{
  clock,env:eventEnv,input:admissionInput,
  write:v=>admReceiptOut.push(JSON.parse(v))
 }),0);
 assert.equal(admReceiptOut[0].valid,true);
 assert.equal(admReceiptOut[0].stage,'dispatch');
 assert.equal(admReceiptOut[0].outcome,'eligible');
 assert.equal(admReceiptOut[0].reason,'NONE');

 assert.equal(await run(['--verify-admission','--receipt'],{
  clock,env:eventEnv,
  input:{...admissionInput,repositoryVisibility:'public'},
  write:v=>admDeniedReceipt.push(JSON.parse(v))
 }),0);
 assert.equal(admDeniedReceipt[0].valid,true);
 assert.equal(admDeniedReceipt[0].outcome,'blocked');
 assert.equal(admDeniedReceipt[0].reason,'QUOTA');

 // 5. --verify-m01-readiness maps M01_EXIT_EVIDENCE_READY_ONLY and denial reasons cleanly for receipts
 const m01Prereqs=Object.fromEntries(M01_STRUCTURAL_PREREQUISITES.map(k=>[k,true]));
 const makeCycle=(n,extra={})=>({
  repositoryId:1471342715,issue:n,pr:100+n,head:String(n).repeat(40),reviewedHead:String(n).repeat(40),
  reviewIndependent:true,checksPassed:true,securityClear:true,threadsResolved:true,
  coverageReports:[{component:'core',head:String(n).repeat(40),lines:98,lineTotal:100,branches:19,branchTotal:20}],
  mainVerified:true,costVerified:true,extraCost:0,humanInterventions:0,unauthorizedWrites:0,
  duplicateDispatches:0,startedAt:0,eligibleAt:10,mergedAt:10+n*1000,
  reviewFix:n===1,parallelCandidate:n===2,acceptanceVerified:true,gateBypasses:0,...extra
 });
 const m01Input={
  policy:{repositoryId:1471342715,pin:'c'.repeat(40),lineMin:98,branchMin:95,firstPilot:true},
  readiness:{
   repositoryId:1471342715,pin:'c'.repeat(40),enrolled:true,stop:false,upstreamAccepted:false,
   review:true,coverageLine:99,coverageBranch:96,requiredChecks:true,quotaVerified:true,
   rollbackVerified:true,securityClear:true
  },
  ...m01Prereqs,
  cycles:[makeCycle(1),makeCycle(2),makeCycle(3)],
  expectedComponents:['core'],
  actualWorkerMax:4,
  workerShortfallFrom12:8
 };
 const m01Out=[],m01ReceiptOut=[],m01BlockedReceipt=[];
 assert.equal(await run(['--verify-m01-readiness'],{
  env:{},input:m01Input,
  write:v=>m01Out.push(JSON.parse(v))
 }),0);
 assert.equal(m01Out[0].ready,true);
 assert.equal(m01Out[0].reason,'M01_EXIT_EVIDENCE_READY_ONLY');

 assert.equal(await run(['--verify-m01-readiness','--receipt'],{
  clock,env:eventEnv,input:m01Input,
  write:v=>m01ReceiptOut.push(JSON.parse(v))
 }),0);
 assert.equal(m01ReceiptOut[0].valid,true);
 assert.equal(m01ReceiptOut[0].stage,'acceptance');
 assert.equal(m01ReceiptOut[0].outcome,'eligible');
 assert.equal(m01ReceiptOut[0].reason,'NONE');

 assert.equal(await run(['--verify-m01-readiness','--receipt'],{
  clock,env:eventEnv,input:{...m01Input,hardStopBillingVerified:false},
  write:v=>m01BlockedReceipt.push(JSON.parse(v))
 }),0);
 assert.equal(m01BlockedReceipt[0].valid,true);
 assert.equal(m01BlockedReceipt[0].outcome,'blocked');
 assert.equal(m01BlockedReceipt[0].reason,'INVALID_EVIDENCE');

 assert.equal(await run(['--verify-m01-readiness','--receipt'],{
  clock,env:eventEnv,input:{...m01Input,readiness:{...m01Input.readiness,stop:true}},
  write:v=>m01BlockedReceipt.push(JSON.parse(v))
 }),0);
 assert.equal(m01BlockedReceipt[1].outcome,'blocked');
 assert.equal(m01BlockedReceipt[1].reason,'POLICY');

 // 6. Parameterized repositoryId, --inventory guard, consumer --plan-lanes, and end-to-end consumer reconcile
 const consumerRepoId=200036;
 const consumerRepoName='Synthetic/FamilyTree';
 const consumerScope={
  repository:consumerRepoName,
  repositoryId:consumerRepoId,
  branch:'main',
  workflowPath:'.github/workflows/shadow-reconcile.yml'
 };
 const consumerHostedEnv={
  GITHUB_ACTIONS:'true',
  RUNNER_ENVIRONMENT:'github-hosted',
  FACTORY_EXPECTED_REPO_ID:String(consumerRepoId),
  GITHUB_REPOSITORY_ID:String(consumerRepoId),
  GITHUB_RUN_ID:'889900',
  GITHUB_RUN_ATTEMPT:'1'
 };
 const consumerReceipts=[];
 assert.equal(await run(['--verify-admission','--receipt'],{
  clock,
  env:consumerHostedEnv,
  input:{...admissionInput,repositoryId:consumerRepoId,approvedRepositoryId:consumerRepoId},
  write:v=>consumerReceipts.push(JSON.parse(v))
 }),0);
 assert.equal(consumerReceipts[0].valid,true);
 assert.equal(consumerReceipts[0].source,'github-hosted');
 assert.equal(consumerReceipts[0].repositoryId,consumerRepoId);

 // --inventory fails closed for non-SoftwareFactory repository bindings unless a scoped reader returns matching repositoryId
 const invBlockedOut=[],invBlockedReceipt=[];
 assert.equal(await run(['--inventory'],{
  repositoryId:consumerRepoId,env:{},write:v=>invBlockedOut.push(JSON.parse(v))
 }),1);
 assert.equal(invBlockedOut[0].reason,'PROVENANCE_MISMATCH');

 assert.equal(await run(['--inventory','--receipt'],{
  clock,env:consumerHostedEnv,write:v=>invBlockedReceipt.push(JSON.parse(v))
 }),1);
 assert.equal(invBlockedReceipt[0].valid,true);
 assert.equal(invBlockedReceipt[0].outcome,'blocked');
 assert.equal(invBlockedReceipt[0].reason,'SECURITY');

 for(const badConsumerInv of [
  null,
  {shadow:true,repository:'Jamula/SoftwareFactory',issues:[1],pulls:[]},
  {shadow:true,repositoryId:1471342715,issues:[1],pulls:[]},
  {shadow:true,repositoryId:consumerRepoId,repository:'Jamula/SoftwareFactory',issues:[1],pulls:[]},
  {shadow:true,repositoryId:consumerRepoId,repository:'Other/Repo',issues:[1],pulls:[]}
 ]){
  assert.equal(await run(['--inventory'],{
   repositoryId:consumerRepoId,repository:consumerRepoName,env:{},
   inventory:async()=>badConsumerInv,write:()=>{}
  }),1);
 }
 const validConsumerInv=[];
 assert.equal(await run(['--inventory'],{
  repositoryId:consumerRepoId,repository:consumerRepoName,env:{},
  inventory:async sc=>({
   shadow:true,repository:sc.repository,repositoryId:sc.repositoryId,
   issues:[10],pulls:[11],evidenceComplete:false,liveDispatch:false,liveMerge:false
  }),
  write:v=>validConsumerInv.push(JSON.parse(v))
 }),0);
 assert.equal(validConsumerInv[0].repositoryId,consumerRepoId);
 assert.equal(await run(['--inventory'],{
  env:{},inventory:async()=>({shadow:true,repository:'Other/Repo',issues:[],pulls:[]}),write:()=>{}
 }),1);
 assert.equal(await run(['--inventory'],{
  env:{},inventory:async()=>({shadow:true,repositoryId:consumerRepoId,issues:[],pulls:[]}),write:()=>{}
 }),1);

 // Consumer --plan-lanes requires explicit trusted repository slug matching GITHUB_REPOSITORY and config.project.repository
 const consumerPlanConfig={...validConfig,project:{...validConfig.project,repository:consumerRepoName}};
 const consumerPlanMissingRepo=[];
 assert.equal(await run(['--plan-lanes'],{
  repositoryId:consumerRepoId,env:{},input:{config:consumerPlanConfig,tasks:planInput.tasks},
  write:v=>consumerPlanMissingRepo.push(JSON.parse(v))
 }),0);
 assert.equal(consumerPlanMissingRepo[0].reason,'PROVENANCE_MISMATCH');

 const consumerPlanGhMismatch=[];
 assert.equal(await run(['--plan-lanes'],{
  repositoryId:consumerRepoId,repository:consumerRepoName,
  env:{GITHUB_ACTIONS:'true'},
  input:{config:consumerPlanConfig,tasks:planInput.tasks},
  write:v=>consumerPlanGhMismatch.push(JSON.parse(v))
 }),0);
 assert.equal(consumerPlanGhMismatch[0].reason,'PROVENANCE_MISMATCH');

 const consumerPlanOk=[];
 assert.equal(await run(['--plan-lanes','--receipt'],{
  clock,
  env:{
   ...consumerHostedEnv,
   FACTORY_EXPECTED_REPOSITORY:consumerRepoName,
   GITHUB_REPOSITORY:consumerRepoName
  },
  input:{config:consumerPlanConfig,tasks:planInput.tasks},
  write:v=>consumerPlanOk.push(JSON.parse(v))
 }),0);
 assert.equal(consumerPlanOk[0].valid,true);
 assert.equal(consumerPlanOk[0].repositoryId,consumerRepoId);
 assert.equal(consumerPlanOk[0].outcome,'eligible');

 // Incomplete consumer scope fails closed with TRUST_UNKNOWN across reconcile commands
 for(const cmd of ['--reconcile-pull','--reconcile-issue','--reconcile-event']){
  const incomplete=[];
  assert.equal(await run([cmd],{
   repositoryId:consumerRepoId,env:{},
   write:v=>incomplete.push(JSON.parse(v))
  }),0);
  assert.equal(incomplete[0].reason,'TRUST_UNKNOWN');
 }
 for(const badScopeInput of [
  {scope:'not-object'},
  {branch:'bad..branch'},
  {repository:'Conflicting/Repo'},
  {workflowPath:'.github/workflows/other.yml'},
  {scope:{...consumerScope,branch:'other'}},
  {scope:{...consumerScope,workflowPath:'.github/workflows/other.yml'}}
 ]){
  const badEvt=[];
  assert.equal(await run(['--reconcile-event'],{
   scope:consumerScope,env:{},input:badScopeInput,
   write:v=>badEvt.push(JSON.parse(v))
  }),0);
  assert.equal(['TRUST_UNKNOWN','PROVENANCE_MISMATCH'].includes(badEvt[0].reason),true);
 }

 // Untrusted FACTORY_INPUT_JSON.scope must NEVER populate missing consumer scope fields
 const untrustedInputScopeOut=[];
 assert.equal(await run(['--reconcile-event'],{
  clock,
  request:()=>assert.fail('must not issue network request when trusted consumer scope is incomplete'),
  env:{
   GITHUB_ACTIONS:'true',
   RUNNER_ENVIRONMENT:'github-hosted',
   GITHUB_EVENT_NAME:'push',
   GITHUB_REPOSITORY:consumerRepoName,
   GITHUB_REPOSITORY_ID:String(consumerRepoId),
   FACTORY_EXPECTED_REPO_ID:String(consumerRepoId),
   GITHUB_REF:'refs/heads/main',
   GITHUB_WORKFLOW_REF:`${consumerRepoName}/.github/workflows/shadow-reconcile.yml@refs/heads/main`,
   GITHUB_REF_PROTECTED:'true',
   GITHUB_WORKFLOW_SHA:workflowSha,
   GITHUB_SHA:workflowSha,
   FACTORY_CHECKOUT_SHA:workflowSha,
   FACTORY_MAIN_HEAD:workflowSha,
   GITHUB_RUN_ID:'770099',
   FACTORY_INPUT_JSON:JSON.stringify({scope:consumerScope})
  },
  write:v=>untrustedInputScopeOut.push(JSON.parse(v))
 }),0);
 assert.equal(untrustedInputScopeOut[0].reconciled,false);
 assert.equal(untrustedInputScopeOut[0].reason,'TRUST_UNKNOWN');

 // End-to-end REAL reconcilePullTrigger, reconcileIssueTrigger, and reconcileEventTrigger for consumer 200036
 const consumerWorkflowRef=`${consumerRepoName}/.github/workflows/shadow-reconcile.yml@refs/heads/main`;
 const consumerBaseEnv={
  GITHUB_ACTIONS:'true',
  RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_REPOSITORY:consumerRepoName,
  GITHUB_REPOSITORY_ID:String(consumerRepoId),
  FACTORY_EXPECTED_REPOSITORY:consumerRepoName,
  FACTORY_EXPECTED_REPO_ID:String(consumerRepoId),
  FACTORY_EXPECTED_BRANCH:'main',
  FACTORY_EXPECTED_WORKFLOW_PATH:'.github/workflows/shadow-reconcile.yml',
  GITHUB_WORKFLOW_REF:consumerWorkflowRef,
  GITHUB_REF_PROTECTED:'true',
  GITHUB_WORKFLOW_SHA:workflowSha,
  GITHUB_SHA:workflowSha,
  FACTORY_CHECKOUT_SHA:workflowSha,
  GITHUB_RUN_ID:'770011'
 };
 const consumerMockFetch=async url=>{
  if(url===`https://api.github.com/repos/${consumerRepoName}/pulls/19`) {
   return new Response(JSON.stringify({
    number:19,state:'open',draft:false,
    head:{sha:baseSha,repo:{id:consumerRepoId,full_name:consumerRepoName}},
    base:{ref:'main',sha:workflowSha,repo:{id:consumerRepoId,full_name:consumerRepoName}}
   }));
  }
  if(url===`https://api.github.com/repos/${consumerRepoName}/issues/23`) {
   return new Response(JSON.stringify({
    number:23,state:'open',
    repository_url:`https://api.github.com/repos/${consumerRepoName}`
   }));
  }
  if(url===`https://api.github.com/repos/${consumerRepoName}`) {
   return new Response(JSON.stringify({id:consumerRepoId,full_name:consumerRepoName,fork:false}));
  }
  if(url===`https://api.github.com/repos/${consumerRepoName}/branches/main`) {
   return new Response(JSON.stringify({name:'main',protected:true,commit:{sha:workflowSha}}));
  }
  throw new Error(`unexpected URL ${url}`);
 };

 const realPullOut=[],realIssueOut=[],realEventOut=[],realEventReceipt=[];
 assert.equal(await run(['--reconcile-pull'],{
  clock,
  request:consumerMockFetch,
  env:{
   ...consumerBaseEnv,
   GITHUB_EVENT_NAME:'pull_request_target',
   FACTORY_PULL_NUMBER:'19',
   FACTORY_PULL_HEAD:baseSha
  },
  write:v=>realPullOut.push(JSON.parse(v))
 }),0);
 assert.equal(realPullOut[0].reconciled,true);
 assert.equal(realPullOut[0].reason,'PULL_IDENTITY_MATCHED');
 assert.equal(realPullOut[0].repositoryId,consumerRepoId);

 assert.equal(await run(['--reconcile-issue'],{
  clock,
  request:consumerMockFetch,
  env:{
   ...consumerBaseEnv,
   GITHUB_EVENT_NAME:'issues',
   GITHUB_REF:'refs/heads/main',
   FACTORY_ISSUE_NUMBER:'23'
  },
  write:v=>realIssueOut.push(JSON.parse(v))
 }),0);
 assert.equal(realIssueOut[0].reconciled,true);
 assert.equal(realIssueOut[0].reason,'ISSUE_IDENTITY_MATCHED');
 assert.equal(realIssueOut[0].repositoryId,consumerRepoId);

 assert.equal(await run(['--reconcile-event'],{
  clock,
  scope:consumerScope,
  request:consumerMockFetch,
  input:{owner:'consumer-worker',leaseMs:20000},
  env:{
   ...consumerBaseEnv,
   GITHUB_EVENT_NAME:'issues',
   GITHUB_REF:'refs/heads/main',
   FACTORY_ISSUE_NUMBER:'23'
  },
  write:v=>realEventOut.push(JSON.parse(v))
 }),0);
 assert.equal(realEventOut[0].reconciled,true);
 assert.equal(realEventOut[0].reason,'SHADOW_RECONCILED');
 assert.equal(realEventOut[0].repositoryId,consumerRepoId);
 assert.equal('snapshot' in realEventOut[0],false);

 assert.equal(await run(['--reconcile-event','--receipt'],{
  clock,
  scope:consumerScope,
  request:consumerMockFetch,
  env:{
   ...consumerBaseEnv,
   GITHUB_EVENT_NAME:'push',
   GITHUB_REF:'refs/heads/main',
   FACTORY_MAIN_HEAD:workflowSha
  },
  write:v=>realEventReceipt.push(JSON.parse(v))
 }),0);
 assert.equal(realEventReceipt[0].valid,true);
 assert.equal(realEventReceipt[0].source,'github-hosted');
 assert.equal(realEventReceipt[0].repositoryId,consumerRepoId);

 const consumerSquashScope=[];
 assert.equal(await run(['--evaluate-squash'],{
  repositoryId:consumerRepoId,repository:consumerRepoName,branch:'main',env:{},
  input:{
   intent:{repository:consumerRepoName,repositoryId:consumerRepoId,branch:'main',number:1,expectedHead:workflowSha,expectedBase:baseSha},
   evidence:{}
  },
  evaluateSquash:(_i,_ev,sc)=>{consumerSquashScope.push(sc);return {shadow:true,liveMerge:false,dependentWorkAllowed:false,reason:'EVIDENCE_UNKNOWN'};},
  write:()=>{}
 }),0);
 assert.equal(consumerSquashScope[0].repositoryId,consumerRepoId);
 assert.equal(consumerSquashScope[0].repository,consumerRepoName);
 assert.equal(consumerSquashScope[0].branch,'main');

 // Consumer --evaluate-squash without trusted FACTORY_EXPECTED_BRANCH / options.branch fails closed
 // (even when hosted repository is configured and payload supplies intent.branch / scope.branch = "release")
 const hostedConsumerMissingBranch=[],hostedConsumerMissingBranchRcpt=[];
 assert.equal(await run(['--evaluate-squash'],{
  env:{
   ...consumerHostedEnv,
   FACTORY_EXPECTED_REPOSITORY:consumerRepoName,
   GITHUB_REPOSITORY:consumerRepoName
  },
  input:{
   scope:{repository:consumerRepoName,repositoryId:consumerRepoId,branch:'release'},
   intent:{repository:consumerRepoName,repositoryId:consumerRepoId,branch:'release',number:1,expectedHead:workflowSha,expectedBase:baseSha},
   evidence:{}
  },
  evaluateSquash:()=>assert.fail('must not invoke squash evaluator when consumer trusted branch is omitted'),
  write:v=>hostedConsumerMissingBranch.push(JSON.parse(v))
 }),0);
 assert.equal(hostedConsumerMissingBranch[0].reason,'PROVENANCE_MISMATCH');

 assert.equal(await run(['--evaluate-squash','--receipt'],{
  clock,
  env:{
   ...consumerHostedEnv,
   FACTORY_EXPECTED_REPOSITORY:consumerRepoName,
   GITHUB_REPOSITORY:consumerRepoName
  },
  input:{
   intent:{repository:consumerRepoName,repositoryId:consumerRepoId,branch:'release',number:1,expectedHead:workflowSha,expectedBase:baseSha},
   evidence:{}
  },
  evaluateSquash:()=>assert.fail('must not invoke squash evaluator when consumer trusted branch is omitted'),
  write:v=>hostedConsumerMissingBranchRcpt.push(JSON.parse(v))
 }),0);
 assert.equal(hostedConsumerMissingBranchRcpt[0].valid,true);
 assert.equal(hostedConsumerMissingBranchRcpt[0].outcome,'blocked');
 assert.equal(hostedConsumerMissingBranchRcpt[0].reason,'SECURITY');

 assert.equal(evaluateProtectedSquash(
  {intent:squashIntent,evidence:squashEvidence},
  {repositoryId:consumerRepoId,repository:'Jamula/SoftwareFactory',branch:'main'}
 ).reason,'PROVENANCE_MISMATCH');

 // Explicit repositoryId mismatch against payload repositoryId fails closed
 const mismatchEvent=[],mismatchSquash=[],mismatchAdm=[],mismatchM01=[];
 assert.equal(await run(['--reconcile-event'],{
  repositoryId:consumerRepoId,env:{},input:{scope:{repositoryId:999}},
  write:v=>mismatchEvent.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchEvent[0].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--reconcile-event'],{
  repositoryId:consumerRepoId,env:{},input:{repositoryId:999},
  write:v=>mismatchEvent.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchEvent[1].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--evaluate-squash'],{
  repositoryId:consumerRepoId,repository:consumerRepoName,branch:'main',env:{},
  input:{intent:squashIntent,evidence:squashEvidence,scope:{repository:'Jamula/SoftwareFactory',repositoryId:1471342715}},
  write:v=>mismatchSquash.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchSquash[0].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--evaluate-squash'],{
  repositoryId:consumerRepoId,repository:consumerRepoName,branch:'main',env:{},
  input:{intent:squashIntent,evidence:squashEvidence},
  write:v=>mismatchSquash.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchSquash[1].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--evaluate-squash'],{
  repositoryId:consumerRepoId,repository:consumerRepoName,branch:'release',env:{},
  input:{
   scope:{repository:'Attacker/OtherRepo',repositoryId:consumerRepoId,branch:'release'},
   intent:{repository:'Attacker/OtherRepo',repositoryId:consumerRepoId,branch:'release',number:1,expectedHead:workflowSha,expectedBase:baseSha},
   evidence:{}
  },
  write:v=>mismatchSquash.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchSquash[2].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--evaluate-squash'],{
  repositoryId:consumerRepoId,env:{GITHUB_ACTIONS:'true',GITHUB_REPOSITORY_ID:String(consumerRepoId)},
  input:{
   intent:{repository:consumerRepoName,repositoryId:consumerRepoId,branch:'main',number:1,expectedHead:workflowSha,expectedBase:baseSha},
   evidence:{}
  },
  write:v=>mismatchSquash.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchSquash[3].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--verify-admission'],{
  repositoryId:consumerRepoId,env:{},input:admissionInput,
  write:v=>mismatchAdm.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchAdm[0].reason,'PROVENANCE_MISMATCH');
 assert.equal(await run(['--verify-m01-readiness'],{
  repositoryId:consumerRepoId,env:{},input:m01Input,
  write:v=>mismatchM01.push(JSON.parse(v))
 }),0);
 assert.equal(mismatchM01[0].reason,'IDENTITY_OR_PIN');

 // Default repository binding (no options.repositoryId or FACTORY_EXPECTED_REPO_ID) also rejects
 // cross-repository 200036 payloads fail-closed across all subcommands with and without --receipt
 const defaultHostedEnv={
  GITHUB_ACTIONS:'true',
  RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_REPOSITORY_ID:'1471342715',
  GITHUB_RUN_ID:'991122',
  GITHUB_RUN_ATTEMPT:'1'
 };
 assert.equal(evaluateProtectedSquash({intent:squashIntent,evidence:squashEvidence},0).reason,'PROVENANCE_MISMATCH');

 const consumerSquashPayload={
  scope:{repository:'Jamula/FamilyTree',repositoryId:consumerRepoId,branch:'main'},
  intent:{...squashIntent,repository:'Jamula/FamilyTree',repositoryId:consumerRepoId},
  evidence:{
   ...squashEvidence,
   repository:'Jamula/FamilyTree',
   repositoryId:consumerRepoId,
   protection:{...squashEvidence.protection,repository:'Jamula/FamilyTree',repositoryId:consumerRepoId},
   policy:{...squashEvidence.policy,repository:'Jamula/FamilyTree',coverage:{line:95,branch:90}},
   snapshot:{...squashEvidence.snapshot,repository:'Jamula/FamilyTree'}
  }
 };
 for(const squashMismatchInput of [
  consumerSquashPayload,
  {intent:squashIntent,evidence:squashEvidence,scope:null},
  {intent:{...squashIntent,repositoryId:consumerRepoId},evidence:squashEvidence},
  {intent:squashIntent,evidence:{...squashEvidence,repositoryId:consumerRepoId}},
  {intent:squashIntent,evidence:{...squashEvidence,protection:{...squashEvidence.protection,repositoryId:consumerRepoId}}},
  {intent:squashIntent,evidence:{...squashEvidence,policy:{...squashEvidence.policy,repositoryId:consumerRepoId}}}
 ]){
  const rawOut=[],rcptOut=[];
  assert.equal(await run(['--evaluate-squash'],{
   env:defaultHostedEnv,input:squashMismatchInput,write:v=>rawOut.push(JSON.parse(v))
  }),0);
  assert.equal(rawOut[0].reason,'PROVENANCE_MISMATCH');
  assert.equal(rawOut[0].liveMerge,false);

  assert.equal(await run(['--evaluate-squash','--receipt'],{
   clock,env:defaultHostedEnv,input:squashMismatchInput,write:v=>rcptOut.push(JSON.parse(v))
  }),0);
  assert.equal(rcptOut[0].valid,true);
  assert.equal(rcptOut[0].repositoryId,1471342715);
  assert.equal(rcptOut[0].outcome,'blocked');
  assert.equal(rcptOut[0].reason,'SECURITY');
 }

 for(const admMismatchInput of [
  {...admissionInput,repositoryId:consumerRepoId,approvedRepositoryId:consumerRepoId},
  {...admissionInput,repositoryId:1471342715,approvedRepositoryId:consumerRepoId}
 ]){
  const rawOut=[],rcptOut=[];
  assert.equal(await run(['--verify-admission'],{
   env:defaultHostedEnv,input:admMismatchInput,write:v=>rawOut.push(JSON.parse(v))
  }),0);
  assert.equal(rawOut[0].admitted,false);
  assert.equal(rawOut[0].reason,'PROVENANCE_MISMATCH');
  assert.equal(rawOut[0].admissionCode,'REPOSITORY_SCOPE_MISMATCH');

  assert.equal(await run(['--verify-admission','--receipt'],{
   clock,env:defaultHostedEnv,input:admMismatchInput,write:v=>rcptOut.push(JSON.parse(v))
  }),0);
  assert.equal(rcptOut[0].valid,true);
  assert.equal(rcptOut[0].repositoryId,1471342715);
  assert.equal(rcptOut[0].outcome,'blocked');
  assert.equal(rcptOut[0].reason,'SECURITY');
 }

 for(const m01MismatchInput of [
  {
   ...m01Input,
   policy:{...m01Input.policy,repositoryId:consumerRepoId},
   readiness:{...m01Input.readiness,repositoryId:consumerRepoId},
   cycles:[makeCycle(1,{repositoryId:consumerRepoId}),makeCycle(2,{repositoryId:consumerRepoId}),makeCycle(3,{repositoryId:consumerRepoId})]
  },
  {...m01Input,repositoryId:consumerRepoId},
  {...m01Input,readiness:{...m01Input.readiness,repositoryId:consumerRepoId}},
  {...m01Input,cycles:[makeCycle(1),makeCycle(2,{repositoryId:consumerRepoId}),makeCycle(3)]}
 ]){
  const rawOut=[],rcptOut=[];
  assert.equal(await run(['--verify-m01-readiness'],{
   env:defaultHostedEnv,input:m01MismatchInput,
   verifyM01Readiness:()=>assert.fail('must not reach M01 evaluator on cross-repo payload'),
   write:v=>rawOut.push(JSON.parse(v))
  }),0);
  assert.equal(rawOut[0].ready,false);
  assert.equal(rawOut[0].reason,'IDENTITY_OR_PIN');

  assert.equal(await run(['--verify-m01-readiness','--receipt'],{
   clock,env:defaultHostedEnv,input:m01MismatchInput,
   verifyM01Readiness:()=>assert.fail('must not reach M01 evaluator on cross-repo payload'),
   write:v=>rcptOut.push(JSON.parse(v))
  }),0);
  assert.equal(rcptOut[0].valid,true);
  assert.equal(rcptOut[0].repositoryId,1471342715);
  assert.equal(rcptOut[0].outcome,'blocked');
  assert.equal(rcptOut[0].reason,'SECURITY');
 }

 for(const evtMismatchInput of [{repositoryId:consumerRepoId},{scope:{repositoryId:consumerRepoId}}]){
  const rawOut=[],rcptOut=[];
  assert.equal(await run(['--reconcile-event'],{
   env:defaultHostedEnv,input:evtMismatchInput,
   reconcileEvent:()=>assert.fail('must not reach reconcileEvent on cross-repo payload'),
   write:v=>rawOut.push(JSON.parse(v))
  }),0);
  assert.equal(rawOut[0].reconciled,false);
  assert.equal(rawOut[0].reason,'PROVENANCE_MISMATCH');

  assert.equal(await run(['--reconcile-event','--receipt'],{
   clock,env:defaultHostedEnv,input:evtMismatchInput,
   reconcileEvent:()=>assert.fail('must not reach reconcileEvent on cross-repo payload'),
   write:v=>rcptOut.push(JSON.parse(v))
  }),0);
  assert.equal(rcptOut[0].valid,true);
  assert.equal(rcptOut[0].outcome,'blocked');
  assert.equal(rcptOut[0].reason,'SECURITY');
 }

 // Invalid/mismatched repositoryId, scope, request, & GITHUB_REPOSITORY_ID fail closed with exit code 1
 for(const badRepoOpts of [
  {repositoryId:0,env:{}},
  {repositoryId:-5,env:{}},
  {repositoryId:'200036',env:{}},
  {scope:'not-object',env:{}},
  {scope:{unknownKey:1},env:{}},
  {scope:{repositoryId:0},env:{}},
  {repository:'',env:{}},
  {repository:'Synthetic/FamilyTree',env:{}},
  {repositoryId:200036,repository:'Jamula/SoftwareFactory',env:{}},
  {repositoryId:200036,repository:'Repo/A',scope:{repository:'Repo/B'},env:{}},
  {branch:123,env:{}},
  {workflowPath:'',env:{}},
  {env:'bad-env'},
  {env:[]},
  {env:{FACTORY_EXPECTED_REPO_ID:'0'}},
  {env:{FACTORY_EXPECTED_REPO_ID:'bad'}},
  {repositoryId:200036,env:{FACTORY_EXPECTED_REPO_ID:'1471342715'}},
  {env:{GITHUB_REPOSITORY_ID:'999'}},
  {env:{GITHUB_REPOSITORY:'Other/Repo'}},
  {repositoryId:200036,env:{GITHUB_REPOSITORY_ID:'1471342715'}},
  {repositoryId:200036,repository:'Synthetic/FamilyTree',env:{GITHUB_REPOSITORY:'Other/Repo'}}
 ]){
  const out=[];
  assert.equal(await run(['--verify-admission'],{...badRepoOpts,write:v=>out.push(JSON.parse(v))}),1);
  assert.equal(out[0].reason,'PROVENANCE_MISMATCH');
 }
 const badReqOut=[];
 assert.equal(await run(['--reconcile-pull'],{request:'not-fn',env:{},write:v=>badReqOut.push(JSON.parse(v))}),1);
 assert.equal(badReqOut[0].reason,'EVIDENCE_UNKNOWN');

 const defaultBadBranchOut=[];
 assert.equal(await run(['--reconcile-pull'],{branch:'bad..branch',env:{},write:v=>defaultBadBranchOut.push(JSON.parse(v))}),0);
 assert.equal(defaultBadBranchOut[0].reason,'TRUST_UNKNOWN');

 // 7. Bounded JSON input (<= 262,144 UTF-8 bytes), malformed JSON, proxies, and getters fail closed
 const exactBoundJson=JSON.stringify({pad:'x'.repeat(MAX_INPUT_UTF8_BYTES-20)});
 assert.ok(Buffer.byteLength(exactBoundJson,'utf8')<=MAX_INPUT_UTF8_BYTES);
 assert.equal(await run(['--verify-admission'],{env:{FACTORY_INPUT_JSON:exactBoundJson},write:()=>{}}),0);

 const oversizedStr='{"pad":"'+'x'.repeat(MAX_INPUT_UTF8_BYTES)+'"}';
 const oversizedObj={pad:'x'.repeat(MAX_INPUT_UTF8_BYTES)};
 const sparseArr=new Array(2);sparseArr[0]=1;
 let deepObj={leaf:1};
 for(let i=0;i<14;i++) deepObj={child:deepObj};
 const wideObj=Object.fromEntries(Array.from({length:130},(_,i)=>[`k${i}`,i]));
 for(const [badInputOpts,expectedReason] of [
  [{env:{FACTORY_INPUT_JSON:oversizedStr}},'RESPONSE_LIMIT'],
  [{env:{},input:oversizedObj},'RESPONSE_LIMIT'],
  [{env:{FACTORY_INPUT_JSON:'{bad-json'}},'EVIDENCE_UNKNOWN'],
  [{env:{FACTORY_INPUT_JSON:'[]'}},'EVIDENCE_UNKNOWN'],
  [{env:{FACTORY_INPUT_JSON:'"str"'}},'EVIDENCE_UNKNOWN'],
  [{env:{},input:null},'EVIDENCE_UNKNOWN'],
  [{env:{},input:42},'EVIDENCE_UNKNOWN'],
  [{env:{},input:[1,2,3]},'EVIDENCE_UNKNOWN'],
  [{env:{},input:{badNum:Infinity}},'EVIDENCE_UNKNOWN'],
  [{env:{},input:{badFn:()=>1}},'EVIDENCE_UNKNOWN'],
  [{env:{},input:{sparse:sparseArr}},'EVIDENCE_UNKNOWN'],
  [{env:{},input:{arrFn:[()=>1]}},'EVIDENCE_UNKNOWN'],
  [{env:{},input:deepObj},'EVIDENCE_UNKNOWN'],
  [{env:{},input:wideObj},'EVIDENCE_UNKNOWN'],
  [{env:{},input:{nested:Object.setPrototypeOf([1],Object.create(Array.prototype))}},'EVIDENCE_UNKNOWN']
 ]){
  const out=[],side=[];
  assert.equal(await run(['--verify-admission'],{
   ...badInputOpts,clock,write:v=>out.push(JSON.parse(v)),writeReceipt:r=>side.push(r)
  }),1);
  assert.equal(out[0].reason,expectedReason);
  assert.equal(side[0].valid,true);
  assert.equal(side[0].outcome,'blocked');
  assert.equal(side[0].reason,'INVALID_EVIDENCE');
 }

 let traps=0;
 const trap=()=>{traps++;throw Error('unexpected trap');};
 const getterOpts={write:()=>{},clock,env:{}};
 Object.defineProperty(getterOpts,'input',{enumerable:true,get:trap});
 assert.equal(await run(['--verify-admission','--receipt'],getterOpts),1);

 const getterEnv={};
 Object.defineProperty(getterEnv,'FACTORY_INPUT_JSON',{get:trap});
 assert.equal(await run(['--verify-admission'],{env:getterEnv,write:()=>{}}),1);

 const getterRepoEnv={};
 Object.defineProperty(getterRepoEnv,'FACTORY_EXPECTED_REPO_ID',{get:trap});
 assert.equal(await run(['--verify-admission'],{env:getterRepoEnv,write:()=>{}}),1);

 const getterGhRepoEnv={};
 Object.defineProperty(getterGhRepoEnv,'GITHUB_REPOSITORY_ID',{get:trap});
 assert.equal(await run(['--verify-admission'],{env:getterGhRepoEnv,write:()=>{}}),1);

 assert.equal(await run(['--verify-admission'],{env:new Proxy({},{get:trap}),write:()=>{}}),1);
 assert.equal(await run(new Proxy(['--smoke'],{get:trap}),{write:assert.fail,fail:()=>{}}),2);
 assert.equal(await run('not-an-array',{write:assert.fail,fail:()=>{}}),2);
 assert.equal(await run(['--smoke'],null),1);
 assert.equal(await run(['--smoke'],new Proxy({},{get:trap})),1);
 assert.equal(traps,0);
});
