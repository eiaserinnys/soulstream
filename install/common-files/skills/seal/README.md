# seal

`scripts/seal.py` checks a unit spec (`spec.yaml`) and collects review and deploy evidence
into a packet (`review-packet.md`, `deploy-packet.md`) next to the spec. A machine pass is
not approval; the packet lists what a person still has to look at.

## Subcommands

| Command | What it does |
| --- | --- |
| `seal.py spec --spec <path>` | Validates the spec and prints its sha256. |
| `seal.py review --spec <path> --spec-sha256 <hex> --worktree <path>` | Review seal: verify commands, CI, change list, diffs, machine search. Writes `review-packet.md`. |
| `seal.py deploy --spec <path> --spec-sha256 <hex> --merged-commit <sha> [--checkout <path>]` | Deploy seal: merge and pull check (or `deploy.post_check`). Writes `deploy-packet.md`. |
| `seal.py wait --spec <path> [--mode review\|deploy]` | Keeps waiting for a seal that is still running in the background. |

`review` checks that HEAD is pushed to the branch's push remote, picked the way `git push`
picks it: `branch.<name>.pushRemote`, then `remote.pushDefault`, then the tracking remote
`branch.<name>.remote` (set by `git push -u`), then `origin`. The base branch and CI come
from `origin`, the repository the pull request targets; for a fork PR that is the upstream
repository, where its checks run. If the branch went to a fork without `-u`, set
`git config branch.<name>.pushRemote <remote>`.

When no push remote is found (no remotes, or no `origin` and none configured), `review` skips the push check and compares against the local
base branch. Set `ci.mode` to `none` for these repositories.

`review` and `deploy` run the real seal in a detached child process and wait up to
`--wait-sec` (default 540) for it. The run record is `run-<mode>.json` and `run-<mode>.out`
in the spec folder. Earlier packets, `logs/` and state move to `history/` on each new seal.
Pages are capped by `--max-page-chars` (default 20000); full output stays in `logs/`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Machine pass |
| 1 | Not passed (or invalid spec keys) |
| 2 | Check incomplete (hash mismatch, CI not confirmed, missing tools, ...) |
| 3 | Still running; call `wait` with the printed command |

## Spec fields

| Field | Notes |
| --- | --- |
| `unit`, `card`, `goal`, `repo`, `base` | Required strings. |
| `scope` | Required list of repo-relative globs. Files changed outside it are marked. |
| `verify` | Required list of `{name, run, timeout_sec?, heavy?}`. `heavy` is accepted and runs like any other command. |
| `ci` | `mode: github` (needs `timeout_min`) or `mode: none`. |
| `artifacts`, `also_read` | Optional lists of repo-relative paths or globs. |
| `deploy` | Optional `{post_check, artifacts}`. |

See `example-spec.yaml`. Place specs at `<workspace>/.local/tmp/card<number>/<unit>/spec.yaml`
so the deploy seal can find the base checkout at `<workspace>/.projects/<repo>`.

## Dependencies

- `python3` (3.10 or newer) and PyYAML
- `git`
- `gh` (optional): used for `ci.mode: github`. Without it, or when it is not signed in,
  CI is reported as incomplete and the rest of the packet is still written.
- `pytest` to run `tests/`.
