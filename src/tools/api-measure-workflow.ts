/**
 * Tool: rew_api_measure_workflow
 * 
 * Comprehensive measurement workflow orchestration.
 * Handles device setup, level calibration, measurement execution, and result retrieval.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import type { REWApiClient } from '../api/rew-client.js';
import { currentPlayback, startPlayback, stopPlayback, unconfirmedStop } from './playback.js';
import { tuiEventBus } from '../events/index.js';
import {
  captureMeasurement, delay, findNewMeasurement, outputChannel, playbackLevel,
  readLevel, requireAck, runExclusive, selectOutput, withSettings
} from './measurement-run.js';

// Input schema for workflow
export const ApiMeasureWorkflowInputSchema = z.object({
  action: z.enum([
    'setup',           // Configure devices and validate setup
    'check_levels',    // Check input/output levels
    'calibrate_level', // Auto-calibrate to target SPL
    'measure',         // Execute a measurement
    'measure_sequence', // Execute multiple measurements
    'read_manual_measurement', // Verify one new measurement without playing audio
    'get_status'       // Get current workflow status
  ]).describe('Workflow action to perform'),

  baseline_measurement_ids: z.array(z.string().min(1)).optional()
    .describe('Pass the exact baseline_measurement_ids from a manual sweep fallback; an empty array is valid'),

  // Setup options
  setup: z.object({
    input_device: z.string().optional()
      .describe('Input device name (auto-detect if not specified)'),
    output_device: z.string().optional()
      .describe('Output device name (auto-detect if not specified)'),
    sample_rate: z.number().optional()
      .describe('Sample rate in Hz (default: 48000)'),
    use_blocking: z.boolean().default(true)
      .describe('Use blocking mode for synchronous measurements')
  }).optional(),

  // Measurement options
  measurement: z.object({
    name: z.string().optional()
      .describe('Measurement name/notes'),
    level_dbfs: playbackLevel.optional()
      .describe('Output level in dBFS'),
    start_freq_hz: z.number().min(1).max(20000).optional()
      .describe('Sweep start frequency'),
    end_freq_hz: z.number().min(100).max(48000).optional()
      .describe('Sweep end frequency'),
    target_spl_db: z.number().min(60).max(80).optional()
      .describe('Target SPL for auto-calibration (e.g., 75 dB)'),
    output_channel: outputChannel.optional()
      .describe('Select and verify the REW output. If omitted, the current output must be recognisable.')
  }).optional(),

  // Sequence options (for measure_sequence)
  sequence: z.object({
    measurements: z.array(z.object({
      name: z.string(),
      output_channel: outputChannel.optional()
        .describe('Select and verify this output before the sweep.'),
      notes: z.string().optional()
    })).min(1).optional()
      .describe('List of measurements to perform'),
    delay_between_ms: z.number().int().min(0).max(60000).default(2000)
      .describe('Delay between measurements in ms')
  }).optional()
});

export type ApiMeasureWorkflowInput = z.infer<typeof ApiMeasureWorkflowInputSchema>;

export interface WorkflowStatus {
  connected: boolean;
  audio_ready: boolean;
  input_device?: string;
  output_device?: string;
  sample_rate?: number;
  blocking_mode: boolean;
  current_level_dbfs?: number;
  measurement_count: number;
  pro_features: boolean;
  mic_calibrated: boolean;
  cal_sensitivity_db?: number;
}

export interface MeasurementResult {
  success: boolean;
  uuid?: string;
  name?: string;
  duration_ms?: number;
  level_dbfs?: number;
  error?: string;
}

export interface ApiMeasureWorkflowResult {
  action: string;
  success: boolean;
  message: string;
  status?: WorkflowStatus;
  devices?: {
    input_devices: string[];
    output_devices: string[];
    recommended_input?: string;
    recommended_output?: string;
  };
  levels?: {
    input_level_db?: number;
    output_level_dbfs?: number;
    estimated_spl_db?: number;
    clipping?: boolean;
    too_low: boolean;
    recommendation?: string;
  };
  measurements?: MeasurementResult[];
  warnings?: string[];
  baseline_measurement_ids?: string[];
}

/**
 * Execute workflow tool
 */
