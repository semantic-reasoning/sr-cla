import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { GitHub } from './github.mjs';
import { policy, CHECK, SIGN_URL, account, agreementFor, requireThat, verifyDocument, hasSigned, pathFor } from './policy.mjs';

const AUTHORS = `query($owner:String!,$name:String!,$oid:GitObjectID!,$after:String) {
  repository(owner:$owner,name:$name) { object(oid:$oid) { ... on Commit {
    authors(first:100,after:$after) { totalCount nodes { user { databaseId login } }
      pageInfo { hasNextPage endCursor } }
  } } }
}`;
export async function authorsFor(api, repository, oid) {
  const [owner, name] = repository.split('/');
  const users = []; let after = null; let total = null;
  for (let page = 0; page < 100; page++) {
    const data = await api.graphql(AUTHORS, { owner, name, oid, after });
    const connection = data.repository?.object?.authors;
    requireThat(connection && Number.isSafeInteger(connection.totalCount) && connection.totalCount > 0 &&
      Array.isArray(connection.nodes) && connection.nodes.length > 0 &&
      (total === null || total === connection.totalCount), 'Incomplete commit author list.');
    total = connection.totalCount;
    for (const node of connection.nodes) {
      users.push(account({ id: node.user?.databaseId, login: node.user?.login }));
    }
    requireThat(users.length <= total, 'Inconsistent commit author count.');
    if (!connection.pageInfo?.hasNextPage) {
      requireThat(users.length === total, 'Incomplete commit author pagination.'); return users;
    }
    requireThat(connection.pageInfo.endCursor && connection.pageInfo.endCursor !== after, 'Stalled author pagination.');
    after = connection.pageInfo.endCursor;
  }
  throw new Error('Author pagination limit exceeded.');
}
// A check run is attached to a commit, not a PR. Never let an approval
// for one PR's opener/base authorize another PR sharing its head.
export async function uniqueHead(api, repository, number, sha) {
  const matches = [];
  for (let page = 1; page <= 100; page++) {
    const batch = await api.request('GET', `/repos/${repository}/pulls?state=open&per_page=100&page=${page}`);
    requireThat(Array.isArray(batch), 'Invalid open PR response.');
    matches.push(...batch.filter(p => p.head?.sha === sha));
    if (batch.length < 100) {
      requireThat(matches.length === 1 && matches[0].number === number,
        'Multiple open PRs share this head, or the PR snapshot changed. Use distinct head commits and recheck.');
      return;
    }
  }
  throw new Error('Open PR pagination limit exceeded.');
}
function matchesRun(pr, run) {
  return pr.head?.sha === run.head_sha && pr.head.ref === run.head_branch &&
    pr.head.repo?.id === run.head_repository.id;
}

