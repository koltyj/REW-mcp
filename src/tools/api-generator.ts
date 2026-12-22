/**
 * Tool: rew_api_generator
 * 
 * Control REW's signal generator via API.
 * Useful for generating test tones, pink noise, sweeps, etc.
 */

import { z } from 'zod';
import { startPlayback, stopPlayback, unconfirmedStop } from './playback.js';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

// Input schema
export const ApiGeneratorInputSchema = z.object({
  action: z.enum(['status', 'start', 'stop', 'set_signal', 'set_level', 'set_frequency', 'list_signals'])
    .describe('Generator action to perform'),
  
  signal: z.string().optional()
    .describe('Signal name (for set_signal), exactly as listed by list_signals. Valid values include: sine, square, sawtooth, toneburst, cea-burst, j-test, dualtone, tripletone, quadtone, multitone, pinknoise, whitenoise, pinkpn, whitepn, linearsweep, logsweep, meassweep, fsafnoise. Note: use "pinknoise" (not "Pink noise").'),
  
  level_db: z.number().min(-60).max(0).optional()
    .describe('Output level in dBFS (for set_level)'),
  
  frequency_hz: z.number().min(20).max(20000).optional()
    .describe('Frequency in Hz (for set_frequency, applies to tone signals)')
});

export type ApiGeneratorInput = z.infer<typeof ApiGeneratorInputSchema>;

export interface ApiGeneratorResult {
  action: string;
  success: boolean;
  message: string;
  generator_status?: {
    enabled?: boolean;
    playing?: boolean;
    signal?: string;
    level_db?: number;
    frequency_hz?: number;
  };
  available_signals?: string[];
  available_commands?: string[];
}

/**
 * Execute API generator tool
 */
export async function executeApiGenerator(input: ApiGeneratorInput, signal?: AbortSignal): Promise<ToolResponse<ApiGeneratorResult>> {
  try {
    const validated = ApiGeneratorInputSchema.parse(input);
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
      case 'status': {
        const [composedStatus, frequency] = await Promise.all([
          client.getGeneratorStatus(),
          client.getGeneratorFrequency()
        ]);

        return {
          status: 'success',
          data: {
            action: 'status',
            success: true,
            message: `Generator signal: ${composedStatus.signal}`,
            generator_status: {
              enabled: composedStatus.enabled,
              playing: composedStatus.playing,
              signal: composedStatus.signal,
              level_db: composedStatus.level,
              frequency_hz: frequency ?? undefined
            },
            available_commands: composedStatus.available_commands
          }
        };
      }

      case 'list_signals': {
        const signals = await client.getGeneratorSignals();

        return {
          status: 'success',
          data: {
            action: 'list_signals',
            success: true,
            message: `${signals.length} signals available`,
            available_signals: signals
          }
        };
      }

      case 'start': {
        // REW API uses "Play" command for generator
        const success = await startPlayback(client, signal);

        return {
          status: 'success',
          data: {
            action: 'start',
            success,
            message: success ? 'Generator started. Automatic stop after 60 seconds.' : 'Failed to start generator'
          }
        };
      }

      case 'stop': {
        // REW API uses "Stop" command for generator
        const success = await stopPlayback(client);

        return {
          status: 'success',
          data: {
            action: 'stop',
            success,
            message: success ? 'Generator stopped' : unconfirmedStop
          }
        };
      }

      case 'set_signal': {
        if (!validated.signal) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Signal type required for set_signal action',
            suggestion: 'Use action: list_signals to see available signal types'
          };
        }

        const success = await client.setGeneratorSignal(validated.signal);

        return {
          status: 'success',
          data: {
            action: 'set_signal',
            success,
            message: success 
              ? `Signal set to: ${validated.signal}`
              : `Failed to set signal. Check signal name is correct.`
          }
        };
      }

      case 'set_level': {
        if (validated.level_db === undefined) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Level required for set_level action',
            suggestion: 'Provide level_db between -60 and 0'
          };
        }

        const success = await client.setGeneratorLevel(validated.level_db, 'dBFS');

        return {
          status: 'success',
          data: {
            action: 'set_level',
            success,
            message: success 
              ? `Level set to: ${validated.level_db} dBFS`
              : `Failed to set level`
          }
        };
      }

      case 'set_frequency': {
        if (validated.frequency_hz === undefined) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Frequency required for set_frequency action',
            suggestion: 'Provide frequency_hz between 20 and 20000'
          };
        }

        const success = await client.setGeneratorFrequency(validated.frequency_hz);

        return {
          status: 'success',
          data: {
            action: 'set_frequency',
            success,
            message: success 
              ? `Frequency set to: ${validated.frequency_hz} Hz`
              : `Failed to set frequency. Current signal may not support frequency setting.`
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: status, start, stop, set_signal, set_level, set_frequency, list_signals'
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
