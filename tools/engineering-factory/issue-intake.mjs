import { execFileSync } from 'node:child_process';
import { types } from 'node:util';
import { evaluateIssueReadiness } from './issue-event.mjs';

export const ISSUE_INTAKE_LABELS = Object.freeze({
  needsClarification: 'needs-clarification',
  readyToStart: 'ready-to-start'
});
export const ISSUE_INTAKE_MILESTONE = 'Intake';
const INTAKE_DESCRIPTION = 'Unclassified issues awaiting milestone routing. Managed by SoftwareFactory issue intake.';
const labelDefinitions = Object.freeze({
  [ISSUE_INTAKE_LABELS.needsClarification]: {color: 'd93f0b', description: 'Missing an open milestone or substantive issue readiness criteria.'},
  [ISSUE_INTAKE_LABELS.readyToStart]: {color: '0e8a16', description: 'Open milestone and substantive issue criteria; not execution authorization.'}
});
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const milestoneToken = /^(?:M(\d{2})(?:\.(\d{2}))?)(?=$|[\s:\-\u2013\u2014])/i;
const issueToken = /^\s*(?:\[\s*)?M(\d{2})(?:\.(\d{2}))?(?=$|[\s\]:\-\u2013\u2014])/i;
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
const milestoneNumber = value => id(value) ? value : null;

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
  if (token) {
    const major = token[1];
    const minor = token[2];
    const exact = open.filter(item => {
      const match = milestoneToken.exec(item.title);
      return match && match[1] === major && (match[2] ?? null) === (minor ?? null);
    });
    const matches = exact.length > 0 || !minor ? exact : open.filter(item => {
      const match = milestoneToken.exec(item.title);
      return match && match[1] === major && match[2] === undefined;
    });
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
    return {number, state: 'closed', label: null, reasons: [], milestone: {action: 'none'},
      labelActions: labelActions(record.labels, null)};
  }
  const route = routeMilestone(record, inventory);
  const reasons = route.reason ? [route.reason] : [];
  const plannedMilestone = route.milestone?.number === null
    ? {title: route.milestone.title, state: route.milestone.state}
    : route.milestone ?? null;
  const readiness = evaluateIssueReadiness({...record, milestone: plannedMilestone});
  for (const reason of readiness.reasons) {
    if (reason !== 'MISSING_MILESTONE' || !route.reason) reasons.push(reason);
  }
  if (record.labels.has('needs-clarity')) reasons.push('TRIAGE_NEEDS_CLARITY');
  const label = reasons.length > 0 ? ISSUE_INTAKE_LABELS.needsClarification : ISSUE_INTAKE_LABELS.readyToStart;
  return {number, state: label === ISSUE_INTAKE_LABELS.readyToStart ? 'ready' : 'needs-clarification',
    label, reasons, milestone: route, labelActions: labelActions(record.labels, label)};
}

