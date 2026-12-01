/**
 * Tool: rew_api_import
 *
 * Import measurement data into REW via API.
 * Supports frequency response files/data, impulse response files/data, RTA files, and sweep recordings.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ImportResult } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';

// Input schema
export const ApiImportInputSchema = z.object({
  action: z.enum([
    'frequency_response_file', 'frequency_response_data',
    'impulse_response_file', 'impulse_response_data',
    'rta_file', 'sweep_recording'
  ]).describe('Import action to perform'),

  file_path: z.string().optional()
    .describe('Absolute path of the file to import, as seen by the machine REW runs on (file actions). For sweep_recording this is the recorded response.'),

  stimulus_path: z.string().optional()
    .describe('sweep_recording: absolute path of the sweep stimulus file that REW generated for the recording'),

  channels: z.string().optional()
    .describe('impulse_response_file / sweep_recording: channels to load, numbered from 1 (e.g. "1, 3" or "2-4"). All channels when omitted; each becomes its own measurement.'),

  channel: z.number().int().min(1).default(1)
    .describe('rta_file: channel of the file to analyse, numbered from 1'),

  save_option: z.enum(['Current', 'Peak', 'Both']).default('Current')
    .describe('rta_file: which RTA result to save as a measurement'),

  name: z.string().min(1).default('MCP import')
    .describe('Data actions: name of the measurement REW creates'),

  data: z.object({
    frequencies: z.array(z.number()).optional()
      .describe('Frequencies in Hz (for frequency_response_data). Must be evenly spaced: a constant Hz step, or a whole number of points per octave.'),
    magnitudes: z.array(z.number()).optional()
      .describe('Magnitudes in dB SPL, one per frequency (for frequency_response_data)'),
    phases: z.array(z.number()).optional()
      .describe('Phases in degrees, one per frequency (for frequency_response_data)'),
    samples: z.array(z.number()).optional()
      .describe('Sample array (for impulse_response_data)'),
    sample_rate: z.number().optional()
      .describe('Sample rate in Hz (for impulse_response_data)')
  }).optional()
    .describe('Data for data-based imports')
});

export type ApiImportInput = z.infer<typeof ApiImportInputSchema>;

export interface ApiImportResult {
  action: string;
  success: boolean;
  message: string;
  /** The first measurement the import created. */
  uuid?: string;
  /** Every measurement the import created, when there is more than one. */
  uuids?: string[];
}

/** How far a point may sit from its ideal position, as a fraction of one step. */
const SPACING_TOLERANCE = 0.05;

/**
 * REW imports evenly spaced points: a start frequency plus either a step in
 * Hz or a whole number of points per octave. Work out which of the two a list
 * of frequencies follows, if either.
 */
export function detectSpacing(frequencies: number[]): { freqStep: number } | { ppo: number } | undefined {
  const count = frequencies.length;
  const first = frequencies[0];
  const last = frequencies[count - 1];
  if (count < 2 || !(first >= 0) || !(last > first)) {
    return undefined;
  }

  const freqStep = (last - first) / (count - 1);
  if (frequencies.every((f, i) => Math.abs(f - (first + i * freqStep)) <= freqStep * SPACING_TOLERANCE)) {
    return { freqStep };
  }

  // Log spacing has no 0 Hz point; linear data (an FFT, say) may start there.
  if (first === 0) {
    return undefined;
  }
  const ppo = Math.round((count - 1) / Math.log2(last / first));
  if (ppo >= 1 && frequencies.every((f, i) => Math.abs(Math.log2(f / first) * ppo - i) <= SPACING_TOLERANCE)) {
    return { ppo };
  }
  return undefined;
}

/** Turn a client import result into the tool's answer for `what` was imported. */
function importOutcome(action: string, what: string, result: ImportResult): ToolResponse<ApiImportResult> {
  const uuids = result.uuids ?? [];
  let message: string;
  if (!result.success) {
    message = `Failed to import ${what}${result.message ? `: ${result.message}` : ''}`;
  } else if (uuids.length > 1) {
    message = `Imported ${what} as ${uuids.length} measurements (UUIDs: ${uuids.join(', ')})`;
  } else if (result.uuid) {
    message = `Imported ${what} (UUID: ${result.uuid})`;
  } else {
    message = `REW accepted the ${what} import but has not reported a new measurement yet` +
      `${result.message ? ` (${result.message})` : ''}. Use rew_api_list_measurements to find it.`;
  }

  return {
    status: 'success',
    data: {
      action,
      success: result.success,
      message,
      uuid: result.uuid,
      uuids: uuids.length > 1 ? uuids : undefined
    }
  };
}

