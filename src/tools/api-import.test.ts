/**
 * Unit tests for the api-import tool handler.
 *
 * The client's own tests cover the HTTP shapes; these cover what the tool
 * decides before calling the client and how it words what the client reports.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeApiImport, detectSpacing } from './api-import.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ImportResult } from '../api/rew-client.js';

vi.mock('./api-connect.js', () => ({
  getActiveApiClient: vi.fn()
}));

import { getActiveApiClient } from './api-connect.js';
const mockGetActiveApiClient = vi.mocked(getActiveApiClient);

describe('detectSpacing', () => {
  it('recognises a constant Hz step', () => {
    expect(detectSpacing([100, 125, 150, 175])).toEqual({ freqStep: 25 });
  });

  it('accepts linear data that starts at 0 Hz', () => {
    // REW takes startFreq 0 with a frequency step (checked on a live REW).
    expect(detectSpacing([0, 10, 20, 30])).toEqual({ freqStep: 10 });
  });

  it('recognises a whole number of points per octave', () => {
    const frequencies = Array.from({ length: 97 }, (_, i) => 20 * 2 ** (i / 12));
    expect(detectSpacing(frequencies)).toEqual({ ppo: 12 });
  });

  it('tolerates the rounding of a text export', () => {
    // 48 points per octave written to three decimals, as REW exports them.
    const frequencies = Array.from({ length: 200 }, (_, i) => Number((20 * 2 ** (i / 48)).toFixed(3)));
    expect(detectSpacing(frequencies)).toEqual({ ppo: 48 });
  });

  it('rejects log spacing that is not a whole number of points per octave', () => {
    const frequencies = Array.from({ length: 40 }, (_, i) => 20 * 2 ** (i / 2.5));
    expect(detectSpacing(frequencies)).toBeUndefined();
  });

  it.each([
    ['uneven steps', [20, 25, 40, 90, 91]],
    ['a single point', [1000]],
    ['no points', []],
    ['descending frequencies', [200, 100, 50]],
    ['a start at 0 Hz with uneven steps', [0, 10, 30]]
  ])('rejects %s', (_label, frequencies) => {
    expect(detectSpacing(frequencies)).toBeUndefined();
  });
});

describe('executeApiImport', () => {
  const ok = (result: Partial<ImportResult> = {}): ImportResult => ({ success: true, ...result });
  const mockClient = {
    importFrequencyResponseFile: vi.fn<(path: string) => Promise<ImportResult>>(),
    importFrequencyResponseData: vi.fn<(data: unknown) => Promise<ImportResult>>(),
    importImpulseResponseFile: vi.fn<(path: string, channels?: string) => Promise<ImportResult>>(),
    importImpulseResponseData: vi.fn<(data: unknown) => Promise<ImportResult>>(),
    importRTAFile: vi.fn<(path: string, options?: unknown) => Promise<ImportResult>>(),
    importSweepRecording: vi.fn<(stimulus: string, response: string, channels?: string) => Promise<ImportResult>>()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveApiClient.mockReturnValue(mockClient as any);
  });

  it('should return connection_error when not connected', async () => {
    mockGetActiveApiClient.mockReturnValue(null);
    const result = await executeApiImport({ action: 'rta_file', file_path: '/a.wav' } as any);
    expect(result.status).toBe('error');
    expect(result.error_type).toBe('connection_error');
  });

  describe('frequency_response_data', () => {
    it('should derive the spacing REW needs from the frequency list', async () => {
      mockClient.importFrequencyResponseData.mockResolvedValue(ok({ uuid: 'new-uuid', uuids: ['new-uuid'] }));

      const result = await executeApiImport({
        action: 'frequency_response_data',
        name: 'Left average',
        data: { frequencies: [100, 200, 400, 800], magnitudes: [70, 71, 72, 73], phases: [0, -10, -20, -30] }
      } as any);

      expect(mockClient.importFrequencyResponseData).toHaveBeenCalledWith({
        identifier: 'Left average',
        startFreq: 100,
        ppo: 1,
        magnitudes: [70, 71, 72, 73],
        phases: [0, -10, -20, -30]
      });
      expect(result.data).toEqual({
        action: 'frequency_response_data',
        success: true,
        message: 'Imported frequency response data (4 points) (UUID: new-uuid)',
        uuid: 'new-uuid',
        uuids: undefined
      });
    });

    it('should name the measurement "MCP import" when no name is given', async () => {
      mockClient.importFrequencyResponseData.mockResolvedValue(ok({ uuid: 'new-uuid' }));
      await executeApiImport({
        action: 'frequency_response_data',
        data: { frequencies: [10, 20, 30], magnitudes: [1, 2, 3] }
      } as any);
      expect(mockClient.importFrequencyResponseData).toHaveBeenCalledWith(
        expect.objectContaining({ identifier: 'MCP import', startFreq: 10, freqStep: 10 })
      );
    });

    it('should refuse unevenly spaced data without calling REW', async () => {
      const result = await executeApiImport({
        action: 'frequency_response_data',
        data: { frequencies: [20, 25, 40, 90, 91], magnitudes: [1, 2, 3, 4, 5] }
      } as any);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('evenly spaced');
      expect(result.suggestion).toContain('frequency_response_file');
      expect(mockClient.importFrequencyResponseData).not.toHaveBeenCalled();
    });

    it.each([
      ['fewer magnitudes than frequencies', { frequencies: [20, 40, 80], magnitudes: [1, 2] }],
      ['fewer phases than frequencies', { frequencies: [20, 40, 80], magnitudes: [1, 2, 3], phases: [0] }]
    ])('should refuse %s', async (_label, data) => {
      const result = await executeApiImport({ action: 'frequency_response_data', data } as any);
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('one value per entry');
      expect(mockClient.importFrequencyResponseData).not.toHaveBeenCalled();
    });

    it('should require frequencies and magnitudes', async () => {
      const result = await executeApiImport({ action: 'frequency_response_data', data: { frequencies: [1, 2] } } as any);
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('data.frequencies and data.magnitudes required');
    });
  });

  describe('impulse_response_data', () => {
    it('should pass samples, sample rate and name to the client', async () => {
      mockClient.importImpulseResponseData.mockResolvedValue(ok({ uuid: 'ir-uuid' }));
      const result = await executeApiImport({
        action: 'impulse_response_data',
        name: 'Sub IR',
        data: { samples: [0, 1, 0.5], sample_rate: 48000 }
      } as any);
      expect(mockClient.importImpulseResponseData).toHaveBeenCalledWith({
        identifier: 'Sub IR',
        samples: [0, 1, 0.5],
        sampleRate: 48000
      });
      expect(result.data?.message).toBe('Imported impulse response data (3 samples @ 48000 Hz) (UUID: ir-uuid)');
    });

    it('should require samples and sample_rate', async () => {
      const result = await executeApiImport({ action: 'impulse_response_data', data: { samples: [0, 1] } } as any);
      expect(result.error_type).toBe('validation_error');
      expect(mockClient.importImpulseResponseData).not.toHaveBeenCalled();
    });
  });

  describe('file actions', () => {
    it('should list every measurement a multi-channel impulse file created', async () => {
      mockClient.importImpulseResponseFile.mockResolvedValue(ok({ uuid: 'ch1', uuids: ['ch1', 'ch2'] }));
      const result = await executeApiImport({ action: 'impulse_response_file', file_path: '/data/stereo.wav' } as any);
      expect(mockClient.importImpulseResponseFile).toHaveBeenCalledWith('/data/stereo.wav', undefined);
      expect(result.data).toEqual({
        action: 'impulse_response_file',
        success: true,
        message: 'Imported impulse response file as 2 measurements (UUIDs: ch1, ch2)',
        uuid: 'ch1',
        uuids: ['ch1', 'ch2']
      });
    });

    it('should pass a channel selection through', async () => {
      mockClient.importImpulseResponseFile.mockResolvedValue(ok({ uuid: 'ch2' }));
      await executeApiImport({ action: 'impulse_response_file', file_path: '/data/stereo.wav', channels: '2' } as any);
      expect(mockClient.importImpulseResponseFile).toHaveBeenCalledWith('/data/stereo.wav', '2');
    });

    it("should relay REW's reason when an import fails", async () => {
      mockClient.importFrequencyResponseFile.mockResolvedValue({
        success: false,
        message: '/nonexistent/x.txt cannot be found'
      });
      const result = await executeApiImport({ action: 'frequency_response_file', file_path: '/nonexistent/x.txt' } as any);
      expect(result.status).toBe('success');
      expect(result.data?.success).toBe(false);
      expect(result.data?.message).toBe('Failed to import frequency response file: /nonexistent/x.txt cannot be found');
    });

    it('should say so when REW accepted an import but named no measurement', async () => {
      mockClient.importFrequencyResponseFile.mockResolvedValue(ok({
        uuids: [],
        message: 'Import frequency response ID 4 in progress'
      }));
      const result = await executeApiImport({ action: 'frequency_response_file', file_path: '/data/left.txt' } as any);
      expect(result.data?.success).toBe(true);
      expect(result.data?.uuid).toBeUndefined();
      expect(result.data?.message).toContain('has not reported a new measurement yet');
      expect(result.data?.message).toContain('Import frequency response ID 4 in progress');
      expect(result.data?.message).toContain('rew_api_list_measurements');
    });

    it('should default an RTA import to channel 1 and the current result', async () => {
      mockClient.importRTAFile.mockResolvedValue(ok({ uuid: 'rta-uuid' }));
      await executeApiImport({ action: 'rta_file', file_path: '/data/noise.wav' } as any);
      expect(mockClient.importRTAFile).toHaveBeenCalledWith('/data/noise.wav', { channel: 1, saveOption: 'Current' });
    });

    it('should pass the RTA channel and save option through', async () => {
      mockClient.importRTAFile.mockResolvedValue(ok({ uuid: 'a', uuids: ['a', 'b'] }));
      await executeApiImport({ action: 'rta_file', file_path: '/data/noise.wav', channel: 2, save_option: 'Both' } as any);
      expect(mockClient.importRTAFile).toHaveBeenCalledWith('/data/noise.wav', { channel: 2, saveOption: 'Both' });
    });

    it('should need both the stimulus and the response for a sweep recording', async () => {
      const result = await executeApiImport({ action: 'sweep_recording', file_path: '/data/recording.wav' } as any);
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('stimulus_path and file_path required');
      expect(mockClient.importSweepRecording).not.toHaveBeenCalled();
    });

    it('should import a sweep recording from its stimulus and response', async () => {
      mockClient.importSweepRecording.mockResolvedValue(ok({ uuid: 'sweep-uuid' }));
      const result = await executeApiImport({
        action: 'sweep_recording',
        stimulus_path: '/data/stimulus.wav',
        file_path: '/data/recording.wav'
      } as any);
      expect(mockClient.importSweepRecording).toHaveBeenCalledWith('/data/stimulus.wav', '/data/recording.wav', undefined);
      expect(result.data?.message).toBe('Imported sweep recording (UUID: sweep-uuid)');
    });

    it.each(['frequency_response_file', 'impulse_response_file', 'rta_file'])(
      'should require file_path for %s',
      async (action) => {
        const result = await executeApiImport({ action } as any);
        expect(result.error_type).toBe('validation_error');
        expect(result.message).toContain('file_path required');
      }
    );
  });

  describe('error handling', () => {
    it('should reject an unknown save option', async () => {
      const result = await executeApiImport({ action: 'rta_file', file_path: '/a.wav', save_option: 'Average' } as any);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
    });

    it('should map a connection failure to its error type', async () => {
      mockClient.importFrequencyResponseFile.mockRejectedValue(
        new REWApiError('Connection to REW failed: ECONNREFUSED', 'CONNECTION_REFUSED', 0)
      );
      const result = await executeApiImport({ action: 'frequency_response_file', file_path: '/data/left.txt' } as any);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('connection_refused');
      expect(result.suggestion).toContain('Ensure REW is running');
    });

    it('should report an unexpected error', async () => {
      mockClient.importFrequencyResponseFile.mockRejectedValue(new Error('boom'));
      const result = await executeApiImport({ action: 'frequency_response_file', file_path: '/data/left.txt' } as any);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('internal_error');
      expect(result.message).toBe('boom');
    });
  });
});
