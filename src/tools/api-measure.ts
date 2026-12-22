/**
 * Tool: rew_api_measure
 * 
 * Control REW measurements via API.
 * Note: Automated sweep measurements require REW Pro license.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { type MeasSweepConfiguration } from '../api/schemas.js';
import { cancelRun, captureMeasurement, outputChannel, playbackLevel, runExclusive, runInProgress } from './measurement-run.js';

// Input schema for measure commands
export const ApiMeasureInputSchema = z.object({
  action: z.enum(['status', 'sweep', 'spl', 'cancel', 'configure', 'protection', 'playback_mode', 'measurement_mode'])
    .describe('Measurement action to perform'),
  
  // Configuration options (for action: configure or sweep)
  config: z.object({
    output_channel: outputChannel.optional().describe('Verify the selected REW output for this capture. If omitted, the current output must be recognisable.'),
    level_db: playbackLevel.optional()
      .describe('Measurement level in dBFS'),
    start_freq_hz: z.number().min(1).max(20000).optional()
      .describe('Sweep start frequency in Hz'),
    end_freq_hz: z.number().min(100).max(48000).optional()
      .describe('Sweep end frequency in Hz'),
    sweep_length: z.string().optional()
      .describe('Sweep length as a REW length string (e.g. "64k", "128k", "256k", "512k", "1M", "2M", "4M")'),
    notes: z.string().optional()
      .describe('Notes to attach to the measurement'),
    name_prefix: z.string().optional()
      .describe('Prefix for measurement name')
  }).optional()
    .describe('Measurement configuration options'),

  mode: z.string().optional()
    .describe('Mode value (for playback_mode or measurement_mode actions)'),

  protection_options: z.unknown().optional()
    .describe('Protection options (for protection action with set)')
});

export type ApiMeasureInput = z.infer<typeof ApiMeasureInputSchema>;

export interface ApiMeasureResult {
  action: string;
  success: boolean;
  message: string;
  uuid?: string;
  baseline_measurement_ids?: string[];
  current_config?: {
    level_db?: number;
    level_unit?: string;
    sweep_start_hz?: number;
    sweep_end_hz?: number;
    sweep_length?: string;
  };
  available_commands?: string[];
  pro_license_required?: boolean;
  protection_options?: unknown;
  playback_mode?: string;
  measurement_mode?: string;
}

/**
 * Execute API measure tool
 */
