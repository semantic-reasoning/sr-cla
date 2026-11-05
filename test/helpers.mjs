import { readFileSync } from 'node:fs';
import { policy, statement } from '../src/policy.mjs';
export const a = policy.agreements[0];
export const bytes = readFileSync(new URL('../agreements/wirelog/v1.md', import.meta.url));
export const repo = a.repository;
export const sha = 'a'.repeat(40);
export const user = { id: 7, login: 'alice', type: 'User' };
export function evidence(id = 7, login = 'alice') {
  return { schema: 1, githubId: id, signatures: [{ scope: a.scope, version: a.version,
    sha256: a.sha256, login, signedAt: '2026-11-05T00:00:00Z', statement: statement(a),
    evidence: { repository: policy.registry, issue: 1, commentId: 10,
      url: `https://github.com/${policy.registry}/issues/1#issuecomment-10` } }] };
}
export function event() {
  return { repository: { full_name: policy.registry }, action: 'created', issue: { number: 1 },
    sender: { ...user }, comment: { id: 10, body: statement(a), user: { ...user },
      created_at: '2026-11-05T00:00:00Z' } };
}
export function recorder() {
  const e = event(); const puts = []; let saved = null;
  const api = {
    async content(_repo, path) { return path === a.path ? { bytes } : saved; },
    async request(method, _path, body) {
      if (method === 'GET') return { ...e.comment, updated_at: e.comment.created_at,
        html_url: `https://github.com/${policy.registry}/issues/1#issuecomment-10`,
        issue_url: `https://api.github.com/repos/${policy.registry}/issues/1` };
      puts.push(body); saved = { sha: 'blob', bytes: Buffer.from(body.content, 'base64') }; return {};
    }
  };
  return { e, api, puts, set: data => { saved = data; } };
}
export function checker() {
  const updates = []; const creates = [];
  const pr = { state: 'open', base: { ref: 'main', sha: 'b'.repeat(40), repo: { full_name: repo } },
    head: { sha }, user: { ...user }, commits: 1 };
  const records = new Map([[7, evidence()]]);
  const api = {
    async content(_repo, path) {
      if (path === a.path) return { bytes };
      const record = records.get(Number(path.split('/').at(-1).split('.')[0]));
      return record ? { bytes: Buffer.from(JSON.stringify(record)) } : null;
    },
    async graphql() { return { repository: { object: { authors: { totalCount: 1,
      nodes: [{ user: { databaseId: 7, login: 'alice' } }], pageInfo: { hasNextPage: false } } } } }; },
    async request(method, path, body) {
      if (path.includes('/pulls?state=open')) return [{ number: 42, head: { sha }, base: pr.base }];
      if (path.includes('/commits?')) return [{ sha }];
      if (method === 'GET') return structuredClone(pr);
      if (method === 'POST') { creates.push(body); return { id: 123 }; }
      if (method === 'PATCH') { updates.push(body); return {}; }
      throw new Error('Unexpected mock request');
    }
  };
  return { api, pr, records, updates, creates };
}
