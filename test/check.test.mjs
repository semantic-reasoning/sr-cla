import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPR, authorsFor, targets } from '../src/check.mjs';
import { CHECK, statement } from '../src/policy.mjs';
import { checker, evidence, repo, sha } from './helpers.mjs';

test('signed opener and author publish success on exact head', async () => {
  const f = checker(); assert.equal(await checkPR(f.api, repo, 42), true);
  assert.equal(f.creates[0].name, CHECK); assert.equal(f.creates[0].head_sha, sha);
  assert.equal(f.updates[0].conclusion, 'success');
});
for (const [name, modify] of [
  ['unsigned opener', f => { f.pr.user = { id: 9, login: 'bob' }; }],
  ['unsigned author', f => { f.records.clear(); }],
  ['unknown author', f => { f.api.graphql = async () => ({ repository: { object: { authors: { totalCount: 1, nodes: [{ user: null }], pageInfo: {} } } } }); }],
  ['malformed record', f => { f.records.set(7, { schema: 0 }); }],
  ['wrong hash', f => { const s = f.records.get(7).signatures[0]; s.sha256 = 'f'.repeat(64); s.statement = statement(s); }],
  ['wrong version', f => { const s = f.records.get(7).signatures[0]; s.version = 'v2'; s.statement = statement(s); }],
  ['wrong scope', f => { f.records.get(7).signatures[0].scope = 'other'; }],
  ['wrong identity record', f => { f.records.get(7).githubId = 8; }],
  ['document or registry API failure', f => { f.api.content = async () => { throw new Error('transport'); }; }],
  ['more than 250 commits', f => { f.pr.commits = 251; }],
  ['truncated commit list', f => { f.pr.commits = 2; }],
  ['duplicate commits', f => { f.pr.commits = 3; }]
]) test(`${name} creates then completes failing check`, async () => {
  const f = checker(); modify(f); assert.equal(await checkPR(f.api, repo, 42), false);
  assert.equal(f.creates.length, 1); assert.equal(f.updates[0].conclusion, 'failure');
});
test('stable account ID survives login rename', async () => {
  const f = checker(); f.pr.user.login = 'new-login';
  assert.equal(await checkPR(f.api, repo, 42), true);
});
test('all coauthors must sign', async () => {
  const f = checker(); f.api.graphql = async () => ({ repository: { object: { authors: {
    totalCount: 2, nodes: [7, 8].map(id => ({ user: { databaseId: id, login: `user${id}` } })), pageInfo: { hasNextPage: false }
  } } } });
  assert.equal(await checkPR(f.api, repo, 42), false);
  f.records.set(8, evidence(8, 'user8')); assert.equal(await checkPR(f.api, repo, 42), true);
});
test('author pagination consumes every page', async () => {
  const cursors = []; const api = { graphql: async (_query, variables) => {
    cursors.push(variables.after); const second = variables.after === 'next';
    return { repository: { object: { authors: { totalCount: 2,
      nodes: [{ user: { databaseId: second ? 8 : 7, login: second ? 'bob' : 'alice' } }],
      pageInfo: { hasNextPage: !second, endCursor: 'next' } } } } };
  } };
  assert.equal((await authorsFor(api, repo, sha)).length, 2); assert.deepEqual(cursors, [null, 'next']);
});
test('incomplete author pagination fails', async () => {
  const api = { graphql: async () => ({ repository: { object: { authors: { totalCount: 2,
    nodes: [{ user: { databaseId: 7, login: 'alice' } }], pageInfo: { hasNextPage: false } } } } }) };
  await assert.rejects(authorsFor(api, repo, sha));
});
test('250 commits are all inspected; three pages required', async () => {
  const f = checker(); f.pr.commits = 250; const original = f.api.request; let authorCalls = 0;
  const authors = f.api.graphql; f.api.graphql = async (...args) => { authorCalls++; return authors(...args); };
  f.api.request = async (...args) => {
    if (args[1].includes('/commits?')) {
      const page = Number(args[1].split('page=').at(-1));
      return Array.from({ length: page === 3 ? 50 : 100 }, (_, i) => ({ sha: ((page - 1) * 100 + i + 1).toString(16).padStart(40, '0') }));
    }
    return original(...args);
  };
  assert.equal(await checkPR(f.api, repo, 42), true); assert.equal(authorCalls, 250);
});
test('changed head prevents success on stale snapshot', async () => {
  const f = checker(); const original = f.api.request; let reads = 0;
  f.api.request = async (...args) => { const r = await original(...args);
    if (args[0] === 'GET' && args[1].endsWith('/pulls/42') && ++reads === 2) r.head.sha = 'b'.repeat(40);
    return r;
  };
  assert.equal(await checkPR(f.api, repo, 42), false); assert.equal(f.updates[0].conclusion, 'failure');
});
test('recheck replaces prior success with a failing check on registry failure', async () => {
  const f = checker(); assert.equal(await checkPR(f.api, repo, 42), true);
  f.records.clear(); assert.equal(await checkPR(f.api, repo, 42), false);
  assert.equal(f.creates.length, 2); assert.equal(f.updates.at(-1).conclusion, 'failure');
});
test('check API failure is propagated', async () => {
  const f = checker(); f.api.request = async () => { throw new Error('unavailable'); };
  await assert.rejects(checkPR(f.api, repo, 42));
});
test('triggers validate repository and exact recheck comment', async () => {
  const e = { repository: { full_name: repo }, action: 'created', issue: { number: 42, pull_request: {} }, comment: { body: '/cla recheck' } };
  assert.deepEqual(await targets({}, repo, 'issue_comment', e), [42]);
  e.comment.body += '; malicious'; await assert.rejects(targets({}, repo, 'issue_comment', e));
  await assert.rejects(targets({}, repo, 'pull_request', e));
});
test('periodic checks enumerate all open PR pages and filter base branches', async () => {
  let pages = 0; const api = { request: async () => ++pages === 1 ?
    Array.from({ length: 100 }, (_, i) => ({ number: i + 1, base: { ref: 'main' } })) :
    [{ number: 101, base: { ref: '1.0' } }, { number: 102, base: { ref: 'other' } }] };
  assert.equal((await targets(api, repo, 'schedule', { repository: { full_name: repo } })).length, 101);
});
test('same SHA on two PRs cannot borrow the signed opener result', async () => {
  const f = checker(); const original = f.api.request;
  f.api.request = async (...args) => args[1].includes('/pulls?state=open') ?
    [{ number: 42, head: { sha }, user: { id: 7 } }, { number: 43, head: { sha }, user: { id: 99 } }] : original(...args);
  assert.equal(await checkPR(f.api, repo, 42), false); assert.equal(f.updates[0].conclusion, 'failure');
});
test('same-head PR opened during inspection prevents success', async () => {
  const f = checker(); const original = f.api.request; let lists = 0;
  f.api.request = async (...args) => args[1].includes('/pulls?state=open') && ++lists === 2 ?
    [{ number: 42, head: { sha } }, { number: 43, head: { sha } }] : original(...args);
  assert.equal(await checkPR(f.api, repo, 42), false);
});
test('base retargeting changes author coverage even without changing head', async () => {
  const f = checker(); const original = f.api.request; let reads = 0;
  f.api.request = async (...args) => { const result = await original(...args);
    if (args[0] === 'GET' && args[1].endsWith('/pulls/42') && ++reads === 2) result.base.ref = '1.0';
    return result;
  };
  assert.equal(await checkPR(f.api, repo, 42), false); assert.equal(f.updates[0].conclusion, 'failure');
});
test('edited trigger rechecks new base and fails new unsigned author', async () => {
  const f = checker(); assert.equal(await checkPR(f.api, repo, 42), true);
  const numbers = await targets(f.api, repo, 'pull_request_target', {
    repository: { full_name: repo }, action: 'edited', pull_request: { number: 42 }
  });
  f.pr.base.ref = '1.0';
  f.api.graphql = async () => ({ repository: { object: { authors: { totalCount: 1,
    nodes: [{ user: { databaseId: 99, login: 'new-author' } }], pageInfo: { hasNextPage: false } } } } });
  assert.equal(await checkPR(f.api, repo, numbers[0]), false);
  assert.equal(f.updates.at(-1).conclusion, 'failure');
});

