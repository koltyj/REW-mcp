# Architecture

## Overview

`rew-mcp` is a stdio-based Model Context Protocol server for Room EQ Wizard workflows. The server exposes REW measurement and analysis capabilities as MCP tools, prompts, and resources so an MCP client can guide a user through calibration, measurement, interpretation, and optimization.

## Runtime Flow

1. `src/index.ts` creates the MCP server and registers tools, prompts, and resources.
2. `src/api/rew-client.ts` talks to the local REW HTTP API on `localhost:4735`.
3. Tool handlers in `src/tools/` validate input, call REW or internal analysis modules, and return structured results.
4. Domain logic in `src/analysis/`, `src/interpretation/`, and `src/optimization/` converts raw measurements into findings and recommendations.
5. Session and measurement state is tracked in `src/session/`, `src/store/`, and `src/resources/` so MCP clients can continue multi-step workflows.

## Module Layout

### `src/api/`

HTTP client, schemas, and REW-specific request and response validation.

### `src/tools/`

MCP tool registrations and handlers for measurement control, data ingestion, acoustic analysis, and optimization workflows.

### `src/analysis/`

Signal-processing and acoustics algorithms for averaging, decay, peaks and nulls, room modes, reflections, sub integration, and target comparisons.

### `src/interpretation/`

Plain-language interpretation and prioritization layers that convert raw metrics into user-facing guidance.

### `src/optimization/`

Recommendation generation, validation logic, and success criteria for iterative room and speaker-placement changes.

### `src/prompts/`

Reusable MCP prompts for common workflows such as gain staging, measurement sessions, and optimization loops.

### `src/resources/`

MCP resources that expose session state, measurement payloads and history over URI-based access.

### `src/session/` and `src/store/`

The server saves captures and sessions under `~/.rew-mcp`. Set `REW_MCP_DATA_DIR` to a private directory to keep a separate archive. Restart with the same directory to reuse saved measurement IDs.

Each `captures/<measurement_id>/` directory holds a small `manifest.json` for listing captures and `measurement.json` with the response arrays, metadata and statistics. Text imports also retain the exact input in `original.txt`. The server writes a temporary directory first and publishes it in one rename. A second capture gets its own ID even when the title and REW UUID match.

The server saves session progress in `sessions/<session_id>.json`. Stopping a session removes it from the active list and keeps its [history](resources.md). A restart restores saved data. Live API operations still require a connection to REW.

## External Dependencies

- Node.js 18+
- Room EQ Wizard with the REW API enabled
- `@modelcontextprotocol/sdk` for MCP transport and server APIs
- `zod` for runtime validation

## Release Model

- Source is authored in TypeScript under `src/`
- `npm run build` compiles output to `dist/`
- `npm publish` ships the compiled server plus project documentation and governance files
