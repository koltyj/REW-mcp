import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getOptimizationWorkflowMessages } from '../prompts/optimization-workflow.js';
import { getMeasurementWorkflowMessages } from '../prompts/measurement-workflow.js';
import { executeApiConnect } from './api-connect.js';
import { executeApiMeasure } from './api-measure.js';
import { executeApiMeasureWorkflow } from './api-measure-workflow.js';
import { executeApiMeasurementSession } from './api-measurement-session.js';
import { currentPlayback, shutdownPlayback } from './playback.js';
import { shutdownRun, runInProgress } from './measurement-run.js';
import { measurementStore } from '../store/measurement.js';
import { clearAllSessions } from '../session/index.js';

const previous = '26b79320-b657-4d94-b2d5-a72c390a3f79';
const ids = [
  '62bb3e1b-7a17-43c6-a342-ab7074e42e31',
  '34f8a03d-f5d5-4e36-a80a-9126c46e09fa',
  '472a7b11-462a-4974-a95c-505d938141b6',
];

function simulatedREW() {
  const settings: Record<string, unknown> = {
    '/application/blocking': false,
    '/audio/driver': { driver: 'Java' },
    '/audio/java/output-channels': ['L', 'R', 'L+R', 'LFE'],
    '/audio/java/output-channel': { channel: 'L+R' },
    '/measure/notes': 'original notes',
    '/measure/level': { value: -24, unit: 'dBFS' },
    '/measure/sweep/configuration': { startFrequency: 20, endFrequency: 20000, length: '128k' },
    '/generator/signal': { signal: 'sine' },
    '/generator/level': { value: -32, unit: 'dBFS' },
    '/generator/commands': ['Play', 'Stop'],
    '/input-levels/last-levels': { unit: 'dBFS', rms: [-16], peak: [-5], timeSpanSeconds: 0.5 },
    '/spl-meter/1/levels': { spl: 72, leq: 71, sel: 70, weighting: 'C', filter: 'Slow' },
  };
  const state = {
    settings,
    original: structuredClone(settings),
    measurements: [{ uuid: previous, title: 'Already open', name: 'Already open' }],
    outputs: [] as unknown[],
    levels: [] as unknown[],
    generator: false,
    monitor: false,
    meter: false,
    stopAttempts: 0,
    cancelAttempts: 0,
    meterValues: [] as number[],
    gainSteps: [] as number[],
    response: 200,
    mode: 'normal',
    onStart: () => {},
    onCapture: () => {},
    async fetch(url: string, request: RequestInit): Promise<Response> {
      const path = new URL(url).pathname;
      const body = request.body ? JSON.parse(String(request.body)) : null;
      if (request.method === 'GET') {
        if (
          path === '/generator/level' &&
          state.mode === 'hot level' &&
          (settings['/generator/signal'] as { signal: string }).signal === 'pinknoise'
        )
          return Response.json({ value: -5, unit: 'dBFS' });
        if (path === '/version') return Response.json({ message: '5.40 Beta 130 API 0.9.5' });
        if (path === '/doc.json')
          return Response.json({
            info: { title: 'REW API', version: '5.40' },
            openapi: '3.0.0',
            paths: {
              '/measurements': { get: {} },
              '/measure/command': { post: {} },
              '/audio/java/output-channel': { get: {}, post: {} },
              '/generator/command': { post: {} },
            },
          });
        if (path === '/application') return Response.json({ version: '5.40', proFeatures: true });
        if (path === '/measurements') {
          if (state.mode === 'list failure' && state.outputs.length) return Response.json({}, { status: 500 });
          return Response.json(
            Object.fromEntries(state.measurements.map((m, i) => [i + 1, { title: m.title, uuid: m.uuid }]))
          );
        }
        if (path.endsWith('/frequency-response') && state.mode === 'invalid capture')
          return Response.json({}, { status: 500 });
        if (path.endsWith('/frequency-response'))
          return Response.json({ startFreq: 20, ppo: 1, magnitude: 'PgAAAD6AAAA+wAAAPwAAAA==' });
        if (path.startsWith('/measurements/'))
          return Response.json(state.measurements.find((m) => path.endsWith(m.uuid)));
        if (path === '/spl-meter/1/levels' && state.generator) {
          if (state.mode === 'stale meter') return Response.json({ spl: 75, elapsedTime: 1 });
          if (state.mode === 'slow meter') await new Promise((resolve) => setTimeout(resolve, 9000));
          if (state.meterValues.length) return Response.json({ spl: state.meterValues.shift() });
          if (state.mode === 'meter failure') return Response.json({}, { status: 500 });
          if (state.mode === 'meter timeout') throw new DOMException('Timed out', 'AbortError');
        }
        if (path in settings) return Response.json(settings[path]);
      } else {
        if (path === '/measure/command') {
          if (body.command === 'Cancel') {
            state.cancelAttempts++;
            if (state.mode === 'cancel failed') return Response.json({}, { status: 202 });
            return Response.json({});
          }
          const id = ids[state.outputs.length];
          state.outputs.push((settings['/audio/java/output-channel'] as { channel: string }).channel);
          state.levels.push(settings['/measure/level']);
          state.onCapture();
          if (state.response !== 200) return Response.json({ message: 'pending' }, { status: state.response });
          if (state.mode === 'partial' && state.outputs.length === 2)
            return Response.json({ message: 'failed' }, { status: 500 });
          if (state.mode === 'empty') return Response.json({});
          const measurement = { uuid: id, title: 'New', name: 'New' };
          state.measurements.unshift(measurement);
          if (state.mode === 'ambiguous') state.measurements.push({ ...measurement, uuid: ids[2] });
          if (state.mode === 'duplicate') state.measurements.push(measurement);
          if (state.mode === 'mismatched UUID') return Response.json({ uuid: previous });
          if (state.mode === 'error') return Response.json({ success: false, message: 'Failed' });
          return Response.json({ message: 'Completed' });
        }
        if (path === '/generator/command') {
          if (body.command === 'Stop') {
            state.stopAttempts++;
            if (state.mode === 'unconfirmed stop' && state.generator) return Response.json({}, { status: 202 });
            state.generator = false;
          } else {
            state.generator = true;
            state.levels.push(settings['/generator/level']);
            state.onStart();
            if (state.mode === 'play timeout') throw new DOMException('Timed out', 'AbortError');
          }
          return Response.json({});
        }
        if (path === '/input-levels/command') {
          state.monitor = body.command.toLowerCase() === 'start';
          return Response.json({});
        }
        if (path === '/spl-meter/1/command') {
          state.meter = body.command.toLowerCase() === 'start';
          return Response.json({});
        }
        if (path in settings) {
          if (path === '/generator/level' && state.generator) state.gainSteps.push(body.value);
          if (path === '/application/blocking' && !body && state.mode === 'ignored restore')
            return Response.json(true);
          if (path === '/audio/java/output-channel' && state.mode === 'ignored output') return Response.json(true);
          if (path === '/application/blocking' && state.mode === 'blocking failed' && body)
            return Response.json(false, { status: 500 });
          if (path === '/measure/notes' && state.mode === 'notes failed' && body !== 'original notes')
            return Response.json(false, { status: 500 });
          settings[path] =
            path === '/measure/sweep/configuration' ? { ...(settings[path] as object), ...body } : body;
          return Response.json(true);
        }
      }
      return Response.json({ error: 'Unsupported fixture request: ' + path }, { status: 404 });
    },
  };
  return state;
}

