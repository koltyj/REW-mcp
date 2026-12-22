import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeApiMeasurementSession } from './api-measurement-session.js';
import { clearAllSessions } from '../session/index.js';

// Mock getActiveApiClient
vi.mock('./api-connect.js', () => ({
  getActiveApiClient: vi.fn()
}));

import { getActiveApiClient } from './api-connect.js';
const mockGetActiveApiClient = vi.mocked(getActiveApiClient);

describe('executeApiMeasurementSession', () => {
  // Mock REW client
  const mockClient = {
    setMeasureNotes: vi.fn(),
    setBlockingMode: vi.fn(),
    listMeasurements: vi.fn(),
    executeMeasureCommand: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllSessions();
  });

  describe('Connection handling', () => {
    it('should return connection_error when not connected (measure action)', async () => {
      mockGetActiveApiClient.mockReturnValue(null);

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.status === 'success' ? session.data?.session_id : '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('connection_error');
      expect(result.message).toContain('Not connected to REW API');
      expect(result.suggestion).toContain('rew_api_connect');
    });
  });

  describe('start_session action', () => {
    it('should create session and return session_id', async () => {
      const result = await executeApiMeasurementSession({ action: 'start_session' });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('start_session');
      expect(result.data?.session_id).toBeTruthy();
      expect(result.data?.sequence_step).toBe('idle');
    });

    it('should return guidance for next step', async () => {
      const result = await executeApiMeasurementSession({ action: 'start_session' });

      expect(result.status).toBe('success');
      expect(result.data?.guidance).toBeTruthy();
      expect(result.data?.guidance).toContain('Left');
    });

    it('should initialize with empty measurements', async () => {
      const result = await executeApiMeasurementSession({ action: 'start_session' });

      expect(result.status).toBe('success');
      expect(result.data?.measurements).toEqual([]);
    });

    it('should store notes when provided', async () => {
      const result = await executeApiMeasurementSession({
        action: 'start_session',
        notes: 'Test session notes'
      });

      expect(result.status).toBe('success');
      expect(result.data?.session_id).toBeTruthy();
    });

    it('should reject if session_id is provided', async () => {
      const result = await executeApiMeasurementSession({
        action: 'start_session',
        session_id: '00000000-0000-0000-0000-000000000000'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Cannot provide session_id');
      expect(result.suggestion).toContain('Omit session_id');
    });
  });

  describe('measure action', () => {
    beforeEach(() => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
    });

    it('should require session_id', async () => {
      const result = await executeApiMeasurementSession({
        action: 'measure',
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('session_id required');
      expect(result.suggestion).toContain('start_session');
    });

    it('should require channel', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('channel required');
      expect(result.suggestion).toContain('left, right, or sub');
    });

    it('should return session_error when session not found', async () => {
      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: '00000000-0000-0000-0000-000000000001',
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('session_error');
      expect(result.message).toContain('Session not found');
      expect(result.suggestion).toContain('get_status');
    });

    it('should validate sequence transitions', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      // Try to measure right before left (invalid)
      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'right'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('sequence_error');
      expect(result.message).toContain('Invalid measurement sequence');
      expect(result.suggestion).toContain('measuring_left');
    });

  });

  describe('get_status action', () => {
    it('should return session details when session_id provided', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('get_status');
      expect(result.data?.session_id).toBe(sessionId);
      expect(result.data?.sequence_step).toBe('idle');
      expect(result.data?.guidance).toBeTruthy();
      expect(result.data?.session).toBeTruthy();
    });

    it('should list all active sessions when no session_id provided', async () => {
      // Create multiple sessions
      await executeApiMeasurementSession({ action: 'start_session' });
      await executeApiMeasurementSession({ action: 'start_session' });

      const result = await executeApiMeasurementSession({
        action: 'get_status'
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('get_status');
      expect(result.data?.active_sessions).toHaveLength(2);
    });

    it('should return session_error when session not found', async () => {
      const result = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: '00000000-0000-0000-0000-000000000002'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('session_error');
      expect(result.message).toContain('Session not found');
      expect(result.suggestion).toContain('get_status without session_id');
    });

    it('should include next_step in status', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.next_step).toBe('measuring_left');
    });
  });

  describe('stop_session action', () => {
    it('should require session_id', async () => {
      const result = await executeApiMeasurementSession({
        action: 'stop_session'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('session_id required');
      expect(result.suggestion).toContain('Provide session_id');
    });

    it('should end session and return summary', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('stop_session');
      expect(result.data?.message).toContain('Session stopped');
      expect(result.data?.measurements).toEqual([]);
    });

    it('should return session_error when session not found', async () => {
      const result = await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: '00000000-0000-0000-0000-000000000003'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('session_error');
      expect(result.message).toContain('Session not found');
      expect(result.suggestion).toContain('get_status');
    });

    it('should remove session from active sessions', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: sessionId
      });

      // Verify session no longer exists
      const statusResult = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: sessionId
      });

      expect(statusResult.status).toBe('error');
      expect(statusResult.error_type).toBe('session_error');
    });
  });

  describe('Error handling', () => {
    it('should handle validation_error for invalid action', async () => {
      const result = await executeApiMeasurementSession({
        action: 'invalid_action' as any
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Invalid input');
    });

  });
});
