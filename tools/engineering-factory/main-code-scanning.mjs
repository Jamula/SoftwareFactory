// GitHub default-setup Code Scanning evidence, never a PR check or alert verdict.
const MAIN_CODE_SCANNING_PATH = 'dynamic/github-code-scanning/codeql';

const positiveId = value => Number.isSafeInteger(value) && value > 0;
const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const succeeded = row => row?.status === 'completed' && row.conclusion === 'success';
function time(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value.replace('Z', '.000Z')
    ? timestamp : NaN;
}

function validRun(run, policy, head) {
  return positiveId(run?.id) && positiveId(run.run_attempt) && positiveId(run.check_suite_id) &&
    run.workflow_id === policy.mainCodeScanning.workflowId && run.path === MAIN_CODE_SCANNING_PATH && run.event === 'dynamic' &&
    run.repositoryId === policy.repositoryId && run.headRepositoryId === policy.repositoryId &&
    run.head_branch === policy.baseBranch && run.head_sha === head && succeeded(run);
}

export function verifyMainCodeScanning(evidence, policy, head) {
  if (typeof evidence !== 'string' || evidence.length > 65536) return false;
  let snapshot;
  try { snapshot = JSON.parse(evidence); } catch { return false; }
  const {run, jobs, analyses} = snapshot ?? {};
  const {languages} = policy.mainCodeScanning;
  if (!validRun(run, policy, head) || !Array.isArray(jobs) || jobs.length !== languages.length || !Array.isArray(analyses) ||
      analyses.length !== languages.length) return false;

  const jobIds = new Set(), checkIds = new Set(), analysisIds = new Set();
  for (const language of languages) {
    const name = `Analyze (${language})`;
    const matchingJobs = jobs.filter(job => job?.name === name);
    const matchingAnalyses = analyses.filter(row => row?.category === `/language:${language}`);
    if (matchingJobs.length !== 1 || matchingAnalyses.length !== 1) return false;
    const [job] = matchingJobs, [analysis] = matchingAnalyses;
    const check = job.check;
    const url = `https://github.com/${policy.repository}/actions/runs/${run.id}/job/${job.id}`;
    const start = time(job.started_at), end = time(job.completed_at), uploaded = time(analysis.created_at);
    if (!positiveId(job.id) || jobIds.has(job.id) || !positiveId(check?.id) || checkIds.has(check.id) ||
        job.run_id !== run.id || job.run_attempt !== run.run_attempt || job.head_sha !== head || !succeeded(job) ||
        job.html_url !== url || job.check_run_url !== `https://api.github.com/repos/${policy.repository}/check-runs/${check.id}` ||
        check.name !== name || check.head_sha !== head || !succeeded(check) || check.details_url !== url ||
        check.suiteId !== run.check_suite_id || check.appId !== 15368 ||
        !positiveId(analysis.id) || analysisIds.has(analysis.id) || analysis.tool !== 'CodeQL' ||
        analysis.ref !== `refs/heads/${policy.baseBranch}` || analysis.commit_sha !== head ||
        analysis.analysis_key !== `${MAIN_CODE_SCANNING_PATH}:analyze` || analysis.error !== '' ||
        !(start < uploaded && uploaded < end)) return false;
    jobIds.add(job.id);
    checkIds.add(check.id);
    analysisIds.add(analysis.id);
  }
  return true;
}

const pick = (row, keys) => Object.fromEntries(keys.split(' ').map(key => [key, row?.[key]]));
const status = 'status conclusion head_sha';

// api is the caller's authenticated, repository-scoped REST reader. No fallback identity.
export function collectMainCodeScanning(api, readHead, policy, head) {
  const root = `repos/${policy.repository}`;
  const ref = `refs/heads/${policy.baseBranch}`;
  const {workflowId} = policy.mainCodeScanning;
  const read = path => {
    try { return api(`${root}/${path}`); }
    catch { throw new Error('MAIN_CODE_SCANNING_READ_FAILED'); }
  };
  const search = new URLSearchParams({head_sha: head, branch: policy.baseBranch, per_page: '100'});
  const readRun = () => {
    const runs = read(`actions/workflows/${workflowId}/runs?${search}`);
    if (runs?.incomplete_results === true || runs?.total_count !== 1 ||
        !Array.isArray(runs.workflow_runs) || runs.workflow_runs.length !== 1) return null;
    const source = runs.workflow_runs[0];
    return {
      ...pick(source, `${status} id run_attempt check_suite_id workflow_id path event head_branch`),
      repositoryId: source?.repository?.id, headRepositoryId: source?.head_repository?.id
    };
  };
  const snapshot = run => {
    const listing = read(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    if (listing?.incomplete_results === true || listing?.total_count !== policy.mainCodeScanning.languages.length ||
        !Array.isArray(listing.jobs) || listing.jobs.length !== listing.total_count) return null;
    const jobs = [];
    for (const row of listing.jobs) {
      const checkId = typeof row?.check_run_url === 'string' ? Number(row.check_run_url.split('/').at(-1)) : NaN;
      if (!positiveId(checkId) || row.check_run_url !== `https://api.github.com/${root}/check-runs/${checkId}`) return null;
      const check = read(`check-runs/${checkId}`);
      if (check?.id !== checkId) return null;
      jobs.push({
        ...pick(row, `${status} id name run_id run_attempt html_url check_run_url started_at completed_at`),
        check: {...pick(check, `${status} id name details_url`), suiteId: check.check_suite?.id, appId: check.app?.id}
      });
    }
    const analyses = [], seen = new Set();
    for (let page = 1; page <= 5; page++) {
      const rows = read(`code-scanning/analyses?ref=${encodeURIComponent(ref)}&tool_name=CodeQL&per_page=100&page=${page}`);
      if (!Array.isArray(rows) || rows.length > 100) return null;
      for (const row of rows) {
        if (row?.ref !== ref || !sha(row.commit_sha) || row.tool?.name !== 'CodeQL' ||
            !positiveId(row.id) || seen.has(row.id) || typeof row.analysis_key !== 'string' || !row.analysis_key) return null;
        seen.add(row.id);
        if (row.commit_sha === head && row.analysis_key === `${MAIN_CODE_SCANNING_PATH}:analyze`) {
          analyses.push({...pick(row, 'id ref commit_sha category analysis_key created_at error'), tool: row.tool.name});
        }
      }
      if (rows.length < 100) return JSON.stringify({run, jobs, analyses});
    }
    return null;
  };

  const run = readRun();
  if (!validRun(run, policy, head)) return null;
  const first = snapshot(run);
  if (!verifyMainCodeScanning(first, policy, head)) return null;
  if (snapshot(run) !== first || JSON.stringify(readRun()) !== JSON.stringify(run) || readHead() !== head) {
    throw new Error('MAIN_CODE_SCANNING_REVALIDATION_DRIFT');
  }
  return first;
}
