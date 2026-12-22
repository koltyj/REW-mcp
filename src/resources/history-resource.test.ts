/**
 * Unit tests for history resource handler
 *
 * Tests readHistoryResource function for correct data return
 * and -32002 error handling.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readHistoryResource } from './history-resource.js';
import {
  createSession,
  updateSession,
  endSession,
  clearAllSessions,
} from '../session/index.js';
import { measurementStore } from '../store/measurement.js';
import type { StoredMeasurement } from '../types/index.js';

/**
 * Create a mock stored measurement for testing
 */
function createMockMeasurement(overrides: Partial<StoredMeasurement> = {}): StoredMeasurement {
  return {
    id: 'test_measurement',
    metadata: {
      speaker_id: 'L',
      condition: 'baseline',
    },
    timestamp: new Date().toISOString(),
    frequency_response: {
      frequencies_hz: [20, 50, 100, 200, 500, 1000],
      spl_db: [70, 75, 80, 78, 76, 74],
      phase_degrees: [0, -10, -20, -30, -40, -50],
    },
    quick_stats: {
      bass_avg_db: 75,
      midrange_avg_db: 76,
      treble_avg_db: 74,
      variance_20_200hz_db: 5,
      variance_200_2000hz_db: 3,
      variance_2000_20000hz_db: 2,
    },
    data_quality: {
      confidence: 'high',
      warnings: [],
    },
    parsed_file_metadata: {
      measurement_name: 'Test Measurement',
    },
    ...overrides,
  };
}

describe('history-resource', () => {
  beforeEach(() => {
    clearAllSessions();
    measurementStore.clear();
  });

  describe('readHistoryResource', () => {
    it('returns measurement history for session with no measurements', () => {
      const session = createSession();
      const result = readHistoryResource(session.session_id);

      expect(result.session_id).toBe(session.session_id);
      expect(result.measurements).toEqual([]);
    });

    it('returns measurement history for session with measurements', () => {
      const session = createSession();
      const timestamp = Date.now();
      updateSession(session.session_id, {
        measurements: [
          { name: 'Left Speaker', channel: 'left', timestamp },
          { name: 'Right Speaker', channel: 'right', timestamp: timestamp + 1000 },
        ],
      });

      const result = readHistoryResource(session.session_id);

      expect(result.session_id).toBe(session.session_id);
      expect(result.measurements).toHaveLength(2);
      expect(result.measurements[0].channel).toBe('left');
      expect(result.measurements[0].timestamp).toBe(timestamp);
      expect(result.measurements[1].channel).toBe('right');
    });

    it('never guesses the stored capture from a matching name or REW UUID', () => {
      const source = {
        uuid: 'rew-source', name: 'Left Speaker', channel: 'left' as const, timestamp: 123,
      };
      for (const [id, peak] of [['rew-source', 70], ['second', 82]] as const) {
        measurementStore.store(createMockMeasurement({
          id, measurement_uuid: source.uuid,
          parsed_file_metadata: { measurement_name: source.name },
          frequency_response: {
            frequencies_hz: [20, 100, 500], spl_db: [65, peak, 68], phase_degrees: [0, -20, -40],
          },
        }));
      }
      const session = createSession();
      updateSession(session.session_id, {
        measurements: [
          { ...source, measurement_id: 'second' },
          source,
          { ...source, uuid: 'different-uuid' },
        ],
      });

      const { measurements } = readHistoryResource(session.session_id);
      expect(measurements[0]).toMatchObject({
        measurement_id: 'second', measurement_uuid: 'rew-source',
        summary: { peak_spl_db: 82, frequency_range: [20, 500] },
      });
      expect(measurements[1].summary).toEqual({});
      expect(measurements[2].summary).toEqual({});
    });

    it('keeps completed history readable after closing a session', () => {
      const session = createSession();
      updateSession(session.session_id, {
        measurements: [{ name: 'Subwoofer', channel: 'sub', timestamp: 321 }],
      });
      endSession(session.session_id);
      expect(readHistoryResource(session.session_id).measurements).toMatchObject([
        { channel: 'sub', timestamp: 321 },
      ]);
    });

    it('returns empty summary when no store correlation found', () => {
      const session = createSession();
      updateSession(session.session_id, {
        measurements: [
          { name: 'Uncorrelated', channel: 'sub', timestamp: Date.now() },
        ],
      });

      const result = readHistoryResource(session.session_id);

      expect(result.measurements).toHaveLength(1);
      expect(result.measurements[0].summary).toEqual({});
    });

    it('throws -32002 error for invalid session ID', () => {
      const invalidId = '00000000-0000-0000-0000-000000000000';
      try {
        readHistoryResource(invalidId);
        expect.fail('Should have thrown');
      } catch (error: unknown) {
        expect((error as { code: number }).code).toBe(-32002);
        expect((error as Error).message).toContain('not found');
        expect((error as Error).message).toContain(invalidId);
      }
    });

    it('throws -32002 error for empty session ID', () => {
      try {
        readHistoryResource('');
        expect.fail('Should have thrown');
      } catch (error: unknown) {
        expect((error as { code: number }).code).toBe(-32002);
      }
    });

    it('handles sub channel measurements', () => {
      const session = createSession();
      updateSession(session.session_id, {
        measurements: [
          { name: 'Subwoofer', channel: 'sub', timestamp: Date.now() },
        ],
      });

      const result = readHistoryResource(session.session_id);

      expect(result.measurements[0].channel).toBe('sub');
    });
  });
});
