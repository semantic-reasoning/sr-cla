# Semantic Reasoning CLA registry

This public repository stores versioned contributor license agreements and
GitHub-authenticated consent records for Semantic Reasoning projects.
Initially it serves **wirelog**. A wirelog signature does not cover another
project automatically. The agreement is granted to **CleverPlant**, as stated
in the unchanged [wirelog CLA v1](agreements/wirelog/v1.md).

## Sign for wirelog

1. Read [wirelog CLA v1](agreements/wirelog/v1.md).
2. Open a [signing issue](https://github.com/semantic-reasoning/sr-cla/issues/new?template=sign-cla.yml).
3. Personally post a **new comment**, without edits or extra text:

   ```text
   I have read and agree to wirelog CLA v1 (sha256:a44bd1c3590b8078a700616eee6de3eeaff6b887216ad74572d46d5a2c6b36b2).
   ```

4. Wait for the **Record CLA consent** workflow to complete. Your record appears
   under `signatures/wirelog/<GitHub account ID>.json`.
5. Comment `/cla recheck` on your wirelog PR. Consumer repositories can also
   refresh through manual dispatch or the periodic check.

Only the authenticated comment author signs. A maintainer or agent cannot
sign on someone else's behalf. Opening an issue, submitting a PR, or appearing
in a Git commit does not create a registry record. Edited comments are not
accepted; post a new exact comment if necessary.

## How it works

- The recorder runs trusted default-branch code in **sr-cla**, verifies the
  comment again through GitHub, checks the document hash, and commits an
  evidence record using this repository's `GITHUB_TOKEN`.
- Each consumer pins this repository's checker action to a reviewed **full
  commit SHA**. Its pinned manifest specifies the accepted scope, version and
  hash. It reads public records without a cross-repository secret.
- The checker creates **CLA signoff gate** directly on the current PR head
  using the consumer's `GITHUB_TOKEN` and the Checks API. It includes the PR
  opener and every commit author and coauthor returned by GitHub, matches
  stable account IDs, and fails closed on unknown identities or bad records.
- There is no OWNER/MEMBER exemption or automatic bot exemption. Bot accounts
  are currently unsupported; any future service-account policy needs review.
- Two open PRs sharing the same head commit are rejected, even if one targets
  another branch. GitHub check runs belong to commits, not PRs; use distinct
  head commits so one opener's consent cannot approve another PR.
- PRs with more than 250 commits fail explicitly because GitHub's REST commit
  listing is capped. Split such PRs; no truncated author list is approved.
- Signing in sr-cla does not trigger another repository's workflow. Use
  `/cla recheck`, manual dispatch, or its scheduled refresh. No PAT is needed.

The implementation never checks out or executes PR code. The recorder requires
`contents: write` and `issues: read`; consumers require `contents: read`,
`pull-requests: read`, and `checks: write`. Inputs and comments are data, never
shell code. Privileged events must not be extended with PR-head checkout.

## Add a consumer

Add its reviewed agreement and immutable document hash to `agreements.json`,
then publish a reviewed commit. Use these two workflows. The request name
and path must match the checker. Choose an available hosted runner.

`.github/workflows/cla-request.yml`

```yaml
name: CLA request

on:
  pull_request:
    branches: [main, "1.0"]
    types: [opened, reopened, synchronize, ready_for_review, edited]

concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

permissions: {}

jobs:
  request:
    runs-on: ubuntu-26.04
    steps:
      - run: echo "Request CLA verification"
```

`.github/workflows/cla-required.yml`

```yaml
name: CLA Required

on:
  workflow_run:
    workflows: ["CLA request"]
    types: [completed]
  issue_comment:
    types: [created]
  workflow_dispatch:
    inputs:
      pr:
        description: PR number (empty checks all open PRs)
        type: string
  schedule:
    - cron: '23 * * * *'

permissions:
  contents: read
  pull-requests: read
  checks: write

jobs:
  cla-signoff-gate:
    # The action publishes the stable "CLA signoff gate" check on the PR HEAD.
    # This evaluator job is deliberately named differently: comment/workflow_run
    # workflow runs are not themselves reliable PR-head checks.
    name: CLA registry evaluator
    if: >-
      (github.event_name != 'workflow_run' ||
       (github.event.workflow_run.event == 'pull_request' &&
        github.event.workflow_run.conclusion == 'success')) &&
      (github.event_name != 'issue_comment' ||
       (github.event.issue.pull_request && github.event.comment.body == '/cla recheck'))
    runs-on: ubuntu-26.04
    steps:
      # Trusted code only. Never check out or execute the PR's source here.
      - uses: semantic-reasoning/sr-cla@REPLACE_WITH_REVIEWED_40_CHARACTER_COMMIT
        with:
          token: ${{ github.token }}
```

The request has no token permissions and supplies no artifacts. After a
successful PR request the default-branch evaluator resolves open PRs using
the source repository ID, branch and SHA. This works even when a fork has no
associated PR in the event payload. Closed and superseded heads are skipped.
The evaluator checks the source again before posting and before approval.
If a request cannot run (for example due to merge conflicts), use a manual
or comment recheck. Keep both workflows on the default branch.

The evaluator job is distinct from the **CLA signoff gate** check it publishes
on the PR head. If enforcing CLA with repository rules, require the latter,
from GitHub Actions. This repository does not change consumers' rulesets.
Only `main` and `1.0` PR targets are currently supported. Scheduled workflows
run from the default branch; they may be delayed or disabled by GitHub for
inactive repositories. Manual/comment rechecks remain available.

## Versions, migration and rollout

Published agreement files are immutable. Create a new version file, update the
manifest and signing instructions, review the change, then deliberately update
consumer pins. Old records stay intact; a new hash requires new consent.

The initial registry is empty. No hosted-service account was imported as a
signer without evidence. Existing contributors must sign once here unless a
separately reviewed migration preserves the original exact agreement and
verifiable consent evidence. The current schema accepts this repository's
comment evidence only; it does not silently convert hosted records.

For wirelog, merge the consumer PR after this registry has been published and
tested. Verify an unsigned PR is rejected, personally sign with a real account,
and verify `/cla recheck` passes. Then disable the old CLA Assistant webhook
and remove obsolete hosted-provider checks if configured. Until cutover, keep
the hosted integration; its `license/cla` status cannot overwrite the new
Checks API result. No timeout increase or fabricated signature is required.

Rollback: revert the consumer's workflow/pin and restore its previous provider
configuration if disabled. Keep this registry and all consent history. A
failed registry/API request produces a failing check when the Checks API is
available. If GitHub itself prevents creating/updating a check, the evaluator
workflow fails and maintainers must rerun it after service recovery.

Older consumers can still use the existing `pull_request_target` handler.
The two-workflow setup works with GitHub’s [default event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target)
without granting that event an exception.

## Development

Requires Node.js 24 or newer; there are no npm dependencies.

```sh
node --test
node src/audit.mjs
actionlint .github/workflows/*.yml
```

Tests use synthetic identities and mocked GitHub requests, including conflict
retries, spoofing attempts, coauthor pagination, missing consent, and head races.
See [record policy](signatures/README.md) for public data and corrections.
