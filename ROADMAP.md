# From prototype to an inspectable OpenClaw workbench

## Track 1 — local model changes

The previous prototype contains useful experiments, but a user cannot establish that a provider is usable from a name in a preset. Rather than claiming installation, authentication, or availability, this track makes a single real management workflow verifiable:

1. Inventory the model references actually declared in an explicitly selected local configuration. Do not display API keys, URLs, headers, or arbitrary values.
2. Preview the primary-model change without touching any file. Preserve fallbacks and unrelated configuration.
3. Apply the reviewed change only to the selected file and only while the reviewed state still matches. Expose conflicts as machine-readable results.
4. Run a local demonstration, process-level contract tests, and packed-binary tests without accounts, installed providers, or model requests.

The legacy TypeScript/TUI prototype is retained for reference. The npm tarball ships only the new supported workbench. No credential migration or cloud calls are part of adopting it.

## Evidence

A source commit is not evidence of a passing test. Each milestone will link to reproducible commands and distinguish local checks from platforms that only CI has exercised.

## Native profiles

- 0.3: Read-only validation and projection of JSON5 and included profiles via an installed OpenClaw. See the [compatibility record](guide/native-compatibility.md).
- 0.4: Compare the authored primary and ordered fallbacks after native resolution. Check two machines using a portable selection digest without sharing source files. Run `node --test test/compare-native.test.mjs` and, with the native CLI configured, `npm run smoke:native` to reproduce the checks.

## Next product questions

How can users distinguish explicitly declared models, effective policy and actual provider availability? These are separate questions. Neither an inventory nor a matching selection digest is evidence that a runtime can invoke a provider.

## Why check session lists?

**Decision, 2026-12-12:** test a narrow post-switch check for operators managing many conversations. Instead of extending configuration editing or adding a dashboard, ask: *Which listed sessions still differ from the model I intended for this agent, and which have separate override markers?* This is a user-problem hypothesis, not evidence of product adoption, market size or willingness to pay.

### Evidence and competing explanations

We screened the newest upstream GitHub issues by four title queries: `repo:openclaw/openclaw is:issue created:2026-11-15..2026-12-11 "<word>" in:title`, sorted by creation date descending, capped at 20 each. [model](https://github.com/openclaw/openclaw/issues?q=is%3Aissue+created%3A2026-11-15..2026-12-11+model+in%3Atitle+sort%3Acreated-desc) 20, config 20, cost 13, provider 20: 73 rows, **71 distinct issue IDs** (two IDs overlap). We then read relevant issue bodies and closing notes, including older reports beyond this sample. This is a purposive English-language screen, not a frequency ranking. It excludes many non-GitHub users; closed tickets are historical signals, not claims of current defects.

- [#141540](https://github.com/openclaw/openclaw/issues/141540) reported eight existing conversations continuing on an old provider after a default change. Closed for inactivity. Treat the cost report as unverified, but note the operator discovered the mismatch by checking the list.
- [#218191, reporter's correction](https://github.com/openclaw/openclaw/issues/218191#issuecomment-7611019903): remembered picks on fresh drafts were intentional. The [native setting](https://docs.openclaw.ai/gateway/config-gateway) can address that case; a separate configuration UI would duplicate it. The setting does not migrate existing chats.
- [#86597](https://github.com/openclaw/openclaw/issues/86597) documents historical picker/override disagreement. [#210338](https://github.com/openclaw/openclaw/issues/210338) reports that the channel mapping can differ from session-list metadata. This is **counterevidence** against using a model label as a billing meter or automatically rewriting anything.
- [#213505](https://github.com/openclaw/openclaw/issues/213505) and [#214481](https://github.com/openclaw/openclaw/issues/214481) point to currency and coverage pitfalls in other cost-accounting paths. A cost dashboard needs evidence beyond a session list.

### Why this slice, not a broader product?

| Alternative | Where it helps | Decision |
| --- | --- | --- |
| [OpenClaw model status](https://docs.openclaw.ai/cli/models) and [sessions](https://docs.openclaw.ai/cli/sessions) | Configured routes, single-chat review, list exports | Keep these as the source. Add a batch check against an explicit expectation without leaking session keys. |
| [ClawPanel](https://github.com/zhaoxinyi02/ClawPanel/blob/main/README_EN.md) | Managing models and agents in a UI | Don't duplicate a control plane to answer a post-change question. |
| [OpenClaw Token Usage](https://github.com/jasonacox-sam/openclaw-token-usage) | Usage trends and estimated costs using session logs | Prefer usage data for billing investigations. A bounded, transcript-free filter serves a different job. |
| Manual review or a custom JSON query | Adequate for a few chats | For repeat checks, differentiate a valid match from a partial export, missing metadata, and an intentional override. |

### What would change the decision?

0.5 delivers a testable CLI, not proof of demand. Compare manual review against the CLI on 20+ deliberately mixed sessions; measure time to locate discrepancies, incorrect flags and missed rows. In independent operator trials, look for fewer missed discrepancies and repeat use after a second switch. If operators instead need invoice-grade attribution, assess consented per-turn usage provenance separately; do not infer it from this report. If the native tool provides equivalent batch checking, prefer integration over maintaining a duplicate. No telemetry is collected.

Reproduce the functional test: `node --test test/audit-sessions.test.mjs`, `npm run check`, then `npm run smoke:native` with the pinned local CLI. The latter seeds four **synthetic** rows via the OpenClaw SDK in an isolated temporary store. Two display the expected model, two differ and one has an override. One matching row has no stored model, illustrating why a match cannot certify actual use.

### Bounded workflow integration

0.6 exposes this check as a deterministic session-review harness. The execution adapter owns the CLI and an abort signal. A partial first page triggers one complete read; missing evidence, wrong scope, or source failure never become a pass. The three result actions need no model to interpret them. No automatic reset, policy change or billing conclusion follows. Run `node --test test/session-harness.test.mjs` for the state transitions.

### When selection and display disagree

[OpenClaw issue 76772](https://github.com/openclaw/openclaw/issues/76772) describes a cached displayed model different from the stored selection. [Issue 60270](https://github.com/openclaw/openclaw/issues/60270) also illustrates why a declared choice cannot establish what a turn used. These reports motivate a check, not a claim about current upstream versions or how often this occurs. When the export actually includes distinct complete provider/model pairs, keep the row positions and ask the end user to inspect the affected chat. Never fetch a transcript, change a session, infer billed usage, or infer missing fields to resolve the discrepancy.
