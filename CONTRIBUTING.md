# Contributing

Use Node.js 20+ and an isolated synthetic OpenClaw fixture. `npm ci --offline --ignore-scripts && npm run check` is the local acceptance command. Submit a focused patch with the issue it reproduces, a failing-before/passing-after test, and any changed public CLI behavior. Run the packed-binary smoke test when changing packaging or the entry point. Do not include personal configuration, credentials, service URLs, or provider traces.