export async function checkPR(api, repository, number, runSource = null) {
  const a = agreementFor(repository);
  requireThat(Number.isSafeInteger(number) && number > 0, 'Invalid PR number.');
  const prefix = `/repos/${repository}`;
  const pr = await api.request('GET', `${prefix}/pulls/${number}`);
  requireThat(pr.state === 'open' && ['main', '1.0'].includes(pr.base?.ref) &&
    pr.base?.repo?.full_name === repository && /^[a-f\d]{40}$/.test(pr.head?.sha), 'Invalid PR target.');
  requireThat(!runSource || matchesRun(pr, runSource), 'PR source changed before validation.');
  const sha = pr.head.sha;
  const run = await api.request('POST', `${prefix}/check-runs`, { name: CHECK, head_sha: sha,
    status: 'in_progress', details_url: SIGN_URL,
    output: { title: 'Checking central CLA records', summary: 'Checking the opener and every commit author/coauthor.' } });
  try {
    await uniqueHead(api, repository, number, sha);
    const document = await api.content(policy.registry, a.path, policy.ref);
    requireThat(document, 'Agreement document missing.'); verifyDocument(a, document.bytes);
    const users = new Map(); const opener = account(pr.user); users.set(opener.id, opener);
    // GitHub REST caps this endpoint at 250. Refuse larger PRs explicitly;
    // never approve a prefix that omits authors of the remaining commits.
    requireThat(Number.isSafeInteger(pr.commits) && pr.commits > 0 && pr.commits <= 250,
      'PR must contain 1–250 commits for complete CLA inspection; split larger PRs.');
    const commits = [];
    for (let page = 1; commits.length < pr.commits && page <= 3; page++) {
      const batch = await api.request('GET', `${prefix}/pulls/${number}/commits?per_page=100&page=${page}`);
      requireThat(Array.isArray(batch) && batch.length > 0 && batch.length <= 100, 'Incomplete commit page.');
      commits.push(...batch);
    }
    requireThat(commits.length === pr.commits && new Set(commits.map(c => c.sha)).size === pr.commits,
      'Incomplete or inconsistent PR commit list.');
    for (const commit of commits) {
      requireThat(/^[a-f\d]{40}$/.test(commit.sha), 'Invalid commit SHA.');
      for (const user of await authorsFor(api, repository, commit.sha)) users.set(user.id, user);
    }
    const missing = [];
    for (const user of users.values()) {
      const file = await api.content(policy.registry, pathFor(a, user.id), policy.ref);
      if (!file || !hasSigned(JSON.parse(file.bytes), user.id, a)) missing.push(user.login);
    }
    requireThat(!missing.length, `CLA consent required for: ${missing.join(', ')}. Sign at ${SIGN_URL}, then comment /cla recheck on this PR.`);
    const latest = await api.request('GET', `${prefix}/pulls/${number}`);
    requireThat(!runSource || matchesRun(latest, runSource), 'PR source changed during validation.');
    requireThat(latest.head?.sha === sha && latest.state === 'open' && latest.commits === pr.commits &&
      latest.user?.id === pr.user.id && latest.base?.ref === pr.base.ref && latest.base?.sha === pr.base.sha, 'PR changed during validation; recheck its latest head.');
    await uniqueHead(api, repository, number, sha);
    await api.request('PATCH', `${prefix}/check-runs/${run.id}`, { status: 'completed', conclusion: 'success',
      output: { title: 'All contributors signed', summary: `${users.size} account(s) have recorded consent for ${a.scope} ${a.version} (${a.sha256}).` } });
    return true;
  } catch (e) {
    await api.request('PATCH', `${prefix}/check-runs/${run.id}`, { status: 'completed', conclusion: 'failure',
      output: { title: 'CLA validation failed', summary: `${e.message}\n\nSigning instructions: ${SIGN_URL}` } });
    return false;
  }
}
export async function targets(api, repository, eventName, event) {
  requireThat(event.repository?.full_name === repository, 'Event repository mismatch.');
  if (eventName === 'pull_request_target') return [event.pull_request.number];
  if (eventName === 'issue_comment') {
    requireThat(event.action === 'created' && event.issue?.pull_request && event.comment?.body === '/cla recheck', 'Not a PR recheck request.');
    return [event.issue.number];
  }
  const run = eventName === 'workflow_run' ? event.workflow_run : null;
  if (eventName === 'workflow_run') {
    requireThat(event.action === 'completed' && run?.event === 'pull_request' &&
      run.conclusion === 'success' && run.repository?.full_name === repository &&
      run.name === 'CLA request' && run.path === '.github/workflows/cla-request.yml' &&
      Number.isSafeInteger(run.head_repository?.id) && run.head_repository.id > 0 &&
      typeof run.head_branch === 'string' && run.head_branch.length > 0 &&
      typeof run.head_sha === 'string' && /^[a-f0-9]{40}$/.test(run.head_sha),
      'Invalid CLA request workflow run.');
  } else {
    requireThat(['schedule', 'workflow_dispatch'].includes(eventName), 'Unsupported check trigger.');
  }
  if (!run && event.inputs?.pr) {
    requireThat(/^[1-9]\d*$/.test(event.inputs.pr), 'Invalid PR input.'); return [Number(event.inputs.pr)];
  }
  const numbers = [];
  for (let page = 1; page <= 100; page++) {
    const prs = await api.request('GET', `/repos/${repository}/pulls?state=open&per_page=100&page=${page}`);
    requireThat(Array.isArray(prs), 'Invalid open PR response.');
    // Fork runs can have an empty pull_requests array. Resolve live PRs
    // through the base repository and let uniqueHead reject shared commits.
    numbers.push(...prs.filter(p => ['main', '1.0'].includes(p.base?.ref) &&
      (!run || matchesRun(p, run))).map(p => p.number));
    if (prs.length < 100) return numbers;
  }
  throw new Error('Open PR pagination limit exceeded.');
}
export async function main() {
  const api = new GitHub(process.env.INPUT_TOKEN);
  const repository = process.env.GITHUB_REPOSITORY;
  agreementFor(repository);
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH));
  const numbers = await targets(api, repository, process.env.GITHUB_EVENT_NAME, event);
  const source = process.env.GITHUB_EVENT_NAME === 'workflow_run' ? event.workflow_run : null;
  let ok = true;
  for (const number of numbers) {
    try { if (!await checkPR(api, repository, number, source)) ok = false; }
    catch (e) { console.error(`PR ${number}: ${e.message}`); ok = false; }
  }
  if (!ok) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
