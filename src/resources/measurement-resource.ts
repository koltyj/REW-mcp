/**
 * Measurement Resource Handler
 *
 * Provides read access to full measurement data via MCP Resources.
 * URI scheme: measurement://{measurement_id}
 */

import { measurementStore } from '../store/measurement.js';

import type { StoredMeasurement } from '../types/index.js';

export type MeasurementResourceData = Pick<StoredMeasurement,
  'id' | 'measurement_uuid' | 'api_settings' | 'metadata' | 'frequency_response' |
  'impulse_response' | 'timestamp' | 'parsed_file_metadata'>;

/**
 * Read full measurement data for resource
 *
 * @param measurementId - Measurement ID
 * @returns Full measurement data including frequency response arrays
 * @throws Error with code -32002 if measurement not found
 */
export function readMeasurementResource(measurementId: string): MeasurementResourceData {
  const measurement = measurementStore.get(measurementId);

  if (!measurement) {
    throw Object.assign(new Error(`Measurement not found: ${measurementId}`), { code: -32002 });
  }

  return {
    id: measurement.id,
    measurement_uuid: measurement.measurement_uuid,
    api_settings: measurement.api_settings,
    metadata: measurement.metadata,
    frequency_response: measurement.frequency_response,
    impulse_response: measurement.impulse_response,
    parsed_file_metadata: measurement.parsed_file_metadata,
    timestamp: measurement.timestamp,
  };
}

/**
 * List all measurement resources for dynamic resource list
 *
 * @returns Array of resource descriptors for stored measurements
 */
export function listMeasurementResources(): Array<{
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}> {
  const measurements = measurementStore.list();
  return measurements.map((m) => ({
    uri: `measurement://${m.id}`,
    name: `Measurement ${m.id}`,
    description: [m.metadata.project_id, m.metadata.layout_id, m.speaker_id, m.condition, m.metadata.mic_position_id, m.data_type, m.timestamp]
      .filter(Boolean).join(' / '),
    mimeType: 'application/json',
  }));
}
