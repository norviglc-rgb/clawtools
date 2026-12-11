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

## Next product questions

1. Native-compatible read-only inspection of JSON5 and included files without ever leaking raw provider settings.
2. A native OpenClaw validation adapter that separates declared, allowed and actually available models.
3. Read-only profile comparison and a reusable interchange format, with independently reproducible tests first.

These are prospective features, not implemented capabilities or release promises.