function completedRequest() {
  return {
    repository: { full_name: repo }, action: 'completed',
    workflow_run: {
      name: 'CLA request', path: '.github/workflows/cla-request.yml',
      event: 'pull_request', conclusion: 'success', repository: { full_name: repo },
      head_repository: { id: 123 }, head_branch: 'feature', head_sha: sha,
      pull_requests: []
    }
  };
}

function openPull(number = 42) {
  return { number, base: { ref: 'main', repo: { full_name: repo } },
    head: { sha, ref: 'feature', repo: { id: 123 } } };
}

test('workflow_run finds a fork PR on the next page without trusting the event PR list', async () => {
  const event = completedRequest();
  const other = openPull(8); other.head.repo.id++;
  const branch = openPull(9); branch.head.ref = 'other';
  const target = openPull(); target.base.ref = '1.0';
  const api = { request: async (method, path) => {
    assert.equal(method, 'GET');
    if (path.endsWith('&page=1')) return Array(100).fill(other);
    assert.ok(path.endsWith('&page=2'));
    return [branch, target];
  } };
  assert.deepEqual(await targets(api, repo, 'workflow_run', event), [42]);
  event.workflow_run.pull_requests = [{ number: 8 }];
  assert.deepEqual(await targets(api, repo, 'workflow_run', event), [42]);
});

