import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { executeApiConnect } from './api-connect.js';
import { executeApiGetMeasurement } from './api-get-measurement.js';
import { readMeasurementResource } from '../resources/measurement-resource.js';
import { measurementStore } from '../store/measurement.js';

const base = 'http://fixture.invalid:4735';
const measurement = {
  uuid: '9d3a0c7f-64b2-43fb-a4c0-1618cf6d4c03', title: 'Left',
  sampleRate: 48000, date: '2026-12-21T01:00:00Z', notes: 'Original REW notes',
};
const input = {
  measurement_uuid: measurement.uuid, include_ir: false, smoothing: '1/12' as const,
  store_measurement: true,
  metadata: {
    speaker_id: 'L' as const, condition: 'base', mic_position_id: 'MLP',
    mic_pose: { x_m: 1, y_m: 2, z_m: 1.2, yaw_deg: 90 },
    project_id: 'studio', room_revision: 'B', layout_id: 'desk',
    notes: 'Manual notes', settings: { glm: false, timing_reference: 'acoustic' },
  },
};

const server = setupServer(
  http.get(base + '/version', () => HttpResponse.json({ message: '5.40 Beta 130 API 0.9.5' })),
  http.get(base + '/doc.json', () => HttpResponse.json({
    openapi: '3.0.0', info: { version: '0.9.5', title: 'REW' },
    paths: { '/measurements': { get: {} }, '/measurements/{id}': { get: {} },
      '/measurements/{id}/frequency-response': { get: {} } },
  })),
  http.get(base + '/application/blocking', () => HttpResponse.json(false)),
  http.get(base + '/measurements', () => HttpResponse.json({ '1': measurement })),
  http.get(base + '/measurements/:uuid', () => HttpResponse.json(measurement)),
  http.get(base + '/measurements/:uuid/frequency-response', () => HttpResponse.json({
    startFreq: 20, freqStep: 20, magnitude: 'QowAAEKgAABCjAAA',
  })),
);

beforeAll(async () => {
  server.listen({ onUnhandledRequest: 'error' });
  const result = await executeApiConnect({ host: 'fixture.invalid', port: 4735, timeout_ms: 5000 });
  expect(result.data?.status).toBe('connected');
});
beforeEach(() => measurementStore.clear());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it('preserves the source UUID, REW metadata, settings and microphone pose on each fetch', async () => {
  const first = await executeApiGetMeasurement(input);
  const second = await executeApiGetMeasurement(input);
  expect(first).toMatchObject({ status: 'success', data: { stored: true } });
  expect(second.data?.measurement_id).not.toEqual(first.data?.measurement_id);
  expect(readMeasurementResource(first.data!.measurement_id!)).toMatchObject({
    metadata: input.metadata, measurement_uuid: measurement.uuid,
    api_settings: { sample_rate_hz: 48000, start_time: measurement.date,
      notes: 'Original REW notes', smoothing: '1/12', include_ir: false },
    frequency_response: { frequencies_hz: [20, 40, 60], spl_db: [70, 80, 70] },
  });
  expect(measurementStore.count).toBe(2);
  expect((await executeApiGetMeasurement({ ...input, store_measurement: false })).data?.stored).toBe(false);
  expect(measurementStore.count).toBe(2);
});

it('rejects ambiguous or changed UUIDs without adding a capture', async () => {
  expect((await executeApiGetMeasurement(input)).status).toBe('success');
  server.use(http.get(base + '/measurements', () => HttpResponse.json({
    '1': measurement, '2': { ...measurement, title: 'Other' },
  })));
  expect((await executeApiGetMeasurement(input)).status).toBe('error');
  server.resetHandlers();
  server.use(http.get(base + '/measurements/:uuid', () =>
    HttpResponse.json({ ...measurement, uuid: 'other' })));
  expect((await executeApiGetMeasurement(input)).status).toBe('error');
  expect(measurementStore.count).toBe(1);
});
