import { execFileSync } from 'node:child_process';
import { types } from 'node:util';
import { evaluateIssueReadiness } from './issue-event.mjs';

export const ISSUE_INTAKE_LABELS = Object.freeze({
  needsClarification: 'needs-clarification',
  readyToStart: 'ready-to-start'
});
export const ISSUE_INTAKE_MILESTONE = 'Intake';
const INTAKE_DESCRIPTION = [
  'Unclassified issues awaiting milestone routing. Managed by SoftwareFactory issue intake.',
  '',
  '### Entry Criteria',
  '- An open issue has no explicit milestone route and is awaiting maintainer classification.',
  '',
  '### Exit Criteria',
  '- The maintainer assigns an appropriate open milestone or closes the issue with a recorded disposition.',
  '',
  '### What Success Looks Like',
  '- Every classified issue has a documented milestone or closure, with no unreviewed Intake backlog.'
].join('\n');
const labelDefinitions = Object.freeze({
  [ISSUE_INTAKE_LABELS.needsClarification]: {color: 'd93f0b', description: 'Missing an open milestone or substantive issue readiness criteria.'},
  [ISSUE_INTAKE_LABELS.readyToStart]: {color: '0e8a16', description: 'Open milestone and substantive issue criteria; not execution authorization.'}
});
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const milestoneToken = /^(?:M(\d{2})(?:\.(\d{2}))?(?:\.(\d{2}))?)(?=$|[\s:\-\u2013\u2014])/i;
const issueToken = /^\s*(?:\[\s*)?M(\d{2})(?:\.(\d{2}))?(?:\.(\d{2}))?(?=$|[\s\]:\-\u2013\u2014])/i;
const explicitToken = /^\s*(?:\[\s*)?M(?:\d|[.])/i;
const cursorText = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const defaultBatchSize = 25;
const maxBatchSize = 50;
const artifactName = 'softwarefactory-issue-intake-cursor';
const own = (value, key) => Object.getOwnPropertyDescriptor(value, key);
const data = (value, key) => {
  const descriptor = own(value, key);
  return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
};
const plain = value => value !== null && typeof value === 'object' && !types.isProxy(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
  Reflect.ownKeys(value).every(key => typeof key === 'string' && own(value, key)?.enumerable === true &&
    Object.hasOwn(own(value, key), 'value'));
const array = value => !types.isProxy(value) && Array.isArray(value) &&
  Object.getPrototypeOf(value) === Array.prototype &&
  Reflect.ownKeys(value).length === value.length + 1 &&
  Array.from({length: value.length}, (_, index) => own(value, index)?.enumerable === true &&
    Object.hasOwn(own(value, index), 'value')).every(Boolean);
const id = value => Number.isSafeInteger(value) && value > 0;
const name = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 256 && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const labelName = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const key = value => value.trim().toLowerCase();

export function validIssueIntakeRepository(repository) {
  return typeof repository === 'string' && repository.length <= 200 && repoPattern.test(repository) &&
    !repository.split('/').some(part => part === '.' || part === '..');
}

function milestone(value) {
  if (!plain(value) || !id(data(value, 'number')) || !name(data(value, 'title')) ||
      !['open', 'closed'].includes(data(value, 'state'))) return null;
  return {number: data(value, 'number'), title: data(value, 'title'), state: data(value, 'state')};
}

export function parseIssueIntakeMilestones(values) {
  if (!array(values)) return null;
  const seen = new Set();
  const titles = new Set();
  const result = [];
  for (const value of values) {
    const parsed = milestone(value);
    if (!parsed || seen.has(parsed.number) || titles.has(key(parsed.title))) return null;
    seen.add(parsed.number);
    titles.add(key(parsed.title));
    result.push(parsed);
  }
  return result.sort((a, b) => a.number - b.number);
}

function issueLabels(value) {
  if (!array(value)) return null;
  const labels = new Map();
  for (const item of value) {
    const text = plain(item) ? data(item, 'name') : item;
    if (!labelName(text) || labels.has(key(text))) return null;
    labels.set(key(text), text);
  }
  return labels;
}

function issueRecord(value) {
  if (!plain(value) || !id(data(value, 'number')) || !name(data(value, 'title')) ||
      !['open', 'closed'].includes(data(value, 'state')) || !Object.hasOwn(value, 'body') ||
      (data(value, 'body') !== null && typeof data(value, 'body') !== 'string')) return null;
  if (Object.hasOwn(value, 'pull_request')) return null;
  const labels = issueLabels(data(value, 'labels'));
  if (labels === null) return null;
  const rawMilestone = data(value, 'milestone');
  if (rawMilestone !== null && (!Object.hasOwn(value, 'milestone') || rawMilestone === undefined)) return null;
  const assigned = rawMilestone === null ? null : milestone(rawMilestone);
  if (rawMilestone !== null && assigned === null) return null;
  return {
    number: data(value, 'number'), title: data(value, 'title'), state: data(value, 'state'),
    body: data(value, 'body'), milestone: assigned, labels
  };
}

export function isIssueIntakePullRequest(value) {
  return plain(value) && Object.hasOwn(value, 'pull_request');
}

function routeMilestone(issue, milestones) {
  if (issue.milestone !== null) return {action: 'preserve', milestone: issue.milestone};
  const open = milestones.filter(item => item.state === 'open');
  const token = issueToken.exec(issue.title);
  if (!token && explicitToken.test(issue.title)) return {action: 'none', reason: 'INVALID_ISSUE_MILESTONE_TOKEN'};
  if (token) {
    const major = token[1];
    const minor = token[2];
    const patch = token[3];
    const routes = open.map(item => ({item, match: milestoneToken.exec(item.title)}));
    const matching = (level, value) => routes.filter(({match}) => match && match[1] === major &&
      (match[2] ?? null) === (level >= 2 ? value : null) &&
      (match[3] ?? null) === (level >= 3 ? patch : null)).map(({item}) => item);
    const exact = matching(patch ? 3 : minor ? 2 : 1, minor);
    const matches = exact.length > 0 ? exact : patch ? matching(2, minor) : [];
    if (matches.length === 0 && minor) matches.push(...matching(1));
    if (matches.length > 1) return {action: 'none', reason: 'AMBIGUOUS_MILESTONE'};
    if (matches.length === 1) return {action: 'assign', milestone: matches[0]};
    return {action: 'none', reason: 'MILESTONE_ROUTE_NOT_FOUND'};
  }
  if (open.length === 1) return {action: 'assign', milestone: open[0]};
  const intake = milestones.find(item => key(item.title) === key(ISSUE_INTAKE_MILESTONE));
  if (intake?.state === 'closed') return {action: 'none', reason: 'INTAKE_MILESTONE_CLOSED'};
  if (intake) return {action: 'assign', milestone: intake};
  return {action: 'create', milestone: {number: null, title: ISSUE_INTAKE_MILESTONE, state: 'open'}};
}

function labelActions(labels, target) {
  const add = [];
  const remove = [];
  for (const label of Object.values(ISSUE_INTAKE_LABELS)) {
    const current = labels.get(label);
    if (target === label && current === undefined) add.push(label);
    if (target !== label && current !== undefined) remove.push(current);
  }
  return {add, remove};
}

export function evaluateIssueIntake(issue, milestones) {
  const inventory = parseIssueIntakeMilestones(milestones);
  if (inventory === null) return {state: 'invalid', reason: 'INVALID_MILESTONE_INVENTORY'};
  const record = issueRecord(issue);
  if (record === null) return {state: 'invalid', reason: 'INVALID_ISSUE_INTAKE_INPUT'};
  const number = record.number;
  if (record.state === 'closed') {
    const readiness = evaluateIssueReadiness({...record, milestone: record.milestone});
    if (readiness.reason === 'INVALID_ISSUE_READINESS_INPUT') return {number, state: 'invalid', reason: readiness.reason};
    return {number, state: 'closed', label: null, reasons: [], milestone: {action: 'none'},
      labelActions: labelActions(record.labels, null)};
  }
  const route = routeMilestone(record, inventory);
  const reasons = route.reason ? [route.reason] : [];
  const plannedMilestone = route.milestone?.number === null
    ? {title: route.milestone.title, state: route.milestone.state}
    : route.milestone ?? null;
  const readiness = evaluateIssueReadiness({...record, milestone: plannedMilestone});
  if (readiness.reason === 'INVALID_ISSUE_READINESS_INPUT') {
    return {number, state: 'invalid', reason: readiness.reason};
  }
  for (const reason of readiness.reasons) {
    if (reason !== 'MISSING_MILESTONE' || !route.reason) reasons.push(reason);
  }
  if (record.labels.has('needs-clarity')) reasons.push('TRIAGE_NEEDS_CLARITY');
  const label = reasons.length > 0 ? ISSUE_INTAKE_LABELS.needsClarification : ISSUE_INTAKE_LABELS.readyToStart;
  return {number, state: label === ISSUE_INTAKE_LABELS.readyToStart ? 'ready' : 'needs-clarification',
    label, reasons, milestone: route, labelActions: labelActions(record.labels, label)};
}

const apiFailure = (error, fallback = 'GITHUB_API_FAILURE') => {
  const text = [error?.stderr, error?.message].filter(Boolean).join(' ');
  const match = /\(HTTP ([0-9]{3})\)/.exec(text);
  const status = match ? Number(match[1]) : error?.status;
  const limited = status === 429 || (status === 403 && /rate[\s_-]*limit|abuse detection|x-ratelimit-remaining:\s*0\b/i.test(text));
  return {status, reason: limited ? 'GITHUB_RATE_LIMITED' : status === 403 ? 'GITHUB_PERMISSION_DENIED' : fallback};
};

const rateLimited = error => apiFailure(error).reason === 'GITHUB_RATE_LIMITED' ||
  error?.message === 'GITHUB_RATE_LIMITED';

export function parseIssueIntakeCursor(value, repository, repositoryId) {
  if (!plain(value) || Reflect.ownKeys(value).length !== 4 || !['schemaVersion', 'repository', 'repositoryId', 'cursor']
    .every(field => Object.hasOwn(value, field)) || data(value, 'schemaVersion') !== 1 ||
    !validIssueIntakeRepository(repository) || data(value, 'repository') !== repository ||
    !id(repositoryId) || data(value, 'repositoryId') !== repositoryId) return undefined;
  const cursor = data(value, 'cursor');
  return cursor === null || cursorText(cursor) ? cursor : undefined;
}

function artifactCandidates(value, repositoryId) {
  if (!plain(value) || !array(data(value, 'artifacts'))) throw new Error('INVALID_ISSUE_INTAKE_ARTIFACTS');
  const candidates = [];
  for (const artifact of data(value, 'artifacts')) {
    if (!plain(artifact) || !id(data(artifact, 'id')) || data(artifact, 'name') !== artifactName ||
        data(artifact, 'expired') !== false) continue;
    const run = data(artifact, 'workflow_run');
    const timestamp = data(artifact, 'created_at');
    if (!plain(run) || !id(data(run, 'id')) || data(run, 'repository_id') !== repositoryId ||
        (Object.hasOwn(run, 'head_repository_id') && data(run, 'head_repository_id') !== repositoryId) ||
        typeof timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp) ||
        !Number.isFinite(Date.parse(timestamp))) continue;
    candidates.push({id: data(artifact, 'id'), runId: data(run, 'id'), created: Date.parse(timestamp)});
  }
  return candidates.sort((a, b) => b.created - a.created || b.id - a.id);
}

function checkpointRun(value, repository, repositoryId) {
  if (!plain(value) || !id(data(value, 'id')) || !id(data(value, 'workflow_id')) ||
      !name(data(value, 'path')) || data(value, 'status') !== 'completed' ||
      data(value, 'conclusion') !== 'success' ||
      !['schedule', 'workflow_dispatch'].includes(data(value, 'event')) ||
      !name(data(value, 'head_branch')) || typeof data(value, 'head_sha') !== 'string' ||
      !/^[0-9a-f]{40}$/.test(data(value, 'head_sha'))) return null;
  const repo = data(value, 'repository');
  const headRepo = data(value, 'head_repository');
  if (!plain(repo) || data(repo, 'id') !== repositoryId || data(repo, 'full_name') !== repository ||
      !plain(headRepo) || data(headRepo, 'id') !== repositoryId || data(headRepo, 'full_name') !== repository) return null;
  return value;
}

export async function selectIssueIntakeArtifact(api, repository, repositoryId, currentRunId, defaultBranch) {
  if (!plain(api) || typeof data(api, 'get') !== 'function' || typeof data(api, 'list') !== 'function' ||
      !validIssueIntakeRepository(repository) || !id(repositoryId) || !id(currentRunId) || !name(defaultBranch)) {
    throw new Error('INVALID_ISSUE_INTAKE_ARTIFACT_SCOPE');
  }
  const root = `repos/${repository}`;
  const current = await api.get(`${root}/actions/runs/${currentRunId}`);
  if (!plain(current) || !id(data(current, 'workflow_id')) || !name(data(current, 'path')) ||
      data(current, 'id') !== currentRunId || !plain(data(current, 'repository')) ||
      data(data(current, 'repository'), 'id') !== repositoryId ||
      data(data(current, 'repository'), 'full_name') !== repository) {
    throw new Error('INVALID_ISSUE_INTAKE_WORKFLOW');
  }
  const response = await api.list(`${root}/actions/artifacts?name=${artifactName}&per_page=100`);
  const candidates = artifactCandidates({artifacts: response}, repositoryId);
  for (const candidate of candidates) {
    let observed;
    try {
      observed = await api.get(`${root}/actions/runs/${candidate.runId}`);
    } catch (error) {
      if (error?.status === 404) continue;
      throw error;
    }
    const run = checkpointRun(observed, repository, repositoryId);
    if (run && data(run, 'id') === candidate.runId && data(run, 'workflow_id') === data(current, 'workflow_id') &&
        data(run, 'path') === data(current, 'path') && data(run, 'head_branch') === defaultBranch) return candidate.id;
  }
  return null;
}

function graphPage(value, repository, cursor, size) {
  if (!plain(value)) throw new Error('GITHUB_INVALID_RESPONSE');
  const errors = data(value, 'errors');
  if (errors !== undefined) {
    if (array(errors) && errors.length > 0 && errors.every(error => plain(error) &&
      (data(error, 'type') === 'RATE_LIMITED' || /rate[\s_-]*limit|abuse detection/i.test(data(error, 'message') ?? '')))) {
      throw Object.assign(new Error('GITHUB_RATE_LIMITED'), {status: 429});
    }
    throw new Error('GITHUB_INVALID_RESPONSE');
  }
  const root = data(value, 'data');
  const repo = plain(root) ? data(root, 'repository') : null;
  const connection = plain(repo) ? data(repo, 'issues') : null;
  const nodes = plain(connection) ? data(connection, 'nodes') : null;
  const info = plain(connection) ? data(connection, 'pageInfo') : null;
  if (!array(nodes) || nodes.length > size || !plain(info) || typeof data(info, 'hasNextPage') !== 'boolean') {
    throw new Error('GITHUB_INVALID_RESPONSE');
  }
  const hasNextPage = data(info, 'hasNextPage');
  const endCursor = data(info, 'endCursor');
  if ((hasNextPage && (!cursorText(endCursor) || endCursor === cursor || nodes.length === 0)) ||
      (endCursor !== null && !cursorText(endCursor)) || (endCursor === null && nodes.length !== 0) ||
      (nodes.length === 0 && endCursor !== null && endCursor !== cursor) ||
      (hasNextPage === false && endCursor === cursor && cursor !== null && nodes.length !== 0)) throw new Error('GITHUB_INVALID_RESPONSE');
  const items = nodes.map(node => {
    if (!plain(node) || !id(data(node, 'number')) || !name(data(node, 'title')) ||
        !['OPEN', 'CLOSED'].includes(data(node, 'state')) || !Object.hasOwn(node, 'body') ||
        (data(node, 'body') !== null && typeof data(node, 'body') !== 'string')) throw new Error('GITHUB_INVALID_RESPONSE');
    const labels = data(node, 'labels');
    const labelNodes = plain(labels) ? data(labels, 'nodes') : null;
    const labelInfo = plain(labels) ? data(labels, 'pageInfo') : null;
    if (!array(labelNodes) || labelNodes.length > 100 || !plain(labelInfo) || data(labelInfo, 'hasNextPage') !== false) {
      throw new Error('GITHUB_INVALID_RESPONSE');
    }
    const normalizedLabels = labelNodes.map(item => {
      if (!plain(item) || !labelName(data(item, 'name'))) throw new Error('GITHUB_INVALID_RESPONSE');
      return {name: data(item, 'name')};
    });
    if (!Object.hasOwn(node, 'milestone')) throw new Error('GITHUB_INVALID_RESPONSE');
    const rawMilestone = data(node, 'milestone');
    let assigned = null;
    if (rawMilestone !== null) {
      if (!plain(rawMilestone) || !['OPEN', 'CLOSED'].includes(data(rawMilestone, 'state'))) throw new Error('GITHUB_INVALID_RESPONSE');
      assigned = milestone({number: data(rawMilestone, 'number'), title: data(rawMilestone, 'title'), state: data(rawMilestone, 'state').toLowerCase()});
      if (assigned === null) throw new Error('GITHUB_INVALID_RESPONSE');
    }
    return {number: data(node, 'number'), title: data(node, 'title'), state: data(node, 'state').toLowerCase(),
      body: data(node, 'body'), milestone: assigned, labels: normalizedLabels,
      repository_url: `https://api.github.com/repos/${repository}`};
  });
  return {items, endCursor, hasNextPage};
}

export function createIssueIntakeGitHubClient(execute = execFileSync) {
  const call = (args, input) => {
    try {
      const output = execute('gh', ['api', ...args], {
        encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
        ...(input === undefined ? {} : {input: JSON.stringify(input)})
      });
      return output.trim() ? JSON.parse(output) : null;
    } catch (error) {
      if (error?.name === 'SyntaxError') throw Object.assign(new Error('GITHUB_INVALID_RESPONSE'), {status: 0});
      if (args[0] === 'graphql' && (typeof error?.stdout === 'string' || Buffer.isBuffer(error?.stdout))) {
        try {
          const response = JSON.parse(String(error.stdout));
          if (plain(response) && array(data(response, 'errors'))) return response;
        } catch (parseError) {
          if (parseError?.name !== 'SyntaxError') throw parseError;
        }
      }
      const failure = apiFailure(error);
      throw Object.assign(new Error(failure.reason), {status: failure.status});
    }
  };
  return {
    get: path => call([path]),
    list: path => {
      const pages = call(['--paginate', '--slurp', path]);
      if (path.includes('/actions/artifacts?')) {
        if (!array(pages) || pages.length === 0 || !pages.every(page => plain(page) && array(data(page, 'artifacts')))) {
          throw new Error('GITHUB_INVALID_RESPONSE');
        }
        return pages.flatMap(page => data(page, 'artifacts'));
      }
      if (!array(pages) || pages.length === 0 || !pages.every(page => array(page))) throw new Error('GITHUB_INVALID_RESPONSE');
      return pages.flat();
    },
    page: (repository, cursor, size) => {
      const [owner, name] = repository.split('/');
      const query = `query($owner:String!,$name:String!,$cursor:String,$size:Int!){
        repository(owner:$owner,name:$name){issues(first:$size,after:$cursor,states:[OPEN],orderBy:{field:CREATED_AT,direction:ASC}){
          nodes{number title state body milestone{number title state} labels(first:100){nodes{name} pageInfo{hasNextPage}}}
          pageInfo{endCursor hasNextPage}
        }}}`;
      return graphPage(call(['graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`,
        '-F', `size=${size}`, ...(cursor === null ? [] : ['-f', `cursor=${cursor}`])]), repository, cursor, size);
    },
    post: (path, input) => call(['--method', 'POST', path, '--input', '-'], input),
    patch: (path, input) => call(['--method', 'PATCH', path, '--input', '-'], input),
    delete: path => call(['--method', 'DELETE', path])
  };
}

const allowed = async (action, statuses) => {
  try {
    return await action();
  } catch (error) {
    if (statuses.includes(error?.status)) return null;
    throw error;
  }
};
const encode = value => encodeURIComponent(value);
const issuePath = (root, number) => `${root}/issues/${number}`;

function repositoryIdentity(value, repository, repositoryId) {
  return plain(value) && data(value, 'full_name') === repository && data(value, 'id') === repositoryId;
}

function issueIdentity(value, repository, number) {
  return plain(value) && (number === undefined || data(value, 'number') === number) &&
    data(value, 'repository_url') === `https://api.github.com/repos/${repository}`;
}

function parseLabels(values) {
  if (!array(values)) throw new Error('INVALID_LABEL_INVENTORY');
  const labels = new Map();
  for (const value of values) {
    if (!plain(value) || !labelName(data(value, 'name'))) throw new Error('INVALID_LABEL_INVENTORY');
    const text = data(value, 'name');
    if (labels.has(key(text))) throw new Error('INVALID_LABEL_INVENTORY');
    labels.set(key(text), text);
  }
  return labels;
}

async function ensureLabel(api, root, labels, target) {
  if (labels.has(target)) return labels.get(target);
  const label = labelDefinitions[target];
  try {
    const created = await api.post(`${root}/labels`, {name: target, ...label});
    if (!plain(created) || data(created, 'name') !== target) throw new Error('GITHUB_INVALID_RESPONSE');
    labels.set(target, target);
  } catch (error) {
    if (error.status !== 422) throw error;
    const current = await api.get(`${root}/labels/${encode(target)}`);
    if (!plain(current) || !labelName(data(current, 'name')) || key(data(current, 'name')) !== target) {
      throw new Error('LABEL_CREATION_CONFLICT');
    }
    labels.set(target, data(current, 'name'));
  }
  return labels.get(target);
}

async function ensureMilestone(api, root) {
  try {
    const created = await api.post(`${root}/milestones`, {title: ISSUE_INTAKE_MILESTONE, description: INTAKE_DESCRIPTION});
    const result = milestone(created);
    if (result === null || key(result.title) !== key(ISSUE_INTAKE_MILESTONE) || result.state !== 'open') {
      throw new Error('GITHUB_INVALID_RESPONSE');
    }
    return result;
  } catch (error) {
    if (error.status !== 422) throw error;
    const refreshed = parseIssueIntakeMilestones(await api.list(`${root}/milestones?state=all&per_page=100`));
    const current = refreshed?.find(item => key(item.title) === key(ISSUE_INTAKE_MILESTONE));
    if (current?.state === 'closed') throw new Error('INTAKE_MILESTONE_CLOSED');
    if (current?.state !== 'open') throw new Error('MILESTONE_CREATION_CONFLICT');
    return current;
  }
}

function changedRoute(initial, current) {
  const prior = initial.milestone;
  const next = current.milestone;
  if (current.state === 'closed' || !['assign', 'create'].includes(prior.action) ||
      !['assign', 'create', 'none'].includes(next.action)) return false;
  if (next.action === 'none') return true;
  if (prior.action === 'create' && next.action === 'assign') {
    return key(next.milestone.title) !== key(ISSUE_INTAKE_MILESTONE);
  }
  return prior.action !== next.action ||
    (prior.action === 'assign' && prior.milestone.number !== next.milestone.number);
}

async function inventory(api, root) {
  const result = parseIssueIntakeMilestones(await api.list(`${root}/milestones?state=all&per_page=100`));
  if (result === null) throw new Error('INVALID_MILESTONE_INVENTORY');
  return result;
}

async function latestPlan(api, root, repository, number, milestones, initial) {
  const readPlan = async () => {
    const issue = await api.get(issuePath(root, number));
    if (!issueIdentity(issue, repository, number)) throw new Error('ISSUE_REPOSITORY_MISMATCH');
    if (isIssueIntakePullRequest(issue)) throw new Error('NOT_AN_ISSUE');
    const plan = evaluateIssueIntake(issue, milestones);
    if (plan.state === 'invalid') throw new Error(plan.reason);
    return plan;
  };
  const preliminary = await readPlan();
  let plan = preliminary;
  if (preliminary.state !== 'closed' && (['assign', 'create'].includes(preliminary.milestone.action) ||
      (preliminary.milestone.action === 'none' && ['assign', 'create'].includes(initial.milestone.action)))) {
    milestones = await inventory(api, root);
    plan = await readPlan();
  }
  if (changedRoute(initial, preliminary) || changedRoute(initial, plan) || changedRoute(preliminary, plan)) {
    throw new Error('STALE_ISSUE_MILESTONE');
  }
  return plan;
}

function page(value, size) {
  if (!plain(value) || !array(data(value, 'items')) || data(value, 'items').length > size ||
      typeof data(value, 'hasNextPage') !== 'boolean' || (data(value, 'endCursor') !== null &&
      !cursorText(data(value, 'endCursor'))) || (data(value, 'hasNextPage') &&
      (!cursorText(data(value, 'endCursor')) || data(value, 'items').length === 0))) return null;
  return {items: data(value, 'items'), endCursor: data(value, 'endCursor'), hasNextPage: data(value, 'hasNextPage')};
}

export async function runIssueIntake(options) {
  if (!plain(options) || !validIssueIntakeRepository(data(options, 'repository')) ||
      !id(data(options, 'repositoryId')) || !plain(data(options, 'api')) ||
      typeof data(options, 'backlog') !== 'boolean' ||
      !['get', 'list', 'post', 'patch', 'delete'].every(method => typeof data(data(options, 'api'), method) === 'function') ||
      (data(options, 'backlog') && typeof data(data(options, 'api'), 'page') !== 'function') ||
      (data(options, 'issueNumber') !== undefined && !id(data(options, 'issueNumber'))) ||
      (data(options, 'issueNumber') !== undefined && data(options, 'backlog')) ||
      (data(options, 'issueNumber') === undefined && !data(options, 'backlog')) ||
      (data(options, 'backlogCursor') !== undefined && (!data(options, 'backlog') || !cursorText(data(options, 'backlogCursor')))) ||
      (data(options, 'batchSize') !== undefined && (!Number.isInteger(data(options, 'batchSize')) ||
        data(options, 'batchSize') < 1 || data(options, 'batchSize') > maxBatchSize))) {
    throw new Error('INVALID_ISSUE_INTAKE_REQUEST');
  }
  const api = data(options, 'api');
  const repository = data(options, 'repository');
  const repositoryId = data(options, 'repositoryId');
  const issueNumber = data(options, 'issueNumber');
  const backlog = data(options, 'backlog');
  const cursor = data(options, 'backlogCursor') ?? null;
  const size = data(options, 'batchSize') ?? defaultBatchSize;
  const root = `repos/${repository}`;
  const results = [];
  let hasNextPage = true;
  const receipt = (nextCursor, limited = false) => {
    const completed = results.filter(Boolean);
    return {repository, repositoryId, issueCount: completed.length, results: completed,
      ...(backlog ? {nextCursor, hasNextPage, ...(limited ? {rateLimited: true} : {})} : {})};
  };
  const invalidResult = (number, reason) => ({number, state: 'invalid', reason});
  const issueNumberFrom = value => {
    if (value === null || typeof value !== 'object' || types.isProxy(value)) return undefined;
    const descriptor = own(value, 'number');
    const number = descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    return id(number) ? number : undefined;
  };
  const refresh = async (initial, milestones) => {
    let apiError;
    const capture = async action => {
      try {
        return await action();
      } catch (error) {
        apiError = error;
        throw error;
      }
    };
    const refreshApi = {get: path => capture(() => api.get(path)), list: path => capture(() => api.list(path))};
    try {
      return await latestPlan(refreshApi, root, repository, initial.number, milestones, initial);
    } catch (error) {
      if (backlog && error !== apiError && (error?.message === 'INVALID_ISSUE_INTAKE_INPUT' ||
          error?.message === 'INVALID_ISSUE_READINESS_INPUT')) return invalidResult(initial.number, error.message);
      throw error;
    }
  };
  try {
    if (!repositoryIdentity(await api.get(root), repository, repositoryId)) throw new Error('REPOSITORY_IDENTITY_MISMATCH');
    const milestones = await inventory(api, root);
    let rawIssues;
    let endCursor = null;
    if (backlog) {
      const response = page(await api.page(repository, cursor, size), size);
      if (response === null) throw new Error('INVALID_ISSUE_INVENTORY');
      rawIssues = response.items;
      endCursor = response.endCursor;
      hasNextPage = response.hasNextPage;
      if (endCursor === cursor && cursor !== null && rawIssues.length > 0) throw new Error('INVALID_ISSUE_INVENTORY');
    } else rawIssues = [await api.get(issuePath(root, issueNumber))];
    const issues = rawIssues.filter(issue => !isIssueIntakePullRequest(issue));
    if (issueNumber !== undefined && issues.length !== 1) throw new Error('NOT_AN_ISSUE');
    for (const issue of issues) {
      const number = issueNumberFrom(issue);
      if (number === undefined) throw new Error(backlog ? 'INVALID_ISSUE_INVENTORY' : 'ISSUE_REPOSITORY_MISMATCH');
      if (!issueIdentity(issue, repository, issueNumber)) throw new Error('ISSUE_REPOSITORY_MISMATCH');
    }
    if (new Set(issues.map(issue => issueNumberFrom(issue))).size !== issues.length) throw new Error('DUPLICATE_ISSUE');
    const plans = issues.map(issue => {
      const number = issueNumberFrom(issue);
      const plan = evaluateIssueIntake(issue, milestones);
      return {plan: plan.state === 'invalid' ? invalidResult(number, plan.reason) : plan};
    });
    const freshPlans = [];
    for (const [index, {plan: initial}] of plans.entries()) {
      if (initial.state === 'invalid') {
        if (!backlog) throw new Error(initial.reason);
        results[index] = initial;
        continue;
      }
      const plan = await refresh(initial, milestones);
      if (plan.state === 'invalid') results[index] = plan;
      else freshPlans[index] = plan;
    }
    const labels = parseLabels(await api.list(`${root}/labels?per_page=100`));
    const needed = new Set(freshPlans.filter(plan => plan.label).map(plan => plan.label));
    for (const target of [...needed].sort()) {
      if (!labels.has(target)) {
        await ensureLabel(api, root, labels, target);
      }
    }
    let intake = null;
    if (freshPlans.some(plan => plan.milestone.action === 'create')) {
      intake = await ensureMilestone(api, root);
    }
    for (let index = 0; index < plans.length; index++) {
      const initial = plans[index].plan;
      if (!freshPlans[index]) continue;
      let plan = await refresh(initial, milestones);
      for (let attempt = 0; attempt < 4; attempt++) {
        if (plan.state === 'invalid') break;
        let sharedWrite = false;
        if (plan.milestone.action === 'create' && intake === null) {
          intake = await ensureMilestone(api, root);
          sharedWrite = true;
        }
        for (const target of plan.labelActions.add) {
          if (!labels.has(target)) {
            await ensureLabel(api, root, labels, target);
            sharedWrite = true;
          }
        }
        if (!sharedWrite) break;
        plan = await refresh(initial, milestones);
      }
      if (plan.state === 'invalid') {
        results[index] = plan;
        continue;
      }
      if (plan.milestone.action === 'assign' || plan.milestone.action === 'create') {
        const current = plan.milestone.action === 'create' ? intake.number : plan.milestone.milestone.number;
        await api.patch(issuePath(root, plan.number), {milestone: current});
      }
      if (plan.labelActions.add.length > 0) {
        await api.post(`${issuePath(root, plan.number)}/labels`, {labels: plan.labelActions.add.map(label => labels.get(label))});
      }
      for (const label of plan.labelActions.remove) {
        await allowed(() => api.delete(`${issuePath(root, plan.number)}/labels/${encode(label)}`), [404]);
      }
      results[index] = {number: plan.number, state: plan.state, label: plan.label, reasons: plan.reasons,
        milestone: plan.milestone.action === 'create' ? {action: 'create', number: intake.number} :
          {action: plan.milestone.action, ...(plan.milestone.milestone?.number ? {number: plan.milestone.milestone.number} : {})}};
    }
    return receipt(hasNextPage ? endCursor : null);
  } catch (error) {
    if (backlog && rateLimited(error)) return receipt(cursor, true);
    throw error;
  }
}