test('workflow_run rejects unrelated or incomplete events before lookup', async () => {
  for (const changes of [
    { name: 'CI PR' }, { path: '.github/workflows/other.yml' },
    { event: 'push' }, { conclusion: 'failure' }, { repository: { full_name: 'other/repo' } },
    { head_repository: null }, { head_repository: { id: 0 } }, { head_sha: 'invalid' },
    { head_branch: '' }
  ]) {
    const event = completedRequest();
    Object.assign(event.workflow_run, changes);
    await assert.rejects(targets({}, repo, 'workflow_run', event), /Invalid CLA request/);
  }
  const event = completedRequest(); event.action = 'requested';
  await assert.rejects(targets({}, repo, 'workflow_run', event), /Invalid CLA request/);
});

test('workflow_run ignores superseded heads and out-of-scope bases', async () => {
  const stale = openPull(); stale.head.sha = 'b'.repeat(40);
  const other = openPull(9); other.base.ref = 'legacy';
  const api = { request: async () => [stale, other] };
  assert.deepEqual(await targets(api, repo, 'workflow_run', completedRequest()), []);
});

test('workflow_run rechecks the source before creating a check and before success', async () => {
  const run = completedRequest().workflow_run;
  const f = checker(); Object.assign(f.pr.head, openPull().head);
  assert.equal(await checkPR(f.api, repo, 42, run), true);
  f.pr.head.sha = 'b'.repeat(40);
  await assert.rejects(checkPR(f.api, repo, 42, run), /source changed/);
  assert.equal(f.creates.length, 1);
  f.pr.head.sha = sha;
  const original = f.api.request; let reads = 0;
  f.api.request = async (...args) => {
    const result = await original(...args);
    if (args[1].endsWith('/pulls/42') && ++reads === 2) result.head.repo.id++;
    return result;
  };
  assert.equal(await checkPR(f.api, repo, 42, run), false);
  assert.equal(f.updates.at(-1).conclusion, 'failure');
});