const apiFailure = (error, fallback = 'GITHUB_API_FAILURE') => {
  const match = /\(HTTP ([0-9]{3})\)/.exec(String(error?.stderr ?? ''));
  const status = match ? Number(match[1]) : error?.status;
  return {status, reason: status === 403 ? 'GITHUB_PERMISSION_DENIED' :
    status === 429 ? 'GITHUB_RATE_LIMITED' : fallback};
};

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
      const failure = apiFailure(error);
      throw Object.assign(new Error(failure.reason), {status: failure.status});
    }
  };
  return {
    get: path => call([path]),
    list: path => {
      const pages = call(['--paginate', '--slurp', path]);
      if (!array(pages) || pages.length === 0 || !pages.every(page => array(page))) {
        throw new Error('GITHUB_INVALID_RESPONSE');
      }
      return pages.flat();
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

export async function runIssueIntake(options) {
  if (!plain(options) || !validIssueIntakeRepository(data(options, 'repository')) ||
      !id(data(options, 'repositoryId')) || !plain(data(options, 'api')) ||
      typeof data(options, 'backlog') !== 'boolean' ||
      !['get', 'list', 'post', 'patch', 'delete'].every(method => typeof data(data(options, 'api'), method) === 'function') ||
      (data(options, 'issueNumber') !== undefined && !id(data(options, 'issueNumber'))) ||
      (data(options, 'issueNumber') !== undefined && data(options, 'backlog')) ||
      (data(options, 'issueNumber') === undefined && !data(options, 'backlog'))) {
    throw new Error('INVALID_ISSUE_INTAKE_REQUEST');
  }
  const api = data(options, 'api');
  const repository = data(options, 'repository');
  const repositoryId = data(options, 'repositoryId');
  const issueNumber = data(options, 'issueNumber');
  const root = `repos/${repository}`;
  if (!repositoryIdentity(await api.get(root), repository, repositoryId)) throw new Error('REPOSITORY_IDENTITY_MISMATCH');
  const rawMilestones = await api.list(`${root}/milestones?state=all&per_page=100`);
  const milestones = parseIssueIntakeMilestones(rawMilestones);
  if (milestones === null) throw new Error('INVALID_MILESTONE_INVENTORY');
  const rawIssues = issueNumber === undefined
    ? await api.list(`${root}/issues?state=open&per_page=100`)
    : [await api.get(issuePath(root, issueNumber))];
  if (!array(rawIssues)) throw new Error('INVALID_ISSUE_INVENTORY');
  const issues = rawIssues.filter(issue => !isIssueIntakePullRequest(issue));
  if (issueNumber !== undefined && issues.length !== 1) throw new Error('NOT_AN_ISSUE');
  if (issues.some(issue => !issueIdentity(issue, repository, issueNumber))) throw new Error('ISSUE_REPOSITORY_MISMATCH');
  if (new Set(issues.map(issue => data(issue, 'number'))).size !== issues.length) throw new Error('DUPLICATE_ISSUE');
  const plans = issues.map(issue => ({issue, plan: evaluateIssueIntake(issue, milestones)}));
  if (plans.some(({plan}) => plan.state === 'invalid')) throw new Error('INVALID_ISSUE_INTAKE_INPUT');
  const labels = parseLabels(await api.list(`${root}/labels?per_page=100`));
  const needed = new Set(plans.map(({plan}) => plan.label).filter(Boolean));
  for (const target of [...needed].sort()) await ensureLabel(api, root, labels, target);
  let intake = null;
  if (plans.some(({plan}) => plan.milestone.action === 'create')) intake = await ensureMilestone(api, root);
  const results = [];
  for (const entry of plans) {
    let {issue, plan} = entry;
    const action = plan.milestone.action;
    if (action === 'assign' || action === 'create') {
      const fresh = await api.get(issuePath(root, plan.number));
      if (!issueIdentity(fresh, repository, plan.number)) throw new Error('ISSUE_REPOSITORY_MISMATCH');
      if (isIssueIntakePullRequest(fresh)) throw new Error('NOT_AN_ISSUE');
      issue = fresh;
      plan = evaluateIssueIntake(issue, milestones);
      if (plan.state === 'invalid') throw new Error('INVALID_ISSUE_INTAKE_INPUT');
      const freshAction = plan.milestone.action;
      if (freshAction === 'assign' || freshAction === 'create') {
        const expected = action === 'create' ? intake?.number : entry.plan.milestone.milestone.number;
        const current = freshAction === 'create' ? intake?.number : plan.milestone.milestone.number;
        if (milestoneNumber(current) === null || expected !== current) throw new Error('STALE_ISSUE_MILESTONE');
        await api.patch(issuePath(root, plan.number), {milestone: current});
      }
    }
    if (plan.label && !labels.has(plan.label)) await ensureLabel(api, root, labels, plan.label);
    if (plan.labelActions.add.length > 0) {
      await api.post(`${issuePath(root, plan.number)}/labels`, {labels: plan.labelActions.add.map(label => labels.get(label))});
    }
    for (const label of plan.labelActions.remove) {
      await allowed(() => api.delete(`${issuePath(root, plan.number)}/labels/${encode(label)}`), [404]);
    }
    results.push({number: plan.number, state: plan.state, label: plan.label, reasons: plan.reasons,
      milestone: plan.milestone.action === 'create' && intake ? {action: 'create', number: intake.number} :
        {action: plan.milestone.action, ...(plan.milestone.milestone?.number ? {number: plan.milestone.milestone.number} : {})}});
  }
  return {repository, repositoryId, issueCount: results.length, results};
}
