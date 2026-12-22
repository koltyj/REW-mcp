import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeApiMeasureWorkflow } from './api-measure-workflow.js';
import { REWApiError } from '../api/rew-api-error.js';

// Mock getActiveApiClient
vi.mock('./api-connect.js', () => ({
  getActiveApiClient: vi.fn()
}));

import { getActiveApiClient } from './api-connect.js';
const mockGetActiveApiClient = vi.mocked(getActiveApiClient);

describe('executeApiMeasureWorkflow', () => {
  // Comprehensive mock REW client
  const mockClient = {
    listMeasurements: vi.fn(),
    getBlockingMode: vi.fn(),
    setBlockingMode: vi.fn(),
    getJavaInputDevice: vi.fn(),
    getJavaOutputDevice: vi.fn(),
    getJavaInputDevices: vi.fn(),
    getJavaOutputDevices: vi.fn(),
    setJavaInputDevice: vi.fn(),
    setJavaOutputDevice: vi.fn(),
    getSampleRate: vi.fn(),
    setSampleRate: vi.fn(),
    getAvailableSampleRates: vi.fn(),
    getMeasureLevel: vi.fn(),
    setMeasureLevel: vi.fn(),
    getInputCalibration: vi.fn(),
    setGeneratorSignal: vi.fn(),
    setGeneratorLevel: vi.fn(),
    getGeneratorLevel: vi.fn(),
    executeGeneratorCommand: vi.fn(),
    executeMeasureCommand: vi.fn(),
    setMeasureNotes: vi.fn(),
    setSweepConfig: vi.fn(),
    getSPLMeterLevels: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Connection handling', () => {
    it('should return connection_error when client is not connected', async () => {
      mockGetActiveApiClient.mockReturnValue(null);

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('connection_error');
      expect(result.message).toContain('Not connected to REW API');
      expect(result.suggestion).toContain('rew_api_connect');
    });
  });

  describe('get_status action', () => {
    beforeEach(() => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
    });

    it('should return WorkflowStatus with all fields', async () => {
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'test-1', name: 'Left' },
        { uuid: 'test-2', name: 'Right' }
      ]);
      mockClient.getBlockingMode.mockResolvedValue(true);
      mockClient.getJavaInputDevice.mockResolvedValue('UMIK-1');
      mockClient.getJavaOutputDevice.mockResolvedValue('Built-in Output');
      mockClient.getSampleRate.mockResolvedValue(48000);
      mockClient.getMeasureLevel.mockResolvedValue({ level: -12, value: -12 });
      mockClient.getInputCalibration.mockResolvedValue({
        calDataAllInputs: {
          calFilePath: '/path/to/cal.txt',
          dBFSAt94dBSPL: -30
        }
      });

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.status).toBe('success');
      expect(result.data?.status).toMatchObject({
        connected: true,
        audio_ready: true,
        input_device: 'UMIK-1',
        output_device: 'Built-in Output',
        sample_rate: 48000,
        blocking_mode: true,
        current_level_dbfs: -12,
        measurement_count: 2,
        pro_features: false,
        mic_calibrated: true,
        cal_sensitivity_db: -30
      });
    });

    it('should detect audio_ready as false when devices missing', async () => {
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.getBlockingMode.mockResolvedValue(false);
      mockClient.getJavaInputDevice.mockResolvedValue(null);
      mockClient.getJavaOutputDevice.mockResolvedValue(null);
      mockClient.getSampleRate.mockResolvedValue(null);
      mockClient.getMeasureLevel.mockResolvedValue(null);
      mockClient.getInputCalibration.mockResolvedValue(null);

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.data?.status?.audio_ready).toBe(false);
      expect(result.data?.status?.input_device).toBeUndefined();
      expect(result.data?.status?.output_device).toBeUndefined();
    });

    it('should detect mic_calibrated based on calFilePath presence', async () => {
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.getBlockingMode.mockResolvedValue(true);
      mockClient.getJavaInputDevice.mockResolvedValue('UMIK-1');
      mockClient.getJavaOutputDevice.mockResolvedValue('Output');
      mockClient.getSampleRate.mockResolvedValue(48000);
      mockClient.getMeasureLevel.mockResolvedValue({ level: -12 });
      mockClient.getInputCalibration.mockResolvedValue({
        calDataAllInputs: {
          calFilePath: '/cal/file.txt',
          dBFSAt94dBSPL: -28
        }
      });

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.data?.status?.mic_calibrated).toBe(true);
      expect(result.data?.status?.cal_sensitivity_db).toBe(-28);
    });

    it('should add warning for unconfigured audio', async () => {
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.getBlockingMode.mockResolvedValue(true);
      mockClient.getJavaInputDevice.mockResolvedValue(null);
      mockClient.getJavaOutputDevice.mockResolvedValue(null);
      mockClient.getSampleRate.mockResolvedValue(48000);
      mockClient.getMeasureLevel.mockResolvedValue(null);
      mockClient.getInputCalibration.mockResolvedValue(null);

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.data?.warnings).toContain('Audio devices not configured');
    });

    it('should add warning for missing calibration', async () => {
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.getBlockingMode.mockResolvedValue(true);
      mockClient.getJavaInputDevice.mockResolvedValue('Mic');
      mockClient.getJavaOutputDevice.mockResolvedValue('Speaker');
      mockClient.getSampleRate.mockResolvedValue(48000);
      mockClient.getMeasureLevel.mockResolvedValue(null);
      mockClient.getInputCalibration.mockResolvedValue({
        calDataAllInputs: {
          calFilePath: '',
          dBFSAt94dBSPL: 0
        }
      });

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      // Warning requires !mic_calibrated AND calFilePath === ''
      // mic_calibrated is false when !calFilePath, but calFilePath is ''
      // So we need to check the actual warning
      expect(result.data?.warnings).toContain('No microphone calibration file loaded - measurements may be inaccurate');
    });

    it('should add warning for disabled blocking mode', async () => {
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.getBlockingMode.mockResolvedValue(false);
      mockClient.getJavaInputDevice.mockResolvedValue('Mic');
      mockClient.getJavaOutputDevice.mockResolvedValue('Speaker');
      mockClient.getSampleRate.mockResolvedValue(48000);
      mockClient.getMeasureLevel.mockResolvedValue(null);
      mockClient.getInputCalibration.mockResolvedValue(null);

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.data?.warnings).toContain('Blocking mode disabled - measurements may run asynchronously');
    });
  });

  describe('setup action', () => {
    beforeEach(() => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
    });

    it('should get available devices and detect recommended input', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue([
        'Built-in Microphone',
        'UMIK-1 USB',
        'Default'
      ]);
      mockClient.getJavaOutputDevices.mockResolvedValue([
        'Built-in Output',
        'HDMI Output'
      ]);
      mockClient.getAvailableSampleRates.mockResolvedValue([44100, 48000, 96000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(result.data?.devices?.recommended_input).toBe('UMIK-1 USB');
      expect(mockClient.setJavaInputDevice).toHaveBeenCalledWith('UMIK-1 USB');
    });

    it('should detect earthworks microphone as recommended', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue([
        'Earthworks M30',
        'Built-in Microphone'
      ]);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(result.data?.devices?.recommended_input).toBe('Earthworks M30');
    });

    it('should detect dayton microphone as recommended', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue([
        'Dayton Audio UMM-6',
        'Default'
      ]);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(result.data?.devices?.recommended_input).toBe('Dayton Audio UMM-6');
    });

    it('should detect minidsp microphone as recommended', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue([
        'miniDSP EARS',
        'Default'
      ]);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(result.data?.devices?.recommended_input).toBe('miniDSP EARS');
    });

    it('should detect recommended output excluding default and microphone', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['UMIK-1']);
      mockClient.getJavaOutputDevices.mockResolvedValue([
        'Default',
        'Microphone Array',
        'Speakers - USB Audio'
      ]);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(result.data?.devices?.recommended_output).toBe('Speakers - USB Audio');
    });

    it('should set input device when specified', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic A', 'Mic B']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup',
        setup: {
          input_device: 'Mic B'
        }
      });

      expect(mockClient.setJavaInputDevice).toHaveBeenCalledWith('Mic B');
      expect(result.data?.message).toContain('Mic B');
    });

    it('should set output device when specified', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker A', 'Speaker B']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup',
        setup: {
          output_device: 'Speaker B'
        }
      });

      expect(mockClient.setJavaOutputDevice).toHaveBeenCalledWith('Speaker B');
    });

    it('should set sample rate when specified', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([44100, 48000, 96000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup',
        setup: {
          sample_rate: 96000
        }
      });

      expect(mockClient.setSampleRate).toHaveBeenCalledWith(96000);
      expect(result.data?.message).toContain('96000');
    });

    it('should use default sample rate 48000 when not specified', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([44100, 48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(mockClient.setSampleRate).toHaveBeenCalledWith(48000);
    });

    it('should enable blocking mode by default', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(mockClient.setBlockingMode).toHaveBeenCalledWith(true);
      expect(result.data?.message).toContain('Blocking mode: enabled');
    });

    it('should skip blocking mode when use_blocking is false', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(true);
      mockClient.setJavaOutputDevice.mockResolvedValue(true);
      mockClient.setSampleRate.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup',
        setup: {
          use_blocking: false
        }
      });

      expect(mockClient.setBlockingMode).not.toHaveBeenCalled();
    });

    it('should add warnings when device setting fails', async () => {
      mockClient.getJavaInputDevices.mockResolvedValue(['Mic']);
      mockClient.getJavaOutputDevices.mockResolvedValue(['Speaker']);
      mockClient.getAvailableSampleRates.mockResolvedValue([48000]);
      mockClient.setJavaInputDevice.mockResolvedValue(false);
      mockClient.setJavaOutputDevice.mockResolvedValue(false);
      mockClient.setSampleRate.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);

      const result = await executeApiMeasureWorkflow({
        action: 'setup'
      });

      expect(result.data?.success).toBe(false);
      expect(result.data?.warnings).toContain('Failed to set input device: Mic');
      expect(result.data?.warnings).toContain('Failed to set output device: Speaker');
    });
  });

  describe('read_manual_measurement action', () => {
    beforeEach(() => mockGetActiveApiClient.mockReturnValue(mockClient as any));

    it('identifies a new UUID despite reordering, without issuing any playback calls', async () => {
      mockClient.listMeasurements.mockResolvedValue([{ uuid: 'new', name: 'Manual left' }, { uuid: 'old' }]);
      const result = await executeApiMeasureWorkflow({ action: 'read_manual_measurement', baseline_measurement_ids: ['old'] });
      expect(result.data?.measurements).toEqual([{ success: true, uuid: 'new', name: 'Manual left' }]);
      expect(mockClient.listMeasurements).toHaveBeenCalledWith({ requireVerifiedIds: true });
      expect(mockClient.executeMeasureCommand).not.toHaveBeenCalled();
      expect(mockClient.executeGeneratorCommand).not.toHaveBeenCalled();
    });

    it('does not guess which measurement to use if two new UUIDs appear', async () => {
      mockClient.listMeasurements.mockResolvedValue([{ uuid: 'a' }, { uuid: 'b' }]);
      const result = await executeApiMeasureWorkflow({ action: 'read_manual_measurement', baseline_measurement_ids: [] });
      expect(result.status).toBe('error');
      expect(result.message).toContain('Multiple new');
    });

    it('does not interpret an omitted baseline as an empty session', async () => {
      const result = await executeApiMeasureWorkflow({ action: 'read_manual_measurement' });
      expect(result.status).toBe('error');
      expect(mockClient.listMeasurements).not.toHaveBeenCalled();
    });
  });

  describe('Error handling', () => {
    beforeEach(() => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
    });

    it('should handle ZodError with validation_error type', async () => {
      const result = await executeApiMeasureWorkflow({
        action: 'invalid_action' // Invalid action
      } as any);

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Invalid input');
    });

    it('should handle REWApiError with connection_refused code', async () => {
      mockClient.listMeasurements.mockRejectedValue(
        new REWApiError('Connection refused', 'CONNECTION_REFUSED')
      );

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('connection_refused');
      expect(result.suggestion).toContain('REW is running with API enabled');
    });

    it('should handle REWApiError with timeout code', async () => {
      mockClient.listMeasurements.mockRejectedValue(
        new REWApiError('Request timeout', 'TIMEOUT')
      );

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('timeout');
      expect(result.suggestion).toContain('REW is busy or frozen');
    });

    it('should handle unknown Error type', async () => {
      mockClient.listMeasurements.mockRejectedValue(
        new Error('Unexpected error')
      );

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('internal_error');
      expect(result.message).toBe('Unexpected error');
    });

    it('should handle unknown error without Error instance', async () => {
      mockClient.listMeasurements.mockRejectedValue('String error');

      const result = await executeApiMeasureWorkflow({
        action: 'get_status'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('internal_error');
      expect(result.message).toBe('Unknown error');
    });
  });
});