export async function executeApiMeasureWorkflow(
  input: ApiMeasureWorkflowInput,
  signal?: AbortSignal
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  try {
    const validated = ApiMeasureWorkflowInputSchema.parse(input);
    const client = getActiveApiClient();

    if (!client) {
      return {
        status: 'error',
        error_type: 'connection_error',
        message: 'Not connected to REW API. Use rew_api_connect first.',
        suggestion: 'Call rew_api_connect to establish connection'
      };
    }

    switch (validated.action) {
      case 'get_status': {
        return await getWorkflowStatus(client);
      }

      case 'setup':
        return await runExclusive(signal, () => setupWorkflow(client, validated.setup));

      case 'check_levels':
      case 'calibrate_level':
        return await runExclusive(signal, abort => runLevelCheck(client, validated, abort));

      case 'measure':
      case 'measure_sequence':
        return await runExclusive(signal, abort => runMeasurements(client, validated, abort));

      case 'read_manual_measurement': {
        if (!validated.baseline_measurement_ids) {
          return { status: 'error', error_type: 'validation_error',
            message: 'Pass baseline_measurement_ids from the original manual sweep fallback.' };
        }
        const found = await findNewMeasurement(client, validated.baseline_measurement_ids);
        return { status: 'success', data: {
          action: validated.action, success: true, message: 'Verified one new measurement in REW.',
          measurements: [{ success: true, ...found }]
        } };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'Unexpected measurement action.'
        };
    }

  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`
      };
    }

    if (error instanceof REWApiError) {
      tuiEventBus.emit('health:api_error', {
        code: error.code,
        httpStatus: error.httpStatus,
        message: error.message,
      });

      const suggestionMap: Record<string, string> = {
        'NOT_FOUND': 'Check REW application for errors',
        'CONNECTION_REFUSED': 'Ensure REW is running with API enabled. Check Preferences → API → Start',
        'TIMEOUT': 'REW took too long to respond. Check if REW is busy or frozen',
        'INTERNAL_ERROR': 'Check REW application for errors',
        'INVALID_RESPONSE': 'Check REW application for errors'
      };

      return {
        status: 'error',
        error_type: error.code.toLowerCase(),
        message: error.message,
        suggestion: suggestionMap[error.code] || 'Check REW application for errors'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

/**
 * Get current workflow status
 */
async function getWorkflowStatus(client: REWApiClient): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const [
    measurements,
    blocking,
    inputDevice,
    outputDevice,
    sampleRate,
    level,
    inputCal
  ] = await Promise.all([
    client.listMeasurements(),
    client.getBlockingMode(),
    client.getJavaInputDevice(),
    client.getJavaOutputDevice(),
    client.getSampleRate(),
    client.getMeasureLevel(),
    client.getInputCalibration()
  ]);

  const calData = inputCal as { calDataAllInputs?: { calFilePath?: string; dBFSAt94dBSPL?: number } } | null | undefined;

  const status: WorkflowStatus = {
    connected: true,
    audio_ready: !!(inputDevice && outputDevice),
    input_device: inputDevice || undefined,
    output_device: outputDevice || undefined,
    sample_rate: sampleRate || undefined,
    blocking_mode: blocking,
    current_level_dbfs: level?.value,
    measurement_count: measurements?.length || 0,
    pro_features: false, // Will be detected on first measure attempt
    mic_calibrated: !!(calData?.calDataAllInputs?.calFilePath),
    cal_sensitivity_db: calData?.calDataAllInputs?.dBFSAt94dBSPL
  };

  tuiEventBus.emit('workflow:device_status', {
    connected: status.connected,
    input_device: status.input_device,
    output_device: status.output_device,
    sample_rate: status.sample_rate,
    blocking_mode: status.blocking_mode,
    pro_features: status.pro_features,
    mic_calibrated: status.mic_calibrated,
    measurement_count: status.measurement_count,
    current_level_dbfs: status.current_level_dbfs,
    cal_sensitivity_db: status.cal_sensitivity_db,
  });

  const warnings: string[] = [];

  if (!status.audio_ready) {
    warnings.push('Audio devices not configured');
  }
  if (!status.mic_calibrated && calData?.calDataAllInputs?.calFilePath === '') {
    warnings.push('No microphone calibration file loaded - measurements may be inaccurate');
  }
  if (!status.blocking_mode) {
    warnings.push('Blocking mode disabled - measurements may run asynchronously');
  }

  return {
    status: 'success',
    data: {
      action: 'get_status',
      success: true,
      message: status.audio_ready 
        ? `Ready for measurements (${status.measurement_count} existing)`
        : 'Setup required before measurements',
      status,
      warnings: warnings.length > 0 ? warnings : undefined
    }
  };
}

/**
 * Setup workflow - configure devices
 */
async function setupWorkflow(
  client: REWApiClient,
  options?: ApiMeasureWorkflowInput['setup']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const warnings: string[] = [];
  
  // Get available devices
  const [inputDevices, outputDevices, sampleRates] = await Promise.all([
    client.getJavaInputDevices(),
    client.getJavaOutputDevices(),
    client.getAvailableSampleRates()
  ]);

  // Find recommended devices (look for measurement mics)
  const micKeywords = ['umik', 'earthworks', 'dayton', 'minidsp', 'measurement', 'reference'];
  const recommendedInput = inputDevices.find((d: string) => 
    micKeywords.some(k => d.toLowerCase().includes(k))
  ) || inputDevices.find((d: string) => !d.toLowerCase().includes('default'));

  const recommendedOutput = outputDevices.find((d: string) => 
    !d.toLowerCase().includes('default') && !d.toLowerCase().includes('microphone')
  );

  // Apply settings
  const results: string[] = [];

  // Set input device
  const inputToSet = options?.input_device || recommendedInput;
  if (inputToSet) {
    const success = await client.setJavaInputDevice(inputToSet);
    results.push(`Input: ${success ? inputToSet : 'failed'}`);
    if (!success) warnings.push(`Failed to set input device: ${inputToSet}`);
  }

  // Set output device  
  const outputToSet = options?.output_device || recommendedOutput;
  if (outputToSet) {
    const success = await client.setJavaOutputDevice(outputToSet);
    results.push(`Output: ${success ? outputToSet : 'failed'}`);
    if (!success) warnings.push(`Failed to set output device: ${outputToSet}`);
  }

  // Set sample rate
  const rateToSet = options?.sample_rate || 48000;
  if (sampleRates.includes(rateToSet)) {
    const success = await client.setSampleRate(rateToSet);
    results.push(`Sample rate: ${success ? rateToSet : 'failed'}`);
    if (!success) warnings.push('Failed to set the sample rate');
  } else if (options?.sample_rate !== undefined) {
    warnings.push('The requested sample rate is unavailable');
  }

  if (options?.use_blocking !== false) {
    const success = await client.setBlockingMode(true);
    results.push(`Blocking mode: ${success ? 'enabled' : 'failed'}`);
    if (!success) warnings.push('Failed to enable blocking mode');
  }

  return {
    status: 'success',
    data: {
      action: 'setup',
      success: warnings.length === 0,
      message: `Setup complete: ${results.join(', ')}`,
      devices: {
        input_devices: inputDevices,
        output_devices: outputDevices,
        recommended_input: recommendedInput,
        recommended_output: recommendedOutput
      },
      warnings: warnings.length > 0 ? warnings : undefined
    }
  };
}

async function runLevelCheck(
  client: REWApiClient, input: ApiMeasureWorkflowInput, signal: AbortSignal
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const calibrate = input.action === 'calibrate_level';
  const target = input.measurement?.target_spl_db ?? 75;
  if (currentPlayback()) throw new Error('Stop active playback before testing levels.');
  const stopMessage = 'Unconfirmed Stop. ' + unconfirmedStop;
  if (!await client.executeGeneratorCommand('Stop')) throw new Error(stopMessage);
  const originalSignal = await client.getGeneratorSignal();
  if (!originalSignal) throw new Error('Cannot read the original generator signal.');
  const original = readLevel(await client.getGeneratorLevel());
  const requested = input.measurement?.level_dbfs ?? original;
  const ceiling = calibrate ? Math.min(requested, -20) : Math.min(requested, original, -12);
  let level = calibrate ? Math.min(-30, ceiling) : ceiling;
  let stopped = true;
  async function setLevel(value: number): Promise<void> {
    signal.throwIfAborted();
    requireAck(await client.setGeneratorLevel(value, 'dBFS'), 'generator level');
    const actual = readLevel(await client.getGeneratorLevel());
    requireAck(Math.abs(actual - value) < 0.1 && actual <= ceiling, 'the requested generator level');
    level = actual;
  }
  return withSettings(async restore => {
    restore(async () => {
      if (stopped) requireAck(await client.setGeneratorLevel(original, 'dBFS'), 'restoring generator level');
    });
    restore(async () => {
      if (stopped) requireAck(await client.setGeneratorSignal(originalSignal), 'restoring generator signal');
    });
    requireAck(await client.setGeneratorSignal('pinknoise') && await client.getGeneratorSignal() === 'pinknoise', 'pink noise');
    await setLevel(level);
    let lastMeterTime: number | undefined;
    if (calibrate) {
      const meter = await client.getSPLMeterLevels(1);
      lastMeterTime = meter.elapsedTime;
      if (!Number.isFinite(meter.spl)) throw new Error('Start the calibrated SPL meter in REW before calibration.');
    } else {
      restore(async () => requireAck(await client.stopInputLevelMonitoring(), 'stopping input monitoring'));
      requireAck(await client.startInputLevelMonitoring(), 'input monitoring');
    }
    const restoreRoute = await selectOutput(client, input.measurement?.output_channel);
    restore(async () => { if (stopped) await restoreRoute(); });
    signal.throwIfAborted();
    stopped = false;
    let stop: Promise<boolean> | undefined;
    const stopNow = (): void => {
      stop ??= stopPlayback(client).catch(() => false);
    };
    const timeout = setTimeout(stopNow, 8000);
    restore(async () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', stopNow);
      stopNow();
      stopped = !!await stop;
      if (!stopped) throw new Error(stopMessage);
    });
    requireAck(await startPlayback(client, signal), 'generator playback');
    signal.addEventListener('abort', stopNow, { once: true });
    for (let i = 0; i < 6; i++) {
      await delay(1000, signal);
      if (stop) throw new Error('Playback timed out.');
      if (!calibrate) {
        const levels = await client.getInputLevels();
        if (levels?.unit !== 'dBFS' || !levels.rms_levels.length ||
            levels.rms_levels.length !== levels.peak_levels.length ||
            !levels.rms_levels.every(Number.isFinite) || !levels.peak_levels.every(Number.isFinite)) {
          throw new Error('No valid input levels. Check the measurement microphone.');
        }
        signal.throwIfAborted();
        if (stop) throw new Error('Playback timed out.');
        const clipping = Math.max(...levels.peak_levels) > -3;
        const rms = Math.min(...levels.rms_levels);
        const tooLow = rms < -40;
        const message = clipping ? 'Input clipping detected. Reduce the level before measuring.'
          : tooLow ? 'Input level too low. Check the microphone.' : 'Input level checked.';
        return { status: clipping || tooLow ? 'error' : 'success', message, error_type: clipping || tooLow ? 'input_level' : undefined, data: {
          action: input.action, success: !clipping && !tooLow, message,
          levels: { input_level_db: rms, output_level_dbfs: level, clipping, too_low: tooLow, recommendation: message }
        } };
      }
      const meter = await client.getSPLMeterLevels(1);
      signal.throwIfAborted();
      if (stop) throw new Error('Calibration timed out.');
      const spl = meter.spl;
      if (typeof spl !== 'number' || !Number.isFinite(spl) || spl < 20 ||
          (lastMeterTime !== undefined && !(meter.elapsedTime !== undefined && meter.elapsedTime > lastMeterTime))) {
        throw new Error('No fresh SPL reading. Check the calibrated meter in REW.');
      }
      lastMeterTime = meter.elapsedTime;
      const adjustment = target - spl;
      const verified = Math.abs(adjustment) <= 2;
      const next = Math.max(-60, Math.min(ceiling, level + Math.min(3, adjustment)));
      if (verified || spl > 85 || i === 5 || Math.abs(next - level) < 0.1) {
        const message = verified ? `Verified ${spl.toFixed(1)} dB SPL at ${level} dBFS.`
          : spl > 85 ? 'SPL exceeded 85 dB. Reduce physical output gain.'
          : `Target not reached. Measured ${spl.toFixed(1)} dB SPL at ${level} dBFS.`;
        return { status: verified ? 'success' : 'error', message, error_type: verified ? undefined : 'calibration_incomplete', data: {
          action: input.action, success: verified, message,
          levels: { output_level_dbfs: level, estimated_spl_db: spl, too_low: adjustment > 2, recommendation: message }
        } };
      }
      await setLevel(next);
    }
    throw new Error('Calibration did not complete.');
  });
}

async function runMeasurements(
  client: REWApiClient, input: ApiMeasureWorkflowInput, signal: AbortSignal
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const { action, measurement, sequence } = input;
  const steps = action === 'measure' ? [{ name: measurement?.name, output_channel: measurement?.output_channel }]
    : sequence?.measurements ?? [
      { name: 'Left speaker', output_channel: 'left' as const },
      { name: 'Right speaker', output_channel: 'right' as const }
    ];
  if (action === 'measure_sequence' && steps.some(step => !step.output_channel && !measurement?.output_channel)) {
    return { status: 'error', error_type: 'validation_error', message: 'Specify an output channel for each sequence step.' };
  }
  const measurements: MeasurementResult[] = [];
  const interval = sequence?.delay_between_ms ?? 2000;
  for (const step of steps) {
    try {
      if (measurements.length && interval > 0) await delay(interval, signal);
      const result = await captureMeasurement(client, {
        ...measurement, output_channel: step.output_channel ?? measurement?.output_channel,
        notes: ('notes' in step && step.notes) ? `${step.name} - ${step.notes}` : step.name
      }, signal);
      if (!result.success) {
        return {
          status: 'error', error_type: 'license_error', message: result.message,
          data: { action, success: false, message: result.message, measurements, baseline_measurement_ids: result.baseline }
        };
      }
      measurements.push({ ...result, name: step.name ?? result.name });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Measurement failed.';
      return {
        status: 'error', error_type: error instanceof REWApiError ? error.code.toLowerCase() : 'measurement_error',
        message, data: { action, success: false, message, measurements }
      };
    }
  }
  return { status: 'success', data: {
    action, success: true, message: `Completed ${measurements.length}/${steps.length} measurements`, measurements
  } };
}
