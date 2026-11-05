# Consent records

No records are seeded or inferred from repository membership. The recorder
creates `wirelog/<numeric-GitHub-ID>.json` after explicit authenticated consent.

Each file has `schema: 1`, `githubId`, and an append-only `signatures` array.
Each signature records scope, version, document SHA-256, login at signing,
GitHub comment creation time, exact consent statement, and the public comment's
repository, issue number, comment ID and URL. The original agreement bytes are
retained in `agreements/`.

These records are **public**. Do not include private email addresses, addresses,
access tokens or other private data. GitHub account ID is the identity key;
renaming an account does not invalidate existing consent. A commit's unlinked
email does not establish identity: the contributor must link it with GitHub so
GitHub can resolve the commit author/coauthor.

Records and their Git history are retained as contribution audit evidence.
Comment edits after recording do not rewrite the captured consent statement.
If a record is incorrect, contact maintainers with its public evidence URL.
Corrections require explicit review; do not fabricate consent or replace an
existing version's evidence through the recorder. Any removal/correction must
also consider published Git history and refresh affected consumer checks.
Deleting an entry is not a promise to revoke rights previously granted.

The recorder validates existing data before writing, preserves old versions,
uses blob-SHA compare-and-swap, and retries conflicts by reading the latest
record. Duplicate delivery of the same agreement/version/hash is idempotent.
There is no global Actions concurrency group that could discard queued consent
events. Do not add branch rules that prevent the recorder's Contents API writes
without provisioning and validating an equivalent authorized write mechanism.
