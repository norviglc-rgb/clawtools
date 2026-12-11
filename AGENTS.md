# Development notes

The supported CLI is in `src/`. Add tests under `test/`; use only synthetic fixtures from private temporary directories. Run `npm run check` before submitting. Keep the result protocol stable, print no arbitrary config values, and document unsupported cases explicitly. `legacy/v0.1` is a historical snapshot, not a dependency or an installation route.