function missingInput(message: string, suggestion: string): ToolResponse<ApiImportResult> {
  return { status: 'error', error_type: 'validation_error', message, suggestion };
}

/**
 * Execute API import tool
 */
export async function executeApiImport(input: ApiImportInput): Promise<ToolResponse<ApiImportResult>> {
  try {
    const validated = ApiImportInputSchema.parse(input);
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
      case 'frequency_response_file': {
        if (!validated.file_path) {
          return missingInput(
            'file_path required for frequency_response_file action',
            'Provide the path to a frequency response file'
          );
        }

        return importOutcome(
          validated.action,
          'frequency response file',
          await client.importFrequencyResponseFile(validated.file_path)
        );
      }

      case 'frequency_response_data': {
        const { frequencies, magnitudes, phases } = validated.data ?? {};
        if (!frequencies || !magnitudes) {
          return missingInput(
            'data.frequencies and data.magnitudes required for frequency_response_data action',
            'Provide arrays of frequencies and magnitudes'
          );
        }
        if (magnitudes.length !== frequencies.length || (phases && phases.length !== frequencies.length)) {
          return missingInput(
            'data.magnitudes and data.phases must have one value per entry in data.frequencies',
            'Provide arrays of equal length'
          );
        }

        const spacing = detectSpacing(frequencies);
        if (!spacing) {
          return missingInput(
            'REW imports evenly spaced data only: data.frequencies must rise in a constant Hz step or a whole number of points per octave',
            'Resample the data to even spacing, or save it as a text file and use action: frequency_response_file'
          );
        }

        return importOutcome(
          validated.action,
          `frequency response data (${frequencies.length} points)`,
          await client.importFrequencyResponseData({
            identifier: validated.name,
            startFreq: frequencies[0],
            ...spacing,
            magnitudes,
            phases
          })
        );
      }

      case 'impulse_response_file': {
        if (!validated.file_path) {
          return missingInput(
            'file_path required for impulse_response_file action',
            'Provide the path to an impulse response file'
          );
        }

        return importOutcome(
          validated.action,
          'impulse response file',
          await client.importImpulseResponseFile(validated.file_path, validated.channels)
        );
      }

      case 'impulse_response_data': {
        const { samples, sample_rate: sampleRate } = validated.data ?? {};
        if (!samples || !sampleRate) {
          return missingInput(
            'data.samples and data.sample_rate required for impulse_response_data action',
            'Provide sample array and sample rate'
          );
        }

        return importOutcome(
          validated.action,
          `impulse response data (${samples.length} samples @ ${sampleRate} Hz)`,
          await client.importImpulseResponseData({
            identifier: validated.name,
            samples,
            sampleRate
          })
        );
      }

      case 'rta_file': {
        if (!validated.file_path) {
          return missingInput(
            'file_path required for rta_file action',
            'Provide the path to an audio file for the RTA to process'
          );
        }

        return importOutcome(
          validated.action,
          'RTA file',
          await client.importRTAFile(validated.file_path, {
            channel: validated.channel,
            saveOption: validated.save_option
          })
        );
      }

      case 'sweep_recording': {
        if (!validated.stimulus_path || !validated.file_path) {
          return missingInput(
            'stimulus_path and file_path required for sweep_recording action',
            'Provide the sweep stimulus file REW generated (stimulus_path) and the recorded response (file_path)'
          );
        }

        return importOutcome(
          validated.action,
          'sweep recording',
          await client.importSweepRecording(validated.stimulus_path, validated.file_path, validated.channels)
        );
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: frequency_response_file, frequency_response_data, impulse_response_file, impulse_response_data, rta_file, sweep_recording'
        };
    }

  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check input parameters'
      };
    }

    if (error instanceof REWApiError) {
      return {
        status: 'error',
        error_type: error.code.toLowerCase(),
        message: error.message,
        suggestion: error.code === 'CONNECTION_REFUSED'
          ? 'Ensure REW is running with API enabled'
          : 'Check REW application for errors'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check REW API connection'
    };
  }
}
