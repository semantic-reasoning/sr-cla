export class GitHub {
  constructor(token, fetcher = fetch) { this.token = token; this.fetcher = fetcher; }
  async request(method, path, body) {
    const response = await this.fetcher(`https://api.github.com${path}`, {
      method, headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
      redirect: 'error'
    });
    if (!response.ok) {
      // Do not log tokens, response bodies or untrusted URLs.
      const e = new Error(`GitHub API request failed (HTTP ${response.status}).`);
      e.status = response.status; throw e;
    }
    return response.status === 204 ? null : response.json();
  }
  async graphql(query, variables) {
    const result = await this.request('POST', '/graphql', { query, variables });
    if (result.errors?.length || !result.data) throw new Error('GitHub identity query failed.');
    return result.data;
  }
  async content(repository, path, ref = 'main') {
    try {
      const result = await this.request('GET', `/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`);
      if (result.type !== 'file' || result.encoding !== 'base64' || !result.sha || typeof result.content !== 'string')
        throw new Error('Invalid registry file response.');
      return { sha: result.sha, bytes: Buffer.from(result.content, 'base64') };
    } catch (e) { if (e.status === 404) return null; throw e; }
  }
}