export async function executeApiMeasure(input: ApiMeasureInput, signal?: AbortSignal): Promise<ToolResponse<ApiMeasureResult>> {
  try {
    const validated = ApiMeasureInputSchema.parse(input);
    const client = getActiveApiClient();

    if (!client) {
      return {
        status: 'error',
        error_type: 'connection_error',
        message: 'Not connected to REW API. Use rew_api_connect first.',
        suggestion: 'Call rew_api_connect to establish connection'
      };
    }

    if (runInProgress() && !['status', 'cancel'].includes(validated.action)) {
      return { status: 'error', error_type: 'busy', message: 'Wait for the current REW operation to finish.' };
    }
    switch (validated.action) {
      case 'status': {
        // Get current measurement status and configuration
        const [level, sweepConfig, commands] = await Promise.all([
          client.getMeasureLevel(),
          client.getSweepConfig(),
          client.getMeasureCommands()
        ]);

        return {
          status: 'success',
          data: {
            action: 'status',
            success: true,
            message: 'Measurement status retrieved',
            current_config: {
              level_db: level?.value,
              level_unit: level?.unit,
              sweep_start_hz: sweepConfig?.startFrequency,
              sweep_end_hz: sweepConfig?.endFrequency,
              sweep_length: sweepConfig?.length
            },
            available_commands: commands
          }
        };
      }

      case 'configure': {
        const config = validated.config;
        if (!config) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Configuration options required for configure action',
            suggestion: 'Provide config object with level_db, start_freq_hz, etc.'
          };
        }

        const results: string[] = [];

        // Set level if provided
        if (config.level_db !== undefined) {
          const levelSet = await client.setMeasureLevel(config.level_db, 'dBFS');
          results.push(`Level: ${levelSet ? 'set' : 'failed'}`);
        }

        // Set sweep config if any freq params provided
        if (config.start_freq_hz !== undefined || config.end_freq_hz !== undefined || config.sweep_length !== undefined) {
          const sweepConfig: MeasSweepConfiguration = {};
          if (config.start_freq_hz !== undefined) sweepConfig.startFrequency = config.start_freq_hz;
          if (config.end_freq_hz !== undefined) sweepConfig.endFrequency = config.end_freq_hz;
          if (config.sweep_length !== undefined) sweepConfig.length = config.sweep_length;

          const sweepSet = await client.setSweepConfig(sweepConfig);
          results.push(`Sweep config: ${sweepSet ? 'set' : 'failed'}`);
        }

        // Set notes if provided
        if (config.notes !== undefined) {
          const notesSet = await client.setMeasureNotes(config.notes);
          results.push(`Notes: ${notesSet ? 'set' : 'failed'}`);
        }

        if (results.some(item => item.endsWith('failed')) || !results.length) {
          return { status: 'error', error_type: 'api_error', message: results.join(', ') || 'No measurement settings were supplied.' };
        }
        return {
          status: 'success',
          data: {
            action: 'configure',
            success: true,
            message: `Configuration updated: ${results.join(', ')}`
          }
        };
      }

      case 'sweep':
      case 'spl': {
        const { action, config } = validated;
        const result = await runExclusive(signal, abort => captureMeasurement(client, {
          ...config, command: action === 'sweep' ? 'Measure' : 'SPL', level_dbfs: config?.level_db
        }, abort));
        if (!result.success) {
          return {
            status: 'error', error_type: 'license_error', message: result.message,
            data: { action, success: false, message: result.message, pro_license_required: true, baseline_measurement_ids: result.baseline }
          };
        }
        return {
          status: 'success',
          data: { action, success: true, uuid: result.uuid, message: `Measurement completed. REW UUID ${result.uuid}.` }
        };
      }

      case 'cancel': {
        if (cancelRun()) {
          return { status: 'success', data: { action: 'cancel', success: true, message: 'Cancellation requested. Check the active operation for confirmation.' } };
        }
        const result = await client.executeMeasureCommand('Cancel');
        if (result.status !== 200 || !result.success) {
          return { status: 'error', error_type: 'api_error', message: 'REW did not confirm cancellation. Check the measurement in REW.' };
        }
        return { status: 'success', data: { action: 'cancel', success: true, message: 'Measurement cancelled' } };
      }

      case 'protection': {
        if (validated.protection_options !== undefined) {
          const success = await client.setMeasureProtectionOptions(validated.protection_options);

          return {
            status: 'success',
            data: {
              action: 'protection',
              success,
              message: success ? 'Protection options updated' : 'Failed to update protection options'
            }
          };
        }

        const protectionOptions = await client.getMeasureProtectionOptions();

        return {
          status: 'success',
          data: {
            action: 'protection',
            success: true,
            message: 'Protection options retrieved',
            protection_options: protectionOptions
          }
        };
      }

      case 'playback_mode': {
        if (validated.mode) {
          const success = await client.setMeasurePlaybackMode(validated.mode);

          return {
            status: 'success',
            data: {
              action: 'playback_mode',
              success,
              message: success
                ? `Playback mode set to: ${validated.mode}`
                : 'Failed to set playback mode'
            }
          };
        }

        const mode = await client.getMeasurePlaybackMode();

        return {
          status: 'success',
          data: {
            action: 'playback_mode',
            success: true,
            message: `Current playback mode: ${mode}`,
            playback_mode: mode
          }
        };
      }

      case 'measurement_mode': {
        if (validated.mode) {
          const success = await client.setMeasurementMode(validated.mode);

          return {
            status: 'success',
            data: {
              action: 'measurement_mode',
              success,
              message: success
                ? `Measurement mode set to: ${validated.mode}`
                : 'Failed to set measurement mode'
            }
          };
        }

        const mode = await client.getMeasurementMode();

        return {
          status: 'success',
          data: {
            action: 'measurement_mode',
            success: true,
            message: `Current measurement mode: ${mode}`,
            measurement_mode: mode
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'Unexpected measurement action.',
          suggestion: 'Use one of: status, sweep, spl, cancel, configure, protection, playback_mode, measurement_mode'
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
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check REW API connection'
    };
  }
}
