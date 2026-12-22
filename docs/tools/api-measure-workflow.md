# rew_api_measure_workflow

Complete measurement workflow orchestration for automated testing.

## Description

This tool provides end-to-end measurement workflow automation. It handles:
- Device discovery and configuration
- Level checking and calibration
- Measurement execution with proper settings
- Result retrieval and verification

**Important**: Sweep measurements require a REW Pro license.

## Prerequisites

- Connected to REW API via `rew_api_connect`
- REW Pro license for automated sweep measurements

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": ["setup", "check_levels", "calibrate_level", "measure", "measure_sequence", "read_manual_measurement", "get_status"]
    },
    "baseline_measurement_ids": { "type": "array", "items": { "type": "string" } },
    "setup": {
      "type": "object",
      "properties": {
        "input_device": { "type": "string" },
        "output_device": { "type": "string" },
        "sample_rate": { "type": "number" },
        "use_blocking": { "type": "boolean", "default": true }
      }
    },
    "measurement": {
      "type": "object",
      "properties": {
        "name": { "type": "string" },
        "level_dbfs": { "type": "number", "minimum": -60, "maximum": -12 },
        "start_freq_hz": { "type": "number", "default": 20 },
        "end_freq_hz": { "type": "number", "default": 20000 },
        "target_spl_db": { "type": "number", "minimum": 60, "maximum": 80 },
        "output_channel": { "type": "string", "enum": ["left", "right", "both", "sub"] }
      }
    },
    "sequence": {
      "type": "object",
      "properties": {
        "measurements": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": { "type": "string" },
              "output_channel": { "type": "string" },
              "notes": { "type": "string" }
            }
          }
        },
        "delay_between_ms": { "type": "number", "default": 2000 }
      }
    }
  },
  "required": ["action"]
}
```

## Actions

### get_status
Get current workflow status including device configuration, measurement count, and calibration status.

### setup
Configure audio devices for measurement. Auto-detects measurement microphones if not specified.

### check_levels
Verify signal chain levels before measurement. Generates pink noise and checks for clipping.

### calibrate_level
Adjust pink noise to the target SPL using a running, calibrated REW SPL meter (meter 1). Confirm output routing and turn down your physical monitor gain first; a dBFS cap is not an acoustic safety guarantee. The routine starts at -30 dBFS or quieter. Each increase is at most 3 dB and the ceiling is -20 dBFS. The workflow requests Stop after eight seconds at most. It verifies the generator level and a final meter reading within 2 dB of the target; a missing or out-of-tolerance reading is not success. It attempts Stop on exit, including failures. If REW does not acknowledge Stop, stop playback or mute the output yourself.

### measure
Select a named Java output with `measurement.output_channel`. If omitted, the current output must be recognizable. The server reads the route back before the sweep and verifies one new UUID after a completed command. It rejects a level above the current measurement setting. It restores the prior route after a confirmed stop or completion. Verify that the physical speakers match the labels in REW.

### measure_sequence
The default sequence measures left and then right. Custom sequences require an output per step or an explicit shared output. A failed step stops the sequence and returns the confirmed captures so far.

### read_manual_measurement
A sweep rejected for lack of a Pro licence returns `data.baseline_measurement_ids` in the tool error. Keep the same REW session open and manually run exactly one sweep, then pass the returned baseline unchanged with `action: "read_manual_measurement"`. This action only reads the measurement list; it never starts a sweep. If there are zero or multiple new IDs, it cannot verify which measurement is yours. Use the measurement list and select the exact UUID instead of guessing or rerunning the automated request. Verify the channel and measurement settings in REW; the ID comparison does not verify either.

## Complete Workflow Example

```javascript
// 1. Connect to REW API
await rew_api_connect({ port: 4735 });

// 2. Check current status
await rew_api_measure_workflow({ action: "get_status" });

// 3. Setup devices (auto-detect or specify)
await rew_api_measure_workflow({
  action: "setup",
  setup: {
    input_device: "UMIK-1",
    output_device: "Universal Audio Thunderbolt",
    sample_rate: 48000
  }
});

// 4. Check levels before measuring
await rew_api_measure_workflow({
  action: "check_levels",
  measurement: { output_channel: "left" }
});

// 5. Execute measurement
await rew_api_measure_workflow({
  action: "measure",
  measurement: {
    name: "Left Speaker - Listening Position",
    output_channel: "left",
    start_freq_hz: 20,
    end_freq_hz: 20000
  }
});

// 6. Or execute a sequence
await rew_api_measure_workflow({
  action: "measure_sequence",
  measurement: { output_channel: "left" },
  sequence: {
    measurements: [
      { name: "Left", output_channel: "left" },
      { name: "Right", output_channel: "right" }
    ],
    delay_between_ms: 3000
  }
});
```

## Output Examples

### get_status
```json
{
  "action": "get_status",
  "success": true,
  "message": "Ready for measurements (2 existing)",
  "status": {
    "connected": true,
    "audio_ready": true,
    "input_device": "UMIK-1",
    "output_device": "Universal Audio Thunderbolt",
    "sample_rate": 48000,
    "blocking_mode": true,
    "current_level_dbfs": -12,
    "measurement_count": 2,
    "pro_features": false,
    "mic_calibrated": true,
    "cal_sensitivity_db": -18.5
  }
}
```

### measure
```json
{
  "action": "measure",
  "success": true,
  "message": "Measurement completed in 5234ms",
  "measurements": [{
    "success": true,
    "uuid": "abc123-def456",
    "name": "Left Speaker",
    "duration_ms": 5234
  }]
}
```

### measure_sequence
```json
{
  "action": "measure_sequence",
  "success": true,
  "message": "Completed 2/2 measurements",
  "measurements": [
    { "success": true, "uuid": "abc123", "name": "Left Speaker", "duration_ms": 5100 },
    { "success": true, "uuid": "def456", "name": "Right Speaker", "duration_ms": 5200 }
  ]
}
```

## Warnings and Diagnostics

The tool provides warnings for common issues:
- No microphone calibration file loaded
- Blocking mode disabled
- Level too high (clipping risk)
- Level too low (poor SNR)
- PRO license required for measurements

## Related Tools

- `rew_api_connect` - Connect to REW API
- `rew_api_audio` - Manual audio device configuration
- `rew_api_generator` - Signal generator control
- `rew_api_spl_meter` - SPL monitoring
- `rew_api_get_measurement` - Retrieve measurement data after capture
