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
