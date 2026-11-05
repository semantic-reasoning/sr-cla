import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { GitHub } from './github.mjs';
import { policy, account, statement, requireThat, verifyDocument, validateRecord, pathFor } from './policy.mjs';

export async function record(api, event) {
  requireThat(event.repository?.full_name === policy.registry && event.action === 'created' &&
    event.issue && !event.issue.pull_request, 'Not a central signing comment.');
  const user = account(event.comment?.user);
  requireThat(event.sender?.id === user.id, 'Signer differs from authenticated sender.');
  const a = policy.agreements.find(a => event.comment.body === statement(a));
  requireThat(a, 'Comment is not the exact current agreement statement.');
  const issue = event.issue.number;
  requireThat(Number.isSafeInteger(issue) && issue > 0 &&
    Number.isSafeInteger(event.comment.id) && event.comment.id > 0, 'Invalid comment coordinates.');
  const live = await api.request('GET', `/repos/${policy.registry}/issues/comments/${event.comment.id}`);
  const url = `https://github.com/${policy.registry}/issues/${issue}#issuecomment-${live.id}`;
  requireThat(live.id === event.comment.id && live.user?.id === user.id && live.user.type === 'User' &&
    live.body === statement(a) && live.html_url === url &&
    live.issue_url === `https://api.github.com/repos/${policy.registry}/issues/${issue}` &&
    live.created_at === event.comment.created_at && live.updated_at === live.created_at,
    'Signing comment was edited, moved, or does not match its authenticated event.');
  const document = await api.content(policy.registry, a.path, policy.ref);
  requireThat(document, 'Agreement document missing.'); verifyDocument(a, document.bytes);
  const path = pathFor(a, user.id);
  const entry = { scope: a.scope, version: a.version, sha256: a.sha256, login: user.login,
    signedAt: live.created_at, statement: live.body,
    evidence: { repository: policy.registry, issue, commentId: live.id, url } };
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await api.content(policy.registry, path, policy.ref);
    const data = current ? validateRecord(JSON.parse(current.bytes), user.id, a.scope) :
      { schema: 1, githubId: user.id, signatures: [] };
    if (data.signatures.some(s => s.version === a.version && s.sha256 === a.sha256)) return 'already recorded';
    data.signatures.push(entry);
    validateRecord(data, user.id, a.scope);
    try {
      await api.request('PUT', `/repos/${policy.registry}/contents/${path}`, {
        message: `Record ${a.scope} ${a.version} consent for GitHub account ${user.id}`,
        content: Buffer.from(JSON.stringify(data, null, 2) + '\n').toString('base64'),
        branch: policy.ref, ...(current ? { sha: current.sha } : {})
      });
      return 'recorded';
    } catch (e) { if (![409, 422].includes(e.status) || attempt === 4) throw e; }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    requireThat(process.env.GITHUB_EVENT_NAME === 'issue_comment', 'Wrong event type.');
    console.log(await record(new GitHub(process.env.GITHUB_TOKEN), JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH))));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