describe('REW capture and playback with simulated HTTP', () => {
  let rew: ReturnType<typeof simulatedREW>;

  beforeEach(async () => {
    expect(currentPlayback()).toBeUndefined();
    rew = simulatedREW();
    vi.stubGlobal('fetch', rew.fetch);
    clearAllSessions();
    const connected = await executeApiConnect({ host: 'fixture.invalid', port: 4735, timeout_ms: 1000 });
    expect(connected.data?.status).toBe('connected');
  });

  afterEach(async () => {
    rew.mode = 'normal';
    await shutdownPlayback();
    expect(currentPlayback()).toBeUndefined();
    expect(rew.generator).toBe(false);
    clearAllSessions();
    measurementStore.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('switches the REW output between L and R, matches new UUIDs after reordering and restores settings', async () => {
    const result = await executeApiMeasureWorkflow({
      action: 'measure_sequence',
      sequence: { delay_between_ms: 0 },
    });
    expect(rew.outputs).toEqual(['L', 'R']);
    expect(rew.levels).toEqual([rew.original['/measure/level'], rew.original['/measure/level']]);
    expect(result.data?.measurements?.map((m) => m.uuid)).toEqual(ids.slice(0, 2));
    expect(rew.settings).toEqual(rew.original);
  });

  it.each([
    'ignored output',
    'notes failed',
    'blocking failed',
    'unknown route',
    'ambiguous route',
    'unsupported driver',
  ])('refuses to play with %s', async (mode) => {
    rew.mode = mode;
    if (mode === 'unknown route') rew.settings['/audio/java/output-channels'] = ['Aux', 'L+R'];
    if (mode === 'ambiguous route') rew.settings['/audio/java/output-channels'] = ['Left', 'L', 'L+R'];
    if (mode === 'unsupported driver') rew.settings['/audio/driver'] = { driver: 'ASIO' };
    const result = await executeApiMeasureWorkflow({
      action: 'measure',
      measurement: { name: 'Left', output_channel: 'left' },
    });
    expect(result.status).toBe('error');
    expect(rew.outputs).toEqual([]);
    expect(rew.settings['/application/blocking']).toBe(false);
    expect(rew.settings['/audio/java/output-channel']).toEqual({ channel: 'L+R' });
  });

  it.each(['empty', 'ambiguous', 'duplicate', 'error', 'list failure', '202', '403', '500', 'mismatched UUID'])(
    'rejects %s results and prevents a second sweep',
    async (mode) => {
      rew.mode = mode;
      rew.response = Number(mode) || 200;
      const result = await executeApiMeasureWorkflow({
        action: 'measure_sequence',
        sequence: { delay_between_ms: 0 },
      });
      expect(result.status).toBe('error');
      expect(rew.outputs).toEqual(['L']);
      expect(rew.settings).toEqual(rew.original);
      if (mode === '403') expect(result.message).toContain('403');
      if (mode === '202') expect(rew.cancelAttempts).toBe(1);
    }
  );

  it.each(['sweep', 'spl'] as const)('verifies the requested output and new result for %s', async (action) => {
    const result = await executeApiMeasure({
      action,
      config: { output_channel: 'right', level_db: -28, notes: 'Trial' },
    });
    expect(result.data?.uuid).toBe(ids[0]);
    expect(rew.outputs).toEqual(['R']);
    expect(rew.levels).toEqual([{ value: -28, unit: 'dBFS' }]);
    expect(rew.settings).toEqual(rew.original);
    rew.response = 202;
    expect((await executeApiMeasure({ action, config: { output_channel: 'left' } })).status).toBe('error');
  });

  it('rejects empty sequences, unlabelled custom routes and levels above the ceiling', async () => {
    for (const measurements of [[], [{ name: 'Unknown' }]]) {
      expect(
        (
          await executeApiMeasureWorkflow({
            action: 'measure_sequence',
            sequence: { measurements, delay_between_ms: 0 },
          })
        ).status
      ).toBe('error');
    }
    expect(
      (await executeApiMeasure({ action: 'sweep', config: { level_db: 0, output_channel: 'left' } })).status
    ).toBe('error');
    expect(rew.outputs).toEqual([]);
  });

  it('links each confirmed L/R/Sub result to a durable capture before advancing', async () => {
    const session_id = (await executeApiMeasurementSession({ action: 'start_session' })).data!.session_id;
    for (const channel of ['left', 'right', 'sub'] as const) {
      const result = await executeApiMeasurementSession({ action: 'measure', session_id, channel });
      expect(result.status, result.message).toBe('success');
    }
    for (const prompt of [getMeasurementWorkflowMessages, getOptimizationWorkflowMessages]) {
      const [embedded] = prompt({ session_id });
      const captures = JSON.parse(embedded.content.resource.text).measurements;
      expect(captures.map(m => m.uuid)).toEqual(ids);
      for (const m of captures) expect(measurementStore.get(m.measurement_id)?.measurement_uuid).toBe(m.uuid);
    }
    const stopped = await executeApiMeasurementSession({ action: 'stop_session', session_id });
    expect(stopped.data?.sequence_step).toBe('complete');
    expect(stopped.data?.measurements?.map((m) => m.uuid)).toEqual(ids);
    expect(stopped.data?.measurements?.every((m) => !!m.measurement_id)).toBe(true);
    expect(rew.outputs).toEqual(['L', 'R', 'LFE']);
    expect(rew.settings).toEqual(rew.original);
  });

  it.each(['202', 'empty', 'ambiguous', 'list failure', '403', 'invalid capture'])(
    'keeps the session on its current step after %s',
    async (mode) => {
      rew.mode = mode;
      rew.response = Number(mode) || 200;
      const session_id = (await executeApiMeasurementSession({ action: 'start_session' })).data!.session_id;
      const result = await executeApiMeasurementSession({ action: 'measure', session_id, channel: 'left' });
      expect(result.status).toBe('error');
      const state = await executeApiMeasurementSession({ action: 'get_status', session_id });
      expect(state.data).toMatchObject({ sequence_step: 'idle', session: { measurements: [] } });
    }
  );

  it('cancels a pending measurement and never starts the next one', async () => {
    const controller = new AbortController();
    rew.onCapture = () => controller.abort();
    const result = await executeApiMeasureWorkflow(
      { action: 'measure_sequence', sequence: { delay_between_ms: 0 } },
      controller.signal
    );
    expect(result.status).toBe('error');
    expect(rew.cancelAttempts).toBe(1);
    expect(rew.outputs).toEqual(['L']);
    expect(rew.settings).toEqual(rew.original);
  });

  it.each(['meter failure', 'meter timeout', 'play timeout', 'abort', 'unconfirmed stop'])(
    'requests generator stop after %s and reports failures',
    async (mode) => {
      vi.useFakeTimers();
      rew.mode = mode;
      const controller = new AbortController();
      if (mode === 'abort') rew.onStart = () => controller.abort();
      const response = executeApiMeasureWorkflow(
        { action: 'calibrate_level', measurement: { output_channel: 'left' } },
        controller.signal
      );
      await vi.advanceTimersByTimeAsync(5000);
      const result = await response;
      expect(result.status).toBe('error');
      expect(rew.stopAttempts).toBeGreaterThan(0);
      if (mode === 'unconfirmed stop') {
        expect(result.message).toMatch(/stop/i);
        expect(currentPlayback()).toBeDefined();
        expect(rew.settings['/audio/java/output-channel']).toEqual({ channel: 'L' });
        expect(rew.settings['/generator/signal']).toEqual({ signal: 'pinknoise' });
      } else {
        expect(rew.generator).toBe(false);
        expect(rew.meter).toBe(false);
        expect(rew.settings).toEqual(rew.original);
      }
    }
  );

  it('does not raise a quieter output to chase an SPL target or invent an achieved SPL', async () => {
    vi.useFakeTimers();
    const response = executeApiMeasureWorkflow({
      action: 'calibrate_level',
      measurement: { target_spl_db: 75, output_channel: 'left' },
    });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await response;
    expect(result.data?.levels?.estimated_spl_db).toBe(72);
    expect(rew.levels).toEqual([{ value: -32, unit: 'dBFS' }]);
    expect(rew.generator).toBe(false);
    expect(rew.settings).toEqual(rew.original);
  });

  it('reports actual input clipping even when output is quiet', async () => {
    vi.useFakeTimers();
    rew.settings['/input-levels/last-levels'] = { unit: 'dBFS', rms: [-15], peak: [-1], timeSpanSeconds: 0.5 };
    const response = executeApiMeasureWorkflow({
      action: 'check_levels',
      measurement: { output_channel: 'left' },
    });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await response;
    expect(result.data?.levels).toMatchObject({ clipping: true, too_low: false });
    expect(rew.monitor).toBe(false);
    expect(rew.generator).toBe(false);
  });

  it('waits for generator cleanup when the MCP process shuts down and excludes concurrent playback', async () => {
    vi.useFakeTimers();
    const operation = executeApiMeasureWorkflow({ action: 'calibrate_level' });
    await vi.advanceTimersByTimeAsync(50);
    expect(rew.generator).toBe(true);
    const overlap = await executeApiMeasure({ action: 'sweep' });
    expect(overlap.status).toBe('error');
    expect(rew.outputs).toEqual([]);
    await shutdownRun();
    expect(rew.generator).toBe(false);
    expect(runInProgress()).toBe(false);
    expect((await operation).status).toBe('error');
    expect(rew.settings).toEqual(rew.original);
  });

  it('returns a usable baseline for a manual sweep when REW refuses a Pro command', async () => {
    rew.response = 401;
    const denied = await executeApiMeasureWorkflow({
      action: 'measure',
      measurement: { output_channel: 'left', start_freq_hz: 30, end_freq_hz: 1000 },
    });
    expect(denied.status).toBe('error');
    expect(denied.message).toContain('Pro');
    expect(denied.data?.baseline_measurement_ids).toEqual([previous]);
    expect(rew.settings).toEqual(rew.original);
    rew.measurements.unshift({ uuid: ids[2], name: 'Manual', title: 'Manual' });
    const read = await executeApiMeasureWorkflow({
      action: 'read_manual_measurement',
      baseline_measurement_ids: denied.data!.baseline_measurement_ids,
    });
    expect(read.data?.measurements?.[0].uuid).toBe(ids[2]);
    expect(rew.outputs).toEqual(['L']);
  });

  it('does not silently accept a failed blocking mode restoration', async () => {
    rew.mode = 'ignored restore';
    const result = await executeApiMeasure({ action: 'sweep', config: { output_channel: 'left' } });
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/restore REW blocking mode/);
  });

  it('refuses to raise a quieter measurement level even if a louder sweep was requested', async () => {
    const result = await executeApiMeasure({ action: 'sweep', config: { output_channel: 'left', level_db: -12 } });
    expect(result.status).toBe('error');
    expect(rew.outputs).toEqual([]);
    expect(rew.settings).toEqual(rew.original);
  });

  it('keeps the quieter level and route if a pending sweep cannot be cancelled', async () => {
    rew.response = 202;
    rew.mode = 'cancel failed';
    const result = await executeApiMeasure({
      action: 'sweep',
      config: { output_channel: 'right', level_db: -40 },
    });
    expect(result.message).toContain('cancellation');
    expect(rew.settings['/measure/level']).toEqual({ value: -40, unit: 'dBFS' });
    expect(rew.settings['/audio/java/output-channel']).toEqual({ channel: 'R' });
  });

  it('rejects a project change before a session capture and saves the verified capture settings', async () => {
    const metadata = { project_id: 'studio', mic_position_id: 'seat', settings: { glm: false } };
    const session_id = (await executeApiMeasurementSession({ action: 'start_session', metadata })).data!
      .session_id;
    const invalid = await executeApiMeasurementSession({
      action: 'measure',
      session_id,
      channel: 'left',
      metadata: { project_id: 'other' },
    });
    expect(invalid.status).toBe('error');
    expect(rew.outputs).toEqual([]);
    const result = await executeApiMeasurementSession({ action: 'measure', session_id, channel: 'left' });
    const measurement = measurementStore.get(result.data!.measurements![0].measurement_id!, 'studio');
    expect(measurement?.metadata).toMatchObject({
      ...metadata,
      speaker_id: 'L',
      settings: { glm: false, level_dbfs: -24, output_channel: 'left' },
    });
  });

  it('never plays if the generator reports a hotter level than requested', async () => {
    rew.mode = 'hot level';
    const result = await executeApiMeasureWorkflow({ action: 'calibrate_level' });
    expect(result.status).toBe('error');
    expect(rew.levels).toEqual([]);
    expect(rew.settings).toEqual(rew.original);
  });

  it('limits the explicit calibration gain to 3 dB per step and verifies the last reading', async () => {
    vi.useFakeTimers();
    rew.meterValues = [60, 65, 68, 71, 74];
    const response = executeApiMeasureWorkflow({
      action: 'calibrate_level',
      measurement: { level_dbfs: -20, target_spl_db: 75 },
    });
    await vi.advanceTimersByTimeAsync(6000);
    const result = await response;
    expect(result.status, result.message).toBe('success');
    expect(result.data?.levels).toMatchObject({ estimated_spl_db: 74, output_level_dbfs: -20 });
    expect(rew.gainSteps).toEqual([-27, -24, -21, -20]);
    expect(rew.settings).toEqual(rew.original);
    expect(rew.generator).toBe(false);
  });

  it('stops on a stale meter reading without raising the level', async () => {
    vi.useFakeTimers();
    rew.mode = 'stale meter';
    rew.settings['/spl-meter/1/levels'] = { spl: 75, elapsedTime: 1 };
    const response = executeApiMeasureWorkflow({ action: 'calibrate_level', measurement: { level_dbfs: -20 } });
    await vi.advanceTimersByTimeAsync(2000);
    const result = await response;
    expect(result.status).toBe('error');
    expect(rew.gainSteps).toEqual([]);
    expect(rew.generator).toBe(false);
  });

  it('cuts off playback while a delayed meter response is still pending', async () => {
    vi.useFakeTimers();
    rew.mode = 'slow meter';
    const response = executeApiMeasureWorkflow({ action: 'calibrate_level' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(rew.generator).toBe(true);
    await vi.advanceTimersByTimeAsync(6100);
    expect(rew.generator).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect((await response).status).toBe('error');
    expect(rew.settings).toEqual(rew.original);
  });

  it('reports the confirmed capture when a later sweep fails, stopping before the third', async () => {
    rew.mode = 'partial';
    const result = await executeApiMeasureWorkflow({
      action: 'measure_sequence',
      sequence: {
        delay_between_ms: 0,
        measurements: [
          { name: 'First', output_channel: 'left' },
          { name: 'Second', output_channel: 'right' },
          { name: 'Third', output_channel: 'both' },
        ],
      },
    });
    expect(result.status).toBe('error');
    expect(result.data?.measurements?.map((m) => m.uuid)).toEqual([ids[0]]);
    expect(rew.outputs).toEqual(['L', 'R']);
    expect(rew.settings).toEqual(rew.original);
  });
});
