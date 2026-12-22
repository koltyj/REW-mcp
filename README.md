<div align="center">

# REW MCP Server

**Measure your room, compare speaker positions and keep a record of what changed.**

[![GitHub release](https://img.shields.io/github/v/release/koltyj/REW-mcp?style=flat-square&label=GitHub)](https://github.com/koltyj/REW-mcp/releases/latest)
[![npm version](https://img.shields.io/npm/v/rew-mcp.svg?style=flat-square)](https://www.npmjs.com/package/rew-mcp)
[![CI](https://img.shields.io/github/actions/workflow/status/koltyj/REW-mcp/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/koltyj/REW-mcp/actions/workflows/ci.yml)
[![Offline tests](https://img.shields.io/badge/offline_tests-1048_passing-brightgreen?style=flat-square)](https://github.com/koltyj/REW-mcp/releases/tag/v2.0.0)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

Connect [Room EQ Wizard](https://www.roomeqwizard.com) to an [MCP](https://modelcontextprotocol.io) client such as Codex, Claude or Cursor. Analyze exports offline or control a running REW instance.

[Get started](#getting-started) · [Upgrade from 1.0](#upgrading-from-10) · [Tools](#tools) · [Claude Code plugin](#claude-code-plugin) · [Docs](#documentation) · [Contribute](#contributing)

</div>

## What changed in 2.0

- **Verify each speaker.** Before a sweep, the server checks the selected Java output in REW. It checks for one new measurement before moving to the next speaker.
- **Compare placements.** Compare up to ten captures on the frequencies they share. The report flags gaps and leaves bands unscored when there is too little evidence.
- **Resume a session.** Save the original export, mic position, speaker and layout with each capture. Identical names stay separate across restarts.
- **Control playback.** Calibration checks the meter and requests Stop if a reading fails. An unconfirmed stop is reported so you can mute the output or stop playback in REW.

[Release notes](https://github.com/koltyj/REW-mcp/releases/tag/v2.0.0) · [27 tools](#tools) · [4 prompts and 3 resource templates](#prompts--resources)

## Upgrading from 1.0

Tool names now use underscores. Change `rew.api_connect` to `rew_api_connect` and update any tool allowlists. Refresh the tool list in your MCP client. Use `measurement_id` from a saved capture for analysis. The original REW UUID still identifies the live source.

The server now keeps captures, original text exports and session metadata on disk. See [archive settings](docs/resources.md) before collecting measurements on a shared computer.

## Getting Started

### Install version 2.0.0

We recommend Node.js 22 or later. The following command installs the tested GitHub release, including the terminal display and Claude Code plugin.

```bash
npm install --global https://github.com/koltyj/REW-mcp/releases/download/v2.0.0/rew-mcp-2.0.0.tgz
```

Set the command for a local stdio server to `rew-mcp`. For a client that uses `mcpServers`, add this entry to its configuration.

```json
{
  "mcpServers": {
    "rew-mcp": {
      "command": "rew-mcp",
      "args": []
    }
  }
}
```

For Codex or Claude Code, run the command for your client.

| Client | Register the local server |
| --- | --- |
| Codex | `codex mcp add rew-mcp -- rew-mcp` |
| Claude Code | `claude mcp add rew-mcp -- rew-mcp` |

### Compare two layouts

Start with two REW text exports from the same speaker and mic position. You can do this with REW closed. Give your MCP client both files and ask it to compare them.

> Compare the left speaker before and after I moved it 15 cm. Show me which peaks and dips changed from 40 to 200 Hz. Mark any bands we cannot compare.

The client can call `rew_ingest_measurement` for each file and pass both returned capture IDs to `rew_compare_measurements`. Use the same frequency spacing for both exports. Repeat a measurement at the original position to see how much readings vary before attributing a change to the move.

### Connect to live REW

Enable the API in **REW → Preferences → API** and note the port. Ask your client to list the open measurements with `rew_api_list_measurements` and `{"connection": {}}` for the default local port. This first check plays no sound.

Automated sweeps require REW Pro and an identifiable Java output. Verify the physical routing and monitor level before playback. If you measure manually, use `rew_api_get_measurement` with the UUID from REW to save a capture.

---

## Tools

### Offline Analysis

| Tool | What it does |
|------|-------------|
| `rew_analyze_room` | Full-room analysis with prioritized, fixability-ranked recommendations |
| `rew_analyze_room_modes` | Detect peaks, nulls, and correlate with theoretical room modes |
| `rew_analyze_decay` | RT60, EDT, and ringing analysis (ISO 3382) |
| `rew_analyze_impulse` | Early reflection detection and path estimation |
| `rew_compare_measurements` | Before/after, L/R symmetry, multi-position comparison |
| `rew_compare_to_target` | Score response against flat, Harman, REW room, or custom curves |
| `rew_interpret_with_glm_context` | What GLM can fix vs what requires physical changes |
| `rew_average_measurements` | Spatial averaging (RMS, vector, hybrid methods) |
| `rew_optimize_room` | One-at-a-time placement optimization with validation |
| `rew_ingest_measurement` | Parse REW text exports for offline analysis |

### REW API Control

Pass `connection: {}` to an API tool to use local REW on port 4735 for one call. Pass `connection: { host, port, timeout_ms }` to override those defaults. You can still call `rew_api_connect` to keep a default connection for this stdio process.

The local archive defaults to `~/.rew-mcp`. Set `REW_MCP_DATA_DIR` to choose a private archive directory. Use the returned `measurement_id` for analysis and the source UUID for requests to REW. Give captures a `project_id` to keep comparisons within one studio. [Resources](docs/resources.md) lists the stored metadata and originals.

One server process runs one REW operation at a time. Use one controller per REW instance. A sweep requires a named, verifiable Java output and a unique new measurement. An ambiguous result halts the sequence. Before playback, verify speaker wiring, microphone calibration and monitor gain. Stop the generator directly in REW if a stop request fails or the server loses contact.

| Tool | What it does |
|------|-------------|
| `rew_api_connect` | Connect to REW's REST API |
| `rew_api_audio` | Configure input/output devices and sample rate |
| `rew_api_check_levels` | Verify mic gain (clipping/optimal/low zone feedback) |
| `rew_api_calibrate_spl` | Semi-automated SPL calibration to target level |
| `rew_api_measure` | Trigger sweeps, SPL readings, or configure measurement |
| `rew_api_measure_workflow` | Orchestrated setup + level check + calibration + measurement |
| `rew_api_measurement_session` | Resume a saved L/R/Sub sequence by session ID |
| `rew_api_generator` | Signal generator: pink noise, sweeps, tones |
| `rew_api_spl_meter` | Live SPL metering with A/C/Z weighting and Slow/Fast filters |
| `rew_api_rta` | Real-time analyzer control and capture |
| `rew_api_list_measurements` | List loaded measurements |
| `rew_api_get_measurement` | Fetch measurement data by UUID |
| `rew_api_import` | Import measurement files into REW |
| `rew_api_measurement_commands` | Execute per-measurement REW commands |
| `rew_api_measurement_eq` | Manage per-measurement EQ, filters, and targets |
| `rew_api_eq` | Global EQ defaults, house curves |
| `rew_api_groups` | Measurement group management |

### Prompts & Resources

<details>
<summary><strong>MCP Prompts</strong></summary>

| Prompt | Description |
|--------|-------------|
| `rew_calibration_full` | Complete end-to-end calibration workflow |
| `rew_gain_staging` | Standalone mic gain and level calibration |
| `rew_measurement_workflow` | Session-aware L/R/Sub measurement sequence |
| `rew_optimization_workflow` | Iterative placement optimization loop |

</details>

<details>
<summary><strong>MCP Resources</strong></summary>

| URI Template | Description |
|--------------|-------------|
| `session://{session_id}` | Session state, step, and captured measurements |
| `measurement://{measurement_id}` | Stored frequency response data and metadata |
| `history://{session_id}` | Measurement history and summaries |

</details>

---

## Claude Code Plugin

The bundled plugin adds guided measurement and analysis commands to Claude Code. After the global install above, load it with the following command.

```bash
claude --plugin-dir "$(npm root -g)/rew-mcp/plugin"
```

### Commands

| Command | Description |
|---------|-------------|
| `/rew:calibrate` | Check levels, measure the mains and sub, then compare adjustments |
| `/rew:analyze` | Analyze measurements with prioritized recommendations |
| `/rew:optimize` | Iterative placement optimization cycle |
| `/rew:status` | Session state and next recommended step |

### Skills & Automation

| Component | What it provides |
|-----------|-----------------|
| **room-acoustics** skill | Room modes, SBIR, treatment, GLM knowledge, target curves |
| **rew-workflows** skill | Tool chaining patterns, workflow sequencing, best practices |
| **measurement-reviewer** agent | Proactive data quality review after measurements |
| **workflow-enforcement** hook | Soft-warns when tools are called out of recommended order |

See [`plugin/README.md`](plugin/README.md) for full details.

---

## Documentation

| Document | Description |
|----------|-------------|
| [Architecture](docs/architecture.md) | System design and data flow |
| [GLM Context](docs/glm-context.md) | How Genelec GLM works and its limitations |
| [Analysis Rules](docs/analysis-rules.md) | Detection algorithms and thresholds |
| [File Formats](docs/file-formats.md) | REW export format specifications |
| [Resources](docs/resources.md) | MCP resource URIs and payload shapes |
| [Examples](docs/examples.md) | End-to-end measurement and analysis workflows |

---

## Development

```bash
npm install          # Install dependencies
npm run build        # Build TypeScript
npm test             # Run tests
npm run test:coverage # With coverage report
npm run lint         # ESLint
npm run dev          # Watch mode
```

## Contributing

Contributions welcome. See [Contributing Guide](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md).

```bash
git checkout -b feature/your-feature
npm test
git commit -m 'feat: add your feature'
git push origin feature/your-feature
# Open a Pull Request
```

## License

[MIT](LICENSE) © Kolton Jacobs

---

<div align="center">

**[Changelog](CHANGELOG.md)** · **[Report Bug](https://github.com/koltyj/rew-mcp/issues)** · **[Request Feature](https://github.com/koltyj/rew-mcp/issues)**

</div>
