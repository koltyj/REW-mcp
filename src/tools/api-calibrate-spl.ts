/**
 * Tool: rew_api_calibrate_spl
 *
 * Semi-automated SPL calibration workflow for monitor level setting.
 * Plays pink noise, reads SPL meter, guides user to target level.
 */

import { z } from 'zod';
import { currentPlayback, startPlayback, stopPlayback, unconfirmedStop } from './playback.js';
import { delay, readLevel } from './measurement-run.js';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';

// Input schema
export const ApiCalibrateSPLInputSchema = z.object({
  action: z.enum(['start', 'check', 'stop'])
    .describe('Calibration action: start (begin pink noise + SPL meter), check (read level + get guidance), stop (end calibration)'),

  target_spl: z.number().min(60).max(100).default(85)
    .describe('Target SPL in dB (default: 85 dB broadcast reference level)'),

  tolerance_db: z.number().min(0.1).max(5).default(1.0)
    .describe('Acceptable tolerance in dB (default: 1.0 dB for Class 2 professional)'),

  weighting: z.enum(['A', 'C', 'Z']).default('C')
    .describe('SPL meter weighting (default: C for full-range monitoring)'),

  meter_id: z.number().int().min(1).max(4).default(1)
    .describe('SPL meter ID (1-4, default: 1)')
});

export type ApiCalibrateSPLInput = z.infer<typeof ApiCalibrateSPLInputSchema>;

/**
 * Lowest reading taken to be a real measurement. REW reports -180 dB from a
 * meter that is not running, and a quiet room sits well above 20 dB SPL.
 */
const MIN_PLAUSIBLE_SPL_DB = 20;

/**
 * Above this shortfall the reading is more likely room noise (generator
 * silent, wrong output) than quiet monitors, so the guidance is to step up
 * gradually instead of naming one large increase.
 */
const LARGE_INCREASE_DB = 10;

export interface ApiCalibrateSPLResult {
  action: string;
  success: boolean;
  message: string;
  calibration_status?: {
    current_spl?: number;
    target_spl: number;
    adjustment_db?: number;
    within_tolerance: boolean;
    tolerance_db: number;
    weighting: string;
    guidance?: string;
  };
}

function usableReading(levels: { spl?: number; splWeighting?: string; filter?: string }, config: ApiCalibrateSPLInput): boolean {
  return Number.isFinite(levels?.spl) && levels.spl! >= MIN_PLAUSIBLE_SPL_DB &&
    levels.spl! <= config.target_spl + 5 && levels.splWeighting === config.weighting && levels.filter === 'Slow';
}

/**
 * Execute API calibrate SPL tool
 */
