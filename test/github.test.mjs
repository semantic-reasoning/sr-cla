import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHub } from '../src/github.mjs';
test('credentials are only sent to GitHub with bounded requests, no redirects', async () => {
  const api = new GitHub('SYNTHETIC_SECRET', async (url, options) => {
    assert.equal(url, 'https://api.github.com/test'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer SYNTHETIC_SECRET'); assert.ok(options.signal);
    return { ok: false, status: 403 };
  });
  await assert.rejects(api.request('GET', '/test'), e => e.message === 'GitHub API request failed (HTTP 403).');
});
test('only 404 means missing; other failures cannot become unsigned/success', async () => {
  for (const status of [404, 403, 500]) {
    const api = new GitHub('test', async () => ({ ok: false, status }));
    if (status === 404) assert.equal(await api.content('org/repo', 'file'), null);
    else await assert.rejects(api.content('org/repo', 'file'));
  }
});
test('GraphQL partial errors fail closed', async () => {
  const api = new GitHub('test', async () => ({ ok: true, status: 200, json: async () => ({ data: {}, errors: [{}] }) }));
  await assert.rejects(api.graphql('query{}', {}));
});
