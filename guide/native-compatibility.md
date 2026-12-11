# Native compatibility record

## What we ran

An isolated installation of the official `openclaw@2026.12.8` npm tarball, without optional dependencies or lifecycle scripts, under Linux/Node 24.24.0. The command reported version 2026.12.8. The npm lock recorded integrity `sha512-2UpieT7ZfK0gd+hOV25iZeLU1m2+UN0DR0CZyZx28GfTdMK0Wel8326LGniwFp7bao5O+y1xQDCf6570oEB6EA==`. Upstream requires Node >=24.16 and <25, or >=26.1. Sample files were authored specifically for this experiment. No production home, provider credentials or running gateway were used. The upstream install was about 622 MB locally; ClawTools does not bundle it.

| Question | Upstream experiment | Observed |
| --- | --- | --- |
| Does the native resolver know the selected file? | `openclaw config file --json` | Returns an object with `path`, even if that file is missing. It is **not** a validation check. |
| Does a real JSON5 profile with nested `$include` validate? | `openclaw config validate --json` | Returned `valid: true` with no warnings on the synthetic valid file. Missing includes and invalid configurations instead returned a failure status. |
| Which defaults were selected? | `openclaw config get agents.defaults.model --json` | Returned the merged primary/fallback values across nested includes and sibling overrides. A valid profile with no default can instead return a nonzero “unset” result. |
| Is full native output safe to relay to logs? | Queried **synthetic** provider metadata | The upstream version redacted its example key/headers but still returned URLs, labels, paths and other values outside our privacy contract. The adapter cannot forward raw config payloads or native error strings. |
| Was the fixture modified? | Compare SHA-256 for root and two include files before/after the queries | No byte changes or new files in the synthetic home during these tests. |
| Is a configured model actually online? | Not tested | A profile resolving successfully does not show credentials work, a gateway is present, or inference is available. |

Upstream reference: [OpenClaw config CLI](https://docs.openclaw.ai/cli/config), [environment selection](https://docs.openclaw.ai/help/environment), [model concepts](https://docs.openclaw.ai/concepts/models). Commands here are for reproducing the synthetic fixture; avoid recording raw native output from a real config. The adapter intentionally narrows the queries it makes. Since the inspected program is an external binary, we do not claim to sandbox arbitrary user-selected binaries/plugins or to have audited all native network system calls.
