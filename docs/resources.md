# MCP Resources

This document describes the MCP resources exposed by `rew-mcp`.

## Overview

The server exposes two kinds of resources:

- Dynamic resources returned by `resources/list` for active sessions and stored measurements.
- Resource templates returned by `resources/templates/list` for all supported URI schemes.

All resources are read-only and return JSON payloads.

## Reopening captures

Use the `measurement_id` from a tool result or the URI from `resources/list`. Both work after a restart with the same [data directory](architecture.md). Each import or stored API fetch gets a new ID. REW may reuse a source UUID when the same measurement is loaded twice. The server checks for ambiguous source IDs before it stores an API result.

`rew_ingest_measurement` saves the complete input text locally. `rew_api_get_measurement` saves the requested response, including its smoothing setting, and the impulse response when requested. Set `store_measurement` to `false` for an API read without a local copy. Any client using the same data directory can read its stored measurements.

## Dynamic Resources

When sessions or stored measurements exist, `resources/list` returns entries such as:

```json
{
  "resources": [
    {
      "uri": "session://9d3a0c7f-64b2-43fb-a4c0-1618cf6d4c03",
      "name": "Session 9d3a0c7f",
      "description": "Measurement session created at 2026-03-15T14:20:11.019Z, step: measuring_left",
      "mimeType": "application/json"
    },
    {
      "uri": "measurement://l_baseline_29d168c7-db79-4557-a386-00db628de8c1",
      "name": "Measurement l_baseline_29d168c7-db79-4557-a386-00db628de8c1",
      "description": "studio / desk / L / baseline / mlp / frequency_response / 2026-03-15T14:21:55.011Z",
      "mimeType": "application/json"
    }
  ]
}
```

## Resource Templates

The server advertises these templates:

| URI Template | Purpose |
|--------------|---------|
| `session://{session_id}` | Session state and measurement progress |
| `measurement://{measurement_id}` | Stored measurement data and metadata |
| `history://{session_id}` | Measurement history and summaries for a session |

## Resource Payloads

### `session://{session_id}`

Returns session progress without embedding full frequency-response arrays.

```json
{
  "session_id": "9d3a0c7f-64b2-43fb-a4c0-1618cf6d4c03",
  "created_at": 1742048411019,
  "sequence_step": "measuring_left",
  "measurements": [
    {
      "measurement_id": "l_baseline_29d168c7-db79-4557-a386-00db628de8c1",
      "uuid": "8f43a5d4-4be2-45fd-a9b6-34fbcda52828",
      "name": "Left speaker",
      "channel": "left",
      "timestamp": 1742048455011
    }
  ],
  "target_spl": 85,
  "notes": "Main listening position"
}
```

### `measurement://{measurement_id}`

Returns stored frequency-response data and metadata for a measurement created through `rew_ingest_measurement` or related workflows.

```json
{
  "id": "l_baseline_29d168c7-db79-4557-a386-00db628de8c1",
  "metadata": {
    "speaker_id": "L",
    "condition": "baseline",
    "project_id": "studio",
    "layout_id": "desk",
    "room_revision": "B",
    "mic_position_id": "mlp",
    "mic_pose": { "x_m": 1, "y_m": 2, "z_m": 1.2, "yaw_deg": 90 }
  },
  "frequency_response": {
    "frequencies_hz": [20, 25, 31.5],
    "spl_db": [73.1, 74.8, 76.2],
    "phase_degrees": [0, -8.4, -15.2]
  },
  "timestamp": "2026-03-15T14:21:55.011Z"
}
```

### `history://{session_id}`

Returns measurement history for active and stopped sessions. Each entry links to a saved capture by `measurement_id`. The source REW UUID appears separately as `measurement_uuid`. The summary contains the peak SPL, frequency range and peak-to-peak spread in the 20 to 200 Hz band when available. An entry without an exact capture link has an empty summary.

## Reading a Resource

Example request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "resources/read",
  "params": {
    "uri": "measurement://l_baseline_29d168c7-db79-4557-a386-00db628de8c1"
  }
}
```

## Error Behavior

- Invalid URI format returns an error.
- Unknown schemes return an error.
- Missing sessions or measurements return a not-found error from the resource handler.

## Notes

- Resources are read-only; use tools such as `rew_ingest_measurement`, `rew_api_get_measurement`, or `rew_api_measurement_session` to create data.
- Measurements appear in `resources/list` after they have been stored by the server.
