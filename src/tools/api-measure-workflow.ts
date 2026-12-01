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
import { type REWClientLike, type MeasSweepConfiguration } from '../api/schemas.js';
import { tuiEventBus } from '../events/index.js';
import { manualMeasureGuidance } from './measure-fallback.js';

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
    level_dbfs: z.number().min(-60).max(0).default(-12)
      .describe('Output level in dBFS'),
    start_freq_hz: z.number().min(1).default(20)
      .describe('Sweep start frequency'),
    end_freq_hz: z.number().max(48000).default(20000)
      .describe('Sweep end frequency'),
    target_spl_db: z.number().min(60).max(80).optional()
      .describe('Target SPL for auto-calibration (e.g., 75 dB)'),
    output_channel: z.enum(['left', 'right', 'both']).optional()
      .describe('Output channel for manual fallback only. For automatic sweeps, select and verify routing in REW.')
  }).optional(),

  // Sequence options (for measure_sequence)
  sequence: z.object({
    measurements: z.array(z.object({
      name: z.string(),
      output_channel: z.enum(['left', 'right', 'both']).optional()
        .describe('Output channel for manual fallback only. Automatic sweeps use the output selected in REW.'),
      notes: z.string().optional()
    })).optional()
      .describe('List of measurements to perform'),
    delay_between_ms: z.number().default(2000)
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
  input: ApiMeasureWorkflowInput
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

      case 'setup': {
        return await setupWorkflow(client, validated.setup);
      }

      case 'check_levels': {
        return await checkLevels(client, validated.measurement);
      }

      case 'calibrate_level': {
        return await calibrateLevel(client, validated.measurement);
      }

      case 'measure': {
        return await executeMeasurement(client, validated.measurement);
      }

      case 'read_manual_measurement': {
        if (!validated.baseline_measurement_ids) {
          return { status: 'error', error_type: 'validation_error',
            message: 'Pass baseline_measurement_ids from the original manual sweep fallback.' };
        }
        const found = await findNewMeasurement(client, validated.baseline_measurement_ids);
        return { status: 'success', data: {
          action: validated.action,
          success: found.success,
          message: found.error ?? 'Verified one new measurement in REW.',
          measurements: [found]
        } };
      }

      case 'measure_sequence': {
        return await executeMeasurementSequence(client, validated.measurement, validated.sequence);
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`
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
async function getWorkflowStatus(client: REWClientLike): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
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
  client: REWClientLike, 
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
  }

  // Enable blocking mode for synchronous measurements
  if (options?.use_blocking !== false) {
    const success = await client.setBlockingMode(true);
    results.push(`Blocking mode: ${success ? 'enabled' : 'failed'}`);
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

/**
 * Check input/output levels
 */
async function checkLevels(
  client: REWClientLike,
  options?: ApiMeasureWorkflowInput['measurement']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  // Start generator with pink noise for level check
  await client.setGeneratorSignal('pinknoise');
  const level = options?.level_dbfs ?? -12;
  await client.setGeneratorLevel(level, 'dBFS');
  
  // Run "Check levels" command
  const result = await client.executeMeasureCommand('Check levels');

  const clipping = level > -3;
  const tooLow = level < -30;

  let recommendation: string | undefined;
  if (clipping) {
    recommendation = 'Level too high - risk of clipping. Reduce by 6-10 dB.';
  } else if (tooLow) {
    recommendation = 'Level may be too low for good SNR. Consider increasing by 10-15 dB.';
  } else if (level > -6) {
    recommendation = 'Level is high - ensure no clipping in your signal chain.';
  }

  // Stop generator
  await client.executeGeneratorCommand('Stop');

  return {
    status: 'success',
    data: {
      action: 'check_levels',
      success: result.success,
      message: result.success 
        ? `Level check complete. Output: ${level} dBFS`
        : 'Level check failed',
      levels: {
        output_level_dbfs: level,
        clipping,
        too_low: tooLow,
        recommendation
      }
    }
  };
}

/**
 * Auto-calibrate to target SPL
 */
async function calibrateLevel(
  client: REWClientLike,
  options?: ApiMeasureWorkflowInput['measurement']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const targetSPL = options?.target_spl_db ?? 75;
  const minLevel = -60;
  const maxLevel = -20;
  const tolerance = 2;
  let currentLevel: number | undefined;
  let measured: number | undefined;
  let recommendation: string | undefined;
  let verified = false;
  async function setVerifiedLevel(level: number): Promise<void> {
    currentLevel = undefined;
    if (!await client.setGeneratorLevel(level, 'dBFS')) {
      throw new Error('REW did not acknowledge the generator level change');
    }
    const actual = await client.getGeneratorLevel();
    if (actual?.unit !== 'dBFS' || typeof actual.value !== 'number' ||
        !Number.isFinite(actual.value) || Math.abs(actual.value - level) > 0.1 || actual.value > maxLevel) {
      throw new Error('REW did not report the requested generator level; check its level and units before retrying');
    }
    currentLevel = actual.value;
  }

  // A successful Start/Play response is not required for playback to have
  // happened: REW can accept the command just before the connection times out.
  try {
    if (!await client.executeGeneratorCommand('Stop')) {
      throw new Error('REW did not acknowledge the initial Stop');
    }
    if (!await client.setGeneratorSignal('pinknoise')) {
      throw new Error('REW did not acknowledge the pink noise setting');
    }
    await setVerifiedLevel(-30);
    if (!await client.executeGeneratorCommand('Play')) {
      throw new Error('REW did not acknowledge Play');
    }
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      measured = undefined;
      const spl = (await client.getSPLMeterLevels(1))?.spl;
      if (typeof spl !== 'number' || !Number.isFinite(spl) || spl < 20) {
        recommendation = 'No usable SPL reading from meter 1. Start and check the calibrated meter in REW before retrying.';
        break;
      }
      measured = spl;
      const adjustment = targetSPL - spl;
      if (Math.abs(adjustment) <= tolerance) {
        verified = true;
        break;
      }
      if (spl > 85) {
        recommendation = 'SPL exceeded 85 dB. Reduce the physical output gain before retrying.';
        break;
      }
      if (i === 5 || currentLevel === undefined) break;
      const next = Math.max(minLevel, Math.min(maxLevel, currentLevel + Math.min(3, adjustment)));
      if (next === currentLevel) break;
      measured = undefined; // The previous reading cannot verify the new setting.
      await setVerifiedLevel(next);
    }
  } catch (error) {
    recommendation = error instanceof Error ? error.message : 'Could not verify calibration';
  } finally {
    let stopped = false;
    try {
      stopped = await client.executeGeneratorCommand('Stop');
    } catch {
      // The stop outcome is unknown if communication itself fails.
    }
    if (!stopped) {
      recommendation = 'REW did not acknowledge Stop. Stop the generator in REW or mute your output now.' +
        (recommendation ? ` Calibration issue: ${recommendation}.` : '');
      verified = false;
    }
  }

  return {
    status: 'success',
    data: {
      action: 'calibrate_level',
      success: verified,
      message: verified && measured !== undefined
        ? `Verified ${measured.toFixed(1)} dB SPL at ${currentLevel} dBFS (target ${targetSPL} dB SPL)`
        : `Calibration did not verify the ${targetSPL} dB SPL target`,
      levels: {
        output_level_dbfs: currentLevel,
        estimated_spl_db: measured,
        too_low: measured !== undefined && measured < targetSPL - tolerance,
        recommendation: recommendation ?? (verified ? undefined : 'Target not reached within the calibration limits. Check monitoring gain and meter setup.')
      }
    }
  };
}

function measurementIdentity(value: unknown): { uuid: string; name?: string } | undefined {
  if (typeof value !== 'object' || value === null || !('uuid' in value) ||
      typeof value.uuid !== 'string' || !value.uuid.trim()) return undefined;
  const title = 'title' in value ? value.title : undefined;
  const name = 'name' in value ? value.name : undefined;
  return { uuid: value.uuid, name: typeof title === 'string' ? title : typeof name === 'string' ? name : undefined };
}

async function measurementIdentities(client: REWClientLike): Promise<Array<{ uuid: string; name?: string }>> {
  const entries = await client.listMeasurements({ requireVerifiedIds: true });
  const identities = entries.map(measurementIdentity);
  if (identities.some(item => !item)) {
    throw new REWApiError('Measurement list does not contain usable UUIDs', 'INVALID_RESPONSE', 200);
  }
  return identities.filter(item => item !== undefined);
}

async function findNewMeasurement(client: REWClientLike, baseline: string[]): Promise<MeasurementResult> {
  const prior = new Set(baseline);
  const candidates = (await measurementIdentities(client)).filter(m => !prior.has(m.uuid));
  if (candidates.length !== 1) {
    return { success: false, error: candidates.length === 0
      ? 'Could not verify new measurement was created'
      : 'Multiple new measurements appeared. List measurements and explicitly select the correct UUID.' };
  }
  return { success: true, ...candidates[0] };
}

/**
 * Execute a single measurement
 */
async function executeMeasurement(
  client: REWClientLike,
  options?: ApiMeasureWorkflowInput['measurement']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const baseline = (await measurementIdentities(client)).map(m => m.uuid);

  // Configure measurement
  if (options?.level_dbfs !== undefined) {
    await client.setMeasureLevel(options.level_dbfs, 'dBFS');
  }

  // Set sweep config
  const sweepConfig: MeasSweepConfiguration = {};
  if (options?.start_freq_hz) sweepConfig.startFrequency = options.start_freq_hz;
  if (options?.end_freq_hz) sweepConfig.endFrequency = options.end_freq_hz;
  if (Object.keys(sweepConfig).length > 0) {
    await client.setSweepConfig(sweepConfig);
  }

  // Set notes/name
  if (options?.name) {
    await client.setMeasureNotes(options.name);
  }

  // Ensure blocking mode for synchronous operation
  await client.setBlockingMode(true);

  // Execute measurement
  const startTime = Date.now();
  const result = await client.executeMeasureCommand('Measure');
  const duration = Date.now() - startTime;

  // Without a Pro licence REW rejects API-triggered measurements; guide the user
  // to measure manually and continue afterwards.
  if (!result.success && result.proLicenseRequired) {
    return {
      status: 'success',
      data: {
        action: 'measure',
        success: false,
        message: manualMeasureGuidance({
          level_dbfs: options?.level_dbfs,
          start_freq_hz: options?.start_freq_hz,
          end_freq_hz: options?.end_freq_hz,
          output_channel: options?.output_channel
        }, 'read_manual_measurement'),
        baseline_measurement_ids: baseline,
        measurements: [{
          success: false,
          error: 'PRO_LICENSE_REQUIRED'
        }],
        warnings: ['REW Pro license required for API-triggered measurements; measure manually in REW and continue']
      }
    };
  }

  if (!result.success) {
    return {
      status: 'success',
      data: {
        action: 'measure',
        success: false,
        message: `Measurement failed: HTTP ${result.status}`,
        measurements: [{
          success: false,
          error: `HTTP ${result.status}`
        }]
      }
    };
  }

  const found = await findNewMeasurement(client, baseline);
  return {
    status: 'success',
    data: {
      action: 'measure',
      success: found.success,
      message: found.success ? `Measurement completed in ${duration}ms` : `Measurement command accepted (${duration}ms), but readback was not verified`,
      measurements: [{ ...found, name: found.name ?? options?.name, duration_ms: duration }],
      warnings: [
        ...(found.error ? [found.error] : []),
        ...(options?.output_channel ? ['The sweep used the output selected in REW; output_channel is a manual-fallback hint only.'] : [])
      ]
    }
  };
}

/**
 * Execute a sequence of measurements
 */
async function executeMeasurementSequence(
  client: REWClientLike,
  measurementOptions?: ApiMeasureWorkflowInput['measurement'],
  sequenceOptions?: ApiMeasureWorkflowInput['sequence']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const measurements = sequenceOptions?.measurements || [
    { name: 'Sweep 1' },
    { name: 'Sweep 2' }
  ];

  const delay = sequenceOptions?.delay_between_ms ?? 2000;
  const results: MeasurementResult[] = [];
  const warnings: string[] = [];
  if (measurementOptions?.output_channel || measurements.some(m => m.output_channel)) {
    warnings.push('Automatic sweeps use the output selected in REW; output_channel is a manual-fallback hint only.');
  }
  let manualBaseline: string[] | undefined;

  // Ensure blocking mode
  await client.setBlockingMode(true);

  for (let i = 0; i < measurements.length; i++) {
    const meas = measurements[i];

    const baseline = (await measurementIdentities(client)).map(m => m.uuid);

    // Apply measurement level if specified
    if (measurementOptions?.level_dbfs !== undefined) {
      await client.setMeasureLevel(measurementOptions.level_dbfs, 'dBFS');
    }

    // Set notes
    const notes = meas.notes ? `${meas.name} - ${meas.notes}` : meas.name;
    await client.setMeasureNotes(notes);

    // Execute
    const startTime = Date.now();
    const result = await client.executeMeasureCommand('Measure');
    const duration = Date.now() - startTime;

    if (!result.success) {
      if (result.proLicenseRequired) {
        manualBaseline = baseline;
        warnings.unshift(`For ${meas.name}, measure this position manually. ` + manualMeasureGuidance({
          level_dbfs: measurementOptions?.level_dbfs,
          start_freq_hz: measurementOptions?.start_freq_hz,
          end_freq_hz: measurementOptions?.end_freq_hz,
          output_channel: meas.output_channel ?? measurementOptions?.output_channel
        }, 'read_manual_measurement'));
        results.push({
          success: false,
          name: meas.name,
          error: 'PRO_LICENSE_REQUIRED'
        });
        break; // Stop sequence if Pro required
      }
      
      results.push({
        success: false,
        name: meas.name,
        error: `HTTP ${result.status}`,
        duration_ms: duration
      });
      continue;
    }

    const found = await findNewMeasurement(client, baseline);
    results.push({ ...found, name: meas.name, duration_ms: duration });
    if (!found.success) {
      warnings.push(`${meas.name}: ${found.error}. Verify in REW before retrying or continuing the sequence.`);
      break;
    }

    // Delay between measurements (except after last)
    if (i < measurements.length - 1) {
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  const successful = results.filter(r => r.success).length;

  return {
    status: 'success',
    data: {
      action: 'measure_sequence',
      success: successful === measurements.length,
      message: `Completed ${successful}/${measurements.length} measurements`,
      measurements: results,
      baseline_measurement_ids: manualBaseline,
      warnings: warnings.length > 0 ? warnings : undefined
    }
  };
}