export async function executeApiCalibrateSPL(input: ApiCalibrateSPLInput, signal?: AbortSignal): Promise<ToolResponse<ApiCalibrateSPLResult>> {
  try {
    const previous = currentPlayback()?.calibration;
    const validated = ApiCalibrateSPLInputSchema.parse(input.action === 'start' ? input : { ...previous, ...input });
    const client = getActiveApiClient();

    if (!client) {
      return {
        status: 'error',
        error_type: 'connection_error',
        message: 'Not connected to REW API. Use rew_api_connect first.',
        suggestion: 'Call rew_api_connect to establish connection'
      };
    }

    if (currentPlayback() && (client.endpoint !== currentPlayback()?.client.endpoint ||
        validated.action === 'start' || !previous || validated.meter_id !== previous.meter_id)) {
      return { status: 'error', error_type: 'busy', message: 'Finish playback on the original REW connection and meter first.' };
    }

    switch (validated.action) {
      case 'start': {
        signal?.throwIfAborted();
        if (!await client.executeGeneratorCommand('Stop')) {
          return { status: 'error', error_type: 'api_error', message: unconfirmedStop };
        }
        const level = Math.min(-20, readLevel(await client.getGeneratorLevel()));
        if (!await client.setGeneratorSignal('pinknoise') || await client.getGeneratorSignal() !== 'pinknoise') {
          return { status: 'error', error_type: 'api_error', message: 'Failed to set generator signal to pink noise' };
        }
        if (!await client.setGeneratorLevel(level, 'dBFS') || readLevel(await client.getGeneratorLevel()) > level) {
          return { status: 'error', error_type: 'api_error', message: 'Failed to set generator level' };
        }
        const id = validated.meter_id;
        if (!await client.setSPLMeterConfig(id, { weighting: validated.weighting, filter: 'Slow' })) {
          return { status: 'error', error_type: 'api_error', message: 'Failed to configure SPL meter' };
        }
        signal?.throwIfAborted();
        try {
          if (!await client.executeSPLMeterCommand(id, 'Start')) throw new Error('Failed to start SPL meter');
          await delay(1000, signal);
          const before = await client.getSPLMeterLevels(id);
          if (!usableReading(before, validated)) throw new Error('Check the SPL meter and its weighting before playing noise.');
          if (!await startPlayback(client, signal, validated)) throw new Error('Failed to start generator');
          await delay(2000, signal);
          const after = await client.getSPLMeterLevels(id);
          signal?.throwIfAborted();
          if (!usableReading(after, validated) ||
              (before.elapsedTime !== undefined && !(Number(after.elapsedTime) > before.elapsedTime))) {
            throw new Error('No fresh SPL reading during playback.');
          }
          const playback = currentPlayback();
          if (!playback) throw new Error('Playback ended.');
          playback.lastMeterTime = after.elapsedTime;
          return {
            status: 'success',
            data: {
              action: 'start', success: true,
              message: 'Calibration started. Pink noise stops automatically after 60 seconds. Use check or stop.',
              calibration_status: {
                current_spl: after.spl,
                target_spl: validated.target_spl,
                within_tolerance: false,
                tolerance_db: validated.tolerance_db,
                weighting: validated.weighting
              }
            }
          };
        } catch (error) {
          const stopped = await stopPlayback(client, id).catch(() => false);
          return { status: 'error', error_type: 'api_error',
            message: [error instanceof Error ? error.message : 'Calibration interrupted.', stopped ? '' : unconfirmedStop].join(' ').trim() };
        }
      }

      case 'check': {
        // Step 1: Read SPL meter
        const levels = await client.getSPLMeterLevels(validated.meter_id);

        signal?.throwIfAborted();
        if (previous) {
          const playback = currentPlayback();
          if (!playback || !usableReading(levels, validated) ||
              (playback.lastMeterTime !== undefined && !(Number(levels.elapsedTime) > playback.lastMeterTime))) {
            throw new Error('No fresh SPL reading. Do not change your monitor volume.');
          }
          playback.lastMeterTime = levels.elapsedTime;
        }
        if (!levels) {
          return {
            status: 'success',
            data: {
              action: 'check',
              success: false,
              message: 'Failed to read SPL meter. Ensure calibration was started with action: start.',
              calibration_status: {
                target_spl: validated.target_spl,
                within_tolerance: false,
                tolerance_db: validated.tolerance_db,
                weighting: validated.weighting
              }
            }
          };
        }

        // Step 2: Calculate adjustment. Without a usable reading there is
        // nothing to base one on, and guessing would tell the user to raise
        // their monitors by the whole target level or more.
        const currentSPL = levels.spl;
        if (typeof currentSPL !== 'number' || !Number.isFinite(currentSPL) || currentSPL < MIN_PLAUSIBLE_SPL_DB) {
          return {
            status: 'success',
            data: {
              action: 'check',
              success: false,
              message: 'The SPL meter gave no usable reading, so no adjustment can be given. Do not change your monitor volume. Check that the meter is running and receiving the microphone, then check again.',
              calibration_status: {
                target_spl: validated.target_spl,
                within_tolerance: false,
                tolerance_db: validated.tolerance_db,
                weighting: validated.weighting
              }
            }
          };
        }
        const adjustment = validated.target_spl - currentSPL;

        // Step 3: Determine within tolerance
        const withinTolerance = Math.abs(adjustment) <= validated.tolerance_db;

        // Step 4: Generate guidance
        let guidance: string;
        if (withinTolerance) {
          guidance = `Target achieved! Current level is within tolerance (${currentSPL.toFixed(1)} dB${levels.splWeighting ?? ''}). Use action: stop to end calibration.`;
        } else if (adjustment > LARGE_INCREASE_DB) {
          guidance = `Too quiet by about ${adjustment.toFixed(1)} dB. That is a large gap: confirm pink noise is audible from the monitors, then raise the volume a few dB at a time and check again after each step rather than making the whole change at once.`;
        } else if (adjustment > 0) {
          guidance = `Too quiet. Increase monitor volume by approximately ${Math.abs(adjustment).toFixed(1)} dB, then check again.`;
        } else {
          guidance = `Too loud. Decrease monitor volume by approximately ${Math.abs(adjustment).toFixed(1)} dB, then check again.`;
        }

        const calibrationStatus = {
          current_spl: currentSPL,
          target_spl: validated.target_spl,
          adjustment_db: adjustment,
          within_tolerance: withinTolerance,
          tolerance_db: validated.tolerance_db,
          weighting: levels.splWeighting ?? validated.weighting,
          guidance
        };

        tuiEventBus.emit('calibration:spl_reading', calibrationStatus);

        return {
          status: 'success',
          data: {
            action: 'check',
            success: true,
            message: guidance,
            calibration_status: calibrationStatus
          }
        };
      }

      case 'stop': {
        const success = await stopPlayback(client, validated.meter_id);
        return {
          status: 'success',
          data: {
            action: 'stop',
            success,
            message: success
              ? 'Calibration stopped. Generator and SPL meter stopped.'
              : unconfirmedStop,
            calibration_status: {
              target_spl: validated.target_spl,
              within_tolerance: false,
              tolerance_db: validated.tolerance_db,
              weighting: validated.weighting
            }
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: start, check, stop'
        };
    }

  } catch (error) {
    const active = currentPlayback();
    if (input.action === 'check' && active?.calibration) {
      if (!await stopPlayback(active.client).catch(() => false)) {
        return { status: 'error', error_type: 'api_error', message: unconfirmedStop };
      }
    }
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check input parameters'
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
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check REW API connection'
    };
  }
}
