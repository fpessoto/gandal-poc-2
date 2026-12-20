# Vendored Langfuse Cursor observability plugin

This directory contains the official bundled runtime of
[`@langfuse/cursor-observability-plugin@0.1.0`](https://github.com/langfuse/cursor-observability-plugin)
from commit `f82af7f9e176c120382d3c9d7b1b9153b159bcf7`.

The package is documented for `npm install -g @langfuse/cursor-observability-plugin`,
but it is not published on the public npm registry. The committed `dist/` bundle
already includes the Langfuse and OpenTelemetry runtime, so this vendored
`package.json` keeps the `langfuse-cursor-hook` binary and drops install-time
dependencies.

Do not edit the bundled files by hand. To refresh the vendor copy, replace
`dist/`, `templates/`, and `LICENSE` from a newer upstream commit.
