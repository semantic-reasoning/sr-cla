import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// This manifest comes from the pinned action, never from a PR or registry JSON.
export const policy = JSON.parse(readFileSync(new URL('../agreements.json', import.meta.url)));
export const CHECK = 'CLA signoff gate';
export const SIGN_URL = `https://github.com/${policy.registry}/issues/new?template=sign-cla.yml`;
export function requireThat(ok, message) { if (!ok) throw new Error(message); }
export function account(user) {
  requireThat(user && Number.isSafeInteger(user.id) && user.id > 0 &&
    typeof user.login === 'string' && /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(user.login) &&
    (!user.type || user.type === 'User'), 'Unmapped or unsupported author; link the commit email to a human GitHub account.');
  return user;
}
export function statement(a) {
  return `I have read and agree to ${a.scope} CLA ${a.version} (sha256:${a.sha256}).`;
}
export function agreementFor(repository) {
  const a = policy.agreements.find(a => a.repository === repository);
  requireThat(a, 'Repository has no reviewed CLA policy.');
  return a;
}
export function verifyDocument(a, bytes) {
  requireThat(createHash('sha256').update(bytes).digest('hex') === a.sha256,
    'Agreement document does not match the reviewed SHA-256.');
}
export function validateRecord(record, id, scope) {
  requireThat(record?.schema === 1 && record.githubId === id &&
    Array.isArray(record.signatures) && record.signatures.length > 0, 'Malformed signature record.');
  const versions = new Set();
  for (const s of record.signatures) {
    requireThat(s.scope === scope && /^v[1-9]\d*$/.test(s.version) &&
      /^[a-f\d]{64}$/.test(s.sha256) && typeof s.login === 'string' &&
      typeof s.signedAt === 'string' && Number.isFinite(Date.parse(s.signedAt)) &&
      s.statement === statement(s) && s.evidence?.repository === policy.registry &&
      Number.isSafeInteger(s.evidence.issue) && s.evidence.issue > 0 &&
      Number.isSafeInteger(s.evidence.commentId) && s.evidence.commentId > 0 &&
      s.evidence.url === `https://github.com/${policy.registry}/issues/${s.evidence.issue}#issuecomment-${s.evidence.commentId}`,
      'Malformed signature evidence.');
    const key = `${s.version}:${s.sha256}`;
    requireThat(!versions.has(key), 'Duplicate agreement entry.');
    versions.add(key);
  }
  return record;
}
export function hasSigned(record, id, a) {
  validateRecord(record, id, a.scope);
  return record.signatures.some(s => s.version === a.version && s.sha256 === a.sha256);
}
export function pathFor(a, id) {
  requireThat(Number.isSafeInteger(id) && id > 0, 'Invalid account ID.');
  return `signatures/${a.scope}/${id}.json`;
}
