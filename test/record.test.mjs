import test from 'node:test';
import assert from 'node:assert/strict';
import { record } from '../src/record.mjs';
import { statement } from '../src/policy.mjs';
import { recorder, evidence } from './helpers.mjs';

test('authenticated consent records immutable evidence; duplicate delivery is idempotent', async () => {
  const f = recorder();
  assert.equal(await record(f.api, f.e), 'recorded');
  assert.deepEqual(JSON.parse(Buffer.from(f.puts[0].content, 'base64')), evidence());
  assert.equal(await record(f.api, f.e), 'already recorded');
  assert.equal(f.puts.length, 1);
});
for (const [name, mutate] of [
  ['different sender', e => { e.sender.id = 99; }],
  ['bot', e => { e.comment.user.type = 'Bot'; }],
  ['wrong scope', e => { e.comment.body = e.comment.body.replace('wirelog', 'other'); }],
  ['wrong hash', e => { e.comment.body = e.comment.body.replace('a44b', 'ffff'); }],
  ['extra text', e => { e.comment.body += '\nSigned by alice'; }],
  ['PR comment', e => { e.issue.pull_request = {}; }],
  ['foreign repo', e => { e.repository.full_name = 'attacker/fork'; }],
  ['edited event', e => { e.action = 'edited'; }]
]) test(`reject ${name}`, async () => {
  const f = recorder(); mutate(f.e); await assert.rejects(record(f.api, f.e)); assert.equal(f.puts.length, 0);
});
for (const [name, patch] of [
  ['edited comment', { updated_at: '2026-11-05T01:00:00Z' }],
  ['API author mismatch', { user: { id: 99, type: 'User' } }],
  ['different issue URL', { issue_url: 'https://api.github.com/repos/attacker/fork/issues/1' }],
  ['modified body', { body: 'not consent' }]
]) test(`reject ${name}`, async () => {
  const f = recorder(); const original = f.api.request;
  f.api.request = async (...args) => ({ ...await original(...args), ...patch });
  await assert.rejects(record(f.api, f.e)); assert.equal(f.puts.length, 0);
});
test('append keeps previous version and uses blob SHA', async () => {
  const f = recorder(); const old = evidence(); old.signatures[0].version = 'v2';
  old.signatures[0].statement = statement(old.signatures[0]);
  f.set({ sha: 'old-blob', bytes: Buffer.from(JSON.stringify(old)) });
  await record(f.api, f.e);
  const result = JSON.parse(Buffer.from(f.puts[0].content, 'base64'));
  assert.deepEqual(result.signatures[0], old.signatures[0]); assert.equal(result.signatures.length, 2);
  assert.equal(f.puts[0].sha, 'old-blob');
});
test('concurrent first writer wins; retry sees duplicate', async () => {
  const f = recorder(); const original = f.api.request; let writes = 0;
  f.api.request = async (...args) => {
    if (args[0] === 'PUT' && writes++ === 0) {
      f.set({ sha: 'other', bytes: Buffer.from(JSON.stringify(evidence())) });
      throw Object.assign(new Error('conflict'), { status: 422 });
    }
    return original(...args);
  };
  assert.equal(await record(f.api, f.e), 'already recorded'); assert.equal(writes, 1);
});
test('concurrent append preserves the new record after CAS retry', async () => {
  const f = recorder(); const original = f.api.request; let writes = 0;
  f.api.request = async (...args) => {
    if (args[0] === 'PUT' && writes++ === 0) {
      const prior = evidence(); prior.signatures[0].version = 'v2'; prior.signatures[0].statement = statement(prior.signatures[0]);
      f.set({ sha: 'winner', bytes: Buffer.from(JSON.stringify(prior)) });
      throw Object.assign(new Error('conflict'), { status: 409 });
    }
    return original(...args);
  };
  await record(f.api, f.e);
  assert.equal(f.puts[0].sha, 'winner'); assert.equal(JSON.parse(Buffer.from(f.puts[0].content, 'base64')).signatures.length, 2);
});
test('exhausted conflicts fail and do not claim a signature', async () => {
  const f = recorder(); const original = f.api.request; let writes = 0;
  f.api.request = async (...args) => { if (args[0] === 'PUT') { writes++; throw Object.assign(new Error('conflict'), { status: 409 }); } return original(...args); };
  await assert.rejects(record(f.api, f.e)); assert.equal(writes, 5);
});
test('malformed existing record is never overwritten', async () => {
  const f = recorder(); f.set({ sha: 'bad', bytes: Buffer.from('{"schema":999}') });
  await assert.rejects(record(f.api, f.e)); assert.equal(f.puts.length, 0);
});
test('document mismatch or transport failure never writes', async () => {
  for (const content of [async () => ({ bytes: Buffer.from('wrong') }), async () => { throw new Error('transport'); }]) {
    const f = recorder(); f.api.content = content; await assert.rejects(record(f.api, f.e)); assert.equal(f.puts.length, 0);
  }
});
