/**
 * Unit tests for the api-eq tool's set_defaults action.
 *
 * REW applies each section of the EQ defaults with its own request, so an
 * update can be partly applied. These tests cover how the tool reports that.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeApiEQ } from './api-eq.js';
import type { EQDefaults, EQDefaultsUpdate } from '../api/schemas.js';

vi.mock('./api-connect.js', () => ({
  getActiveApiClient: vi.fn()
}));

import { getActiveApiClient } from './api-connect.js';
const mockGetActiveApiClient = vi.mocked(getActiveApiClient);

describe('executeApiEQ set_defaults', () => {
  const mockClient = {
    setEQDefaults: vi.fn<(defaults: EQDefaults) => Promise<EQDefaultsUpdate>>()
  };
  const defaults: EQDefaults = {
    equaliser: { manufacturer: 'Generic', model: 'Generic' },
    targetLevel: 75
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveApiClient.mockReturnValue(mockClient as any);
  });

  it('should name the sections that were updated', async () => {
    mockClient.setEQDefaults.mockResolvedValue({ success: true, updated: ['equaliser', 'targetLevel'], failed: [] });

    const result = await executeApiEQ({ action: 'set_defaults', defaults });

    expect(mockClient.setEQDefaults).toHaveBeenCalledWith(defaults);
    expect(result.data).toEqual({
      action: 'set_defaults',
      success: true,
      message: 'EQ defaults updated: equaliser, targetLevel',
      updated: ['equaliser', 'targetLevel'],
      failed: []
    });
  });

  it('should say which sections are in effect after a partial update', async () => {
    mockClient.setEQDefaults.mockResolvedValue({ success: false, updated: ['targetLevel'], failed: ['equaliser'] });

    const result = await executeApiEQ({ action: 'set_defaults', defaults });

    expect(result.status).toBe('success');
    expect(result.data?.success).toBe(false);
    expect(result.data?.message).toContain('only partly updated');
    expect(result.data?.message).toContain('REW applied targetLevel but rejected equaliser');
    expect(result.data?.message).toContain('already in effect');
    expect(result.data?.updated).toEqual(['targetLevel']);
    expect(result.data?.failed).toEqual(['equaliser']);
  });

  it('should say nothing changed when every section was rejected', async () => {
    mockClient.setEQDefaults.mockResolvedValue({ success: false, updated: [], failed: ['equaliser', 'targetLevel'] });

    const result = await executeApiEQ({ action: 'set_defaults', defaults });

    expect(result.data?.success).toBe(false);
    expect(result.data?.message).toBe('REW rejected the update to: equaliser, targetLevel. No EQ defaults were changed.');
  });

  it('should ask for at least one section when given none', async () => {
    mockClient.setEQDefaults.mockResolvedValue({ success: false, updated: [], failed: [] });

    const result = await executeApiEQ({ action: 'set_defaults', defaults: {} });

    expect(result.data?.success).toBe(false);
    expect(result.data?.message).toContain('Nothing to update');
  });

  it('should require the defaults argument', async () => {
    const result = await executeApiEQ({ action: 'set_defaults' });

    expect(result.status).toBe('error');
    expect(result.error_type).toBe('validation_error');
    expect(mockClient.setEQDefaults).not.toHaveBeenCalled();
  });
});
