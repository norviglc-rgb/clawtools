# ClawTools

**Review and change the primary model in a local OpenClaw configuration, without sending the file or its credentials anywhere.** [中文说明](README_zh-CN.md)

What would change if you switched from `lab/small` to `lab/large`? ClawTools inventories references declared in the file, compares two configurations, and gives you a plan you can review before writing. No provider calls, installation hooks, network access or runtime dependencies are needed to run it. Requires Node.js 20 or newer.

## Which sessions still show a different model after a switch?

**ClawTools reports. The person using the chat decides in OpenClaw.** A different model may be intentional. Never reset sessions or change a global default to clear an audit. After checking the affected chat with `/model status`, the end user can keep their choice or use the [OpenClaw model selector](https://docs.openclaw.ai/tools/slash-commands) for that chat. When changing only one session, use explicit session scope (`-s`). There is no automatic switch or notification to project developers.

Choose one agent and its expected provider/model. The first command is OpenClaw's own local listing (it may consult its Gateway). ClawTools reads only the piped JSON, not the config, credentials, transcripts or a live database:

```sh
openclaw sessions --agent main --limit all --json | clawtools audit-sessions --model lab/large
```

If the display and a complete explicit provider/model choice disagree, the check stops with **Conflicting selection rows** (JSON `selectionConflictRows`). It preserves the display counts, but `--check` returns 5 and the harness returns `hold` with `selection-conflict`. A lone override marker is not a second model identity. Inspect the affected chat in OpenClaw before deciding. Nothing is switched automatically.

If the report says **Different rows: 2, 4** and **Override markers: 2**, both reported models differ from the target, but only row 2 carries a model or provider override marker. This does **not** prove who chose it, what executed, or what was billed. Use [`/model status`](https://docs.openclaw.ai/cli/models) in the relevant chat. If fresh chats remember the last model, check [`gateway.controlUi.newSessionModelDefaults`](https://docs.openclaw.ai/gateway/config-gateway): `configured` follows configured defaults on fresh drafts; `last-used` remembers a pick. Neither changes existing conversations.

For automation add `--check --json`. Read stdout for all three verdicts: **0** all displayed selections match, **4** at least one differs, **5** inconclusive (empty, truncated or unknown rows; takes priority over 4). Known differences remain in `differentRows`. Without `--check` all three exit 0. Invalid exports fail on stderr. Upstream `--active 120` restricts the conclusion to that activity window. Use `--all-agents` only when all agents should share one target.

- Positions start at 1 in **this export**; a new listing can reorder rows. The text view shows up to 20 positions per category; JSON includes all. ClawTools never prints session keys, agent/model names or paths here. Keep the original list private. To correlate locally in PowerShell 7, capture once: `$data = openclaw sessions --agent main --limit all --json | Out-String`, then `$data | clawtools audit-sessions --model lab/large --json`. Inspect row 2 locally with `($data | ConvertFrom-Json).sessions[1].key`. Do not paste raw data into a ticket.
- Requires an [OpenClaw CLI export](https://docs.openclaw.ai/cli/sessions) with `count`, `totalCount`, `hasMore`, `activeMinutes`, and `sessions`. Piped strict UTF-8 JSON, 8 MiB, depth 128, 250,000 syntax nodes, no duplicate keys or includes. Narrow by agent or activity if needed. Model references are case-sensitive: compare the separate `modelProvider` and `model` fields. Model IDs may contain slashes. As of 0.7, a missing provider is **unknown**, even if `model` looks like `provider/model`. No alias resolution. Missing or unsupported IDs and synthetic ACP labels are unknown.
- A listing can display a configured default even when no turn ran. Session-specific settings, fallback and channel routing can be intentional. See [the evidence and limitations](ROADMAP.md#why-check-session-lists).

## Deterministic session review for a workflow

Install the **local tarball** as a project dependency. In an ES module, supply a trusted adapter which returns the original UTF-8 bytes on success, rejects on nonzero exit and honors cancellation. This example invokes a known package entry directly, never a shell:

```js
import { reviewSessions } from 'clawtools/session-harness';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const result = await reviewSessions({
  agent: 'main', model: 'lab/large',
  read: async ({args, signal}) => (await run(process.execPath,
    ['/path/to/openclaw.mjs', ...args],
    {signal, encoding:'buffer', maxBuffer:8 * 1024 * 1024})).stdout
});
console.log(JSON.stringify(result));
```

The caller owns the trusted installation, environment, adapter and cancellation. The package only issues a fixed argument list to `read`, never opens the session database or invokes an LLM. It requests one agent without an activity filter and retries **only a truncated listing**, once with `--limit all`. It never combines snapshots. A second read that fails cannot pass on the first result. Default timeout: 30 s per read (`timeoutMs`: integer 1–120000); abort is cooperative, not an OS sandbox. Agent IDs are lowercase ASCII letters, digits, underscores or hyphens, starting with a letter or digit (1–64 characters). Each returned row must match the requested agent.

`clawtools.session-review.v1` returns `action`, `reasons`, `reads` (0–2) and the latest sanitized `report` or null. Route on codes, not generated prose:

| Action | Reason codes | Meaning |
| --- | --- | --- |
| `accept-list` | none | Complete nonempty listing; all displayed references match without conflicting explicit pairs. Not an inference guarantee. |
| `inspect-rows` | `model-difference` | Review the named row positions and override markers locally. Never reset implicitly. |
| `hold` | `empty-list`, `omitted-rows`, `unknown-model`, `selection-conflict` (possibly with `model-difference`) | Insufficient evidence. Preserve known differences, never call this a pass. |
| `hold` | `invalid-request`, `wrong-scope`, `invalid-export`, `export-too-large`, `source-unavailable`, `read-timeout` | Review adapter/input. No old data or arbitrary exception text is returned. |

The CLI (`result.handoff` or `error.handoff`) and SDK (`handoff`) return a display-only decision for the **end user**: `recipient: "end-user"`, `surface: "OpenClaw"`, `automaticChange: false`, a message, a documentation link and a decision. Show `review-selection` locally for confirmed differences. For `verify-evidence`, check the input first; do not propose changing models based on missing evidence. A match gives `null`. The host must not execute the message as a command, open a maintainer ticket, or bind a result to `apply`.

This is a finite check, not a persistent scheduler. Call it on a configuration change or deployment verification event. No account, model subscription, or additional service is needed by the harness itself.

## Try it on a copy (Linux)

From this checkout:

```sh
node src/cli.mjs inspect --config examples/openclaw.json
work=$(mktemp -d); work=$(cd "$work" && pwd -P)
cp examples/openclaw.json "$work/config.json" && chmod 600 "$work/config.json"
node src/cli.mjs plan --config "$work/config.json" --model lab/large --out "$work/plan.json"
cat "$work/plan.json"                 # the plan, not the configuration
node src/cli.mjs apply --config "$work/config.json" --plan "$work/plan.json"
node src/cli.mjs compare --config examples/openclaw.json --against "$work/config.json"
```

Expected: the primary changes from `lab/small` to `lab/large`. A second application of the old plan fails with a conflict; create a new plan instead. Neither model is contacted. For a local installation without trusting a published package name: `npm pack --ignore-scripts`, then `npm install --global --ignore-scripts ./clawtools-0.7.0.tgz`.

## For JSON5, includes, or a native deployment

Use `inspect-native` when OpenClaw itself is installed. It reads the selected configuration through OpenClaw rather than pretending the offline parser knows the effective configuration:

```sh
node src/cli.mjs inspect-native --config /absolute/path/to/openclaw.json --json
# With a specific trusted installation (also the recommended npm route on Windows):
node src/cli.mjs inspect-native --config /absolute/path/to/openclaw.json --native-bin /absolute/path/to/node_modules/openclaw/openclaw.mjs --json
```

This is an **explicit read-only integration**: it invokes the installed CLI to validate the file and read the default primary and fallback settings. Provider IDs in this output are derived from selections; they are **not** a complete vendor model list or a test of credentials. Native OpenClaw resolves JSON5 and includes. The adapter returns a small projection instead of dumping the raw native result, URLs, headers or validation messages. Runtime secrets and unrelated environment variables are not forwarded. Deployment-specific settings requiring those variables may validate differently; the adapter does not search for secrets or turn validation failures into a positive result.

See the [native compatibility record](guide/native-compatibility.md) for the observed upstream behavior and its limits. Include files may change between native calls; this is not a transaction over the whole include tree. A native install is optional, not bundled. When passing the official JS entry, the Node interpreter must also meet that upstream release’s requirements (for 2026.12.8: Node >=24.16 and <25, or >=26.1). Only select an executable/entry point and configuration you trust. Scripts and profiles belonging to another user are not an inspection sandbox. `inspect-native` never invokes `models status --probe`, a Gateway, a fallback test, or a write command. To test this path end-to-end on synthetic data, set `CLAWTOOLS_OPENCLAW_BIN` to the native entry and run `npm run smoke:native`.

## Are two machines really using the same defaults?

`compare` checks **declared inventory**. It can report no change when both profiles name the same models but try the fallbacks in a different order. In 0.4, `compare-native` asks the installed OpenClaw to resolve each profile, including JSON5 and nested includes. It compares the default primary **and the entire ordered fallback sequence**, retaining repeated entries. It does not compare alias expansions, credentials, provider catalogs, policies, per-agent overrides or running sessions.

```sh
# Two trusted files on one machine; use --native-bin for a specific OpenClaw.
clawtools compare-native --config baseline.json5 --against candidate.json5 --json

# Different machines? Generate an ID on A. Copy that one line, not its config.
clawtools inspect-native --config baseline.json5 --digest
# On B, set BASELINE to that line. This mode returns no paths or model names.
clawtools compare-native --config candidate.json5 --against-digest "$BASELINE" --check --json
```

By default both match and difference exit 0. Add `--check` for automation: **0** match, **4** difference, **1/2/3** error, usage or conflict. A difference is a successful measurement: read the report on stdout, not stderr. If either profile fails validation no partial comparison is emitted. Both selected root files are rechecked across the pair of reads; close editors because includes are not locked.

The portable ID is `ocsel-v1:` followed by lowercase SHA-256 over UTF-8 `JSON.stringify(["clawtools.selection.v1", primary, fallbacks])`, where an unset primary is `null` and missing fallbacks are `[]`. No file bytes, timestamps, directories, native versions or other fields are part of the digest. This is **not** authentication or encryption: someone can guess likely model combinations. Keep it within your team.

## Command contract

| Command | Result | Writes |
| --- | --- | --- |
| `audit-sessions --model PROVIDER/MODEL [--check]` | Piped display-model comparison, override markers and missing coverage by row | None |
| `inspect [--config FILE]` | Primary model, declared provider/model IDs, path and fingerprint | None |
| `inspect-native --config FILE [--native-bin PATH]` | Native validation and selected defaults, including JSON5/includes | No config changes |
| `inspect-native --config FILE --digest` | Portable default-selection ID only; no path or model names | None |
| `compare-native --config A --against B [--check]` | Resolved primary and ordered fallback differences | None |
| `compare-native --config B --against-digest ID [--check]` | Match status and IDs only | None |
| `compare --config A --against B` | Differences between two local inventories; not an arbitrary file diff | None |
| `plan --config FILE --model PROVIDER/ID [--out NEW_FILE]` | From/to, path and fingerprint; fails on undeclared target or unrecognized policy | Optional new plan file; never overwrites an existing one |
| `apply --config FILE --plan PLAN` | Revalidates the target and snapshot, then changes only the primary model | One explicitly named configuration, if different |

Add `--json` for a `clawtools.v1` record. Success uses stdout; failure uses stderr. Exit `0` success, `1` failure, `2` usage, `3` conflict, `4` difference with `--check`, `5` inconclusive session audit with `--check`. `clawtools help --json` describes the interface. Only `inspect` has a default config lookup: `OPENCLAW_CONFIG_PATH`, then `OPENCLAW_STATE_DIR/openclaw.json`, then the selected `OPENCLAW_PROFILE` under `OPENCLAW_HOME` or the normal home (default `~/.openclaw/openclaw.json`). If your setup uses a custom native launcher, use `openclaw config file` and pass the reported path explicitly.

## Where it fits

- **Local declarations, not the live catalog.** An ID in the file does not prove installed model availability, working credentials, connectivity or effective runtime policy. Use [OpenClaw model configuration](https://docs.openclaw.ai/gateway/config-agents/models) and the native CLI when you need the resolved catalog or live validation.
- **Plain, strict JSON only.** OpenClaw also supports JSON5 and `$include`. Input limits: 8 MiB, depth 128 and 250,000 syntax nodes. The offline write path refuses unsupported syntax rather than risk losing comments, external file boundaries or precedence. Use [native configuration commands](https://docs.openclaw.ai/cli/config) there. Unsupported files are not rewritten. Changes preserve other bytes, including formatting and fallbacks.
- **Writes require a Linux, caller-owned `0600` single-link file, owner-controlled parent, trusted non-symlink ancestors and a recognized local POSIX filesystem** (ext family, btrfs, XFS, tmpfs/ramfs, overlayfs or F2FS). On macOS, Windows, network filesystems or systems requiring special ACL/xattr/SELinux preservation, use native OpenClaw for writes. Inspection, comparison and planning are independent of write support. Do not chmod production files just to make a check pass: a custom ACL or shared ownership may be intentional.
- **Read-only and Nix modes stay read-only.** `OPENCLAW_CONFIG_READONLY=1` or `OPENCLAW_NIX_MODE=1` prevents changed writes. Inspection, preview and exact no-ops remain available.
- **Conflict detection is not a transaction with other applications.** ClawTools serializes its own writers and rechecks the snapshot before replacement. Close other configuration editors while applying; no portable POSIX primitive coordinates independent writers. A crash may leave a lock: inspect the owner before considering recovery. `directorySynced: false` means the rename succeeded but crash durability of its directory entry was not confirmed. Reinspect before retrying.
- Plans may contain model names, file paths, and fingerprints. Keep them local. They do not contain provider credentials or the raw config. Do not post production diagnostic files in public issues.

## Reproduce the checks

```sh
npm ci --offline --ignore-scripts
npm run check
```

A green GitHub Actions run also provides a `clawtools-npm-tarball` artifact with a tarball and SHA256SUMS. From its extracted directory, run `sha256sum -c SHA256SUMS` (or `shasum -a 256 -c SHA256SUMS` on macOS) and `npm install --global --ignore-scripts ./clawtools-0.7.0.tgz`. No npm registry publication is implied.

The package smoke check builds the tarball, installs that tarball into a fresh consumer and runs its generated `clawtools` executable on synthetic data. Local unit/CLI tests use no accounts. A green build is not a provider connectivity test.

The former TypeScript/TUI prototype is preserved under `legacy/v0.1/` for reference. Its installer, cloud catalog, provider probes and maintenance scripts are not part of this package. See [ROADMAP](ROADMAP.md) and [SECURITY](SECURITY.md).
