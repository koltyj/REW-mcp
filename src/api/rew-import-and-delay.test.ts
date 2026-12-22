import { afterEach, describe, expect, it, vi } from 'vitest';
import { REWApiClient } from './rew-client.js';
import type { FrequencyResponse, MeasurementSummary } from './generated/rew-api.js';
import { executeApiConnect } from '../tools/api-connect.js';
import { ApiImportInputSchema, executeApiImport } from '../tools/api-import.js';

const first = '0ac7ef79-ab60-4a9a-8f96-93b913e6835c';
const second = '71577e83-5998-4045-81e5-bbddbdc76ade';
const delay = { unit: 's', startFreq: 20, ppo: 1, magnitude: 'PgAAAD6AAAA+wAAAPwAAAA==' } satisfies FrequencyResponse;

afterEach(() => vi.unstubAllGlobals());

describe('REW group delay', () => {
  it.each([
    [delay, [20, 40, 80, 160]],
    [{ ...delay, startFreq: 0, ppo: 0, freqStep: 5 }, [0, 5, 10, 15]]
  ] as const)('converts the REW example float array to milliseconds for %o', async (body, axis) => {
    vi.stubGlobal('fetch', () => Response.json(body));
    const result = await new REWApiClient().getGroupDelay(first);
    expect(result.group_delay_ms).toEqual([125, 250, 375, 500]);
    expect(result.frequencies_hz).toEqual(axis.map((hz) => expect.closeTo(hz)));
  });

  it.each([
    ['missing magnitude', { magnitude: undefined }],
    ['truncated float', { magnitude: 'PgAAAAA=' }],
    ['invalid encoding', { magnitude: 'PgAAAA==!!!!' }],
    ['infinite delay', { magnitude: 'f4AAAA==' }],
    ['wrong unit', { unit: 'dB' }],
    ['missing start', { startFreq: undefined }],
    ['missing spacing', { ppo: undefined }],
    ['contradictory spacing', { freqStep: 0.5 }],
    ['logarithmic zero', { startFreq: 0 }]
  ])('rejects %s instead of returning a plausible curve', async (_reason, fields) => {
    vi.stubGlobal('fetch', () => Response.json({ ...delay, ...fields }));
    await expect(new REWApiClient().getGroupDelay(first)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});

function importReply(message: string, added: string[], status = 200, before: string[] = []): REWApiClient {
  let entries = before;
  vi.stubGlobal('fetch', (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/version') return Response.json({ message: '5.40 Beta 130 API 0.9.5' });
    if (path === '/doc.json') return Response.json({
      swagger: '2.0', info: { version: '0.9.5' },
      paths: {
        '/measurements': { get: {} },
        '/application/blocking': { get: {}, post: {} },
        '/import/frequency-response': { post: {} },
        '/import/sweep-recordings/stimulus': { post: {} }
      }
    });
    if (path === '/application/blocking') return Response.json(true);
    if (path === '/measurements') {
      const rows = entries.map((uuid, i) => [String(i + 1), { uuid, title: 'Left' } satisfies MeasurementSummary]);
      return Response.json(Object.fromEntries(rows));
    }
    if (path === '/import/rta-file/progress') return Response.json(50);
    if (path.startsWith('/import/')) {
      entries = [...added, ...before];
      return Response.json({ message }, { status });
    }
    throw new Error(`Unexpected request to ${path}`);
  });
  return new REWApiClient({ timeout: 150 });
}

describe('REW import identity', () => {
  it('finds the new ID for pre-beta-136 completions without a UUID', async () => {
    const client = importReply('Import frequency response ID 6 completed', [second], 200, [first]);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({ success: true, uuid: second });
  });

  it('never attaches a concurrent result to a queued import', async () => {
    const client = importReply('Import frequency response ID 6 in progress', [second], 202);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({ uuid: undefined, uuids: [] });
  });

  it('reports pending status to MCP clients when the import is still in progress', async () => {
    importReply('Import frequency response ID 6 in progress', [second], 202);
    await executeApiConnect({ host: '127.0.0.1', port: 4735, timeout_ms: 1000 });
    const result = await executeApiImport(ApiImportInputSchema.parse({ action: 'frequency_response_file', file_path: '/a.txt' }));
    expect(result.data).toMatchObject({ success: true, pending: true, uuid: undefined });
  });

  it('rejects a sweep before setting the stimulus if the response endpoint is missing', async () => {
    const client = importReply('Stimulus set', [second]);
    await client.healthCheck();
    await expect(client.importSweepRecording('/s.wav', '/r.wav')).rejects.toMatchObject({
      code: 'NOT_FOUND', message: expect.stringContaining('/sweep-recordings/response')
    });
    expect(await client.listMeasurements()).toEqual([]);
  });

  it('returns only the named UUID for a single-result import despite unrelated additions', async () => {
    const client = importReply(`Import frequency response ID 6 completed, measurement UUID ${first}`, [second, first]);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({ uuid: first, uuids: [first] });
  });

  it('rejects ambiguous legacy results when only one measurement is expected', async () => {
    const client = importReply('Import frequency response ID 6 completed', [second, first]);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({ success: false });
  });

  it('rejects an apparent completion with no identifiable result', async () => {
    const client = importReply('Import frequency response ID 6 completed', []);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({ success: false });
  });

  it('preserves a REW failure message even if another measurement was added', async () => {
    const client = importReply('Import frequency response ID 6 failed', [second]);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({
      success: false, message: 'Import frequency response ID 6 failed'
    });
  });

  it('does not import a response while the sweep stimulus is still queued', async () => {
    const client = importReply('Setting stimulus', [], 202);
    expect(await client.importSweepRecording('/s.wav', '/a.wav')).toMatchObject({
      success: false, message: expect.stringMatching(/stimulus/i)
    });
  });

  it('does not return a UUID already present before the import', async () => {
    const client = importReply(`Import frequency response ID 6 completed, measurement UUID ${first}`, [], 200, [first]);
    expect(await client.importFrequencyResponseFile('/a.txt')).toMatchObject({ success: false });
  });

  it('does not call a selected range complete when a channel is missing', async () => {
    const client = importReply(`Import impulse response ID 7 completed, measurement UUID ${first}`, [first, second]);
    expect(await client.importImpulseResponseFile('/a.wav', '1, 3-4')).toMatchObject({ success: false });
  });

  it('keeps the named first channel first when REW reverses its list order', async () => {
    const client = importReply(`Import impulse response ID 7 completed, measurement UUID ${first}`, [second, first]);
    expect(await client.importImpulseResponseFile('/a.wav', '1, 3')).toMatchObject({ success: true, uuids: [first, second] });
  });

  it('does not mark a partial RTA Both import complete', async () => {
    const client = importReply('Import RTA file started', [first]);
    const result = await client.importRTAFile('/a.wav', { saveOption: 'Both' });
    expect(result).toMatchObject({ success: false, message: expect.stringMatching(/1 of 2/) });
  });
});

describe('REW inline import limits', () => {
  it('accepts a silent sample at 48 kHz', () => {
    expect(ApiImportInputSchema.parse({
      action: 'impulse_response_data', data: { samples: [0], sample_rate: 48000 }
    }).data?.samples).toEqual([0]);
  });
  it.each([
    { samples: [], sample_rate: 48000 },
    { samples: [1], sample_rate: -48000 },
    { samples: [1e40], sample_rate: 48000 }
  ])('rejects invalid impulse data %o before REW receives it', (data) => {
    expect(() => ApiImportInputSchema.parse({ action: 'impulse_response_data', data })).toThrow();
  });
});
