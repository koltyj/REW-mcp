import { describe, it, vi, expect, afterEach } from 'vitest';
import { executeApiConnect } from '../tools/api-connect.js';
import { executeApiMeasurementCommands } from '../tools/api-measurement-commands.js';
import { executeApiSPLMeter } from '../tools/api-spl-meter.js';
import { REWApiClient } from './rew-client.js';

function fakeRew(handler: (path: string, method: string, body?: unknown) => unknown) {
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    const value = path === '/version' ? { message: '5.40 Beta 112 API 0.9.5' } :
      handler(path, options.method!, options.body ? JSON.parse(String(options.body)) : undefined);
    return value instanceof Response ? value : Response.json(value);
  });
  return new REWApiClient();
}

afterEach(() => vi.unstubAllGlobals());

describe('Verified REW state', () => {
  it('distinguishes the current setting from support for blocking commands', async () => {
    const client = fakeRew(path => path === '/measurements' ? {} : false);
    expect((await client.connect()).api_capabilities).toMatchObject({ blocking_mode: true, blocking_enabled: false });
  });

  it('does not infer that a failed blocking read means disabled', async () => {
    const client = fakeRew(() => new Response(null, { status: 500 }));
    await expect(client.getBlockingMode()).rejects.toMatchObject({ httpStatus: 500 });
    await expect(client.listMeasurements()).rejects.toMatchObject({ httpStatus: 500 });
  });

  it('rejects mismatched metadata rather than assigning the requested ID', async () => {
    for (const data of [{}, { uuid: 'wrong' }]) {
      await expect(fakeRew(() => data).getMeasurement('expected')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    }
  });

  it('posts the exact channel object and reads the selected Java output back', async () => {
    let channel = 'L+R';
    const client = fakeRew((path, method, body) => {
      if (path === '/audio/java/output-channels') return ['L+R', 'L', 'R'];
      if (path !== '/audio/java/output-channel') return new Response(null, { status: 404 });
      if (method === 'POST') channel = (body as {channel: string}).channel;
      return { channel };
    });
    expect(await client.getJavaOutputChannels()).toEqual(['L+R', 'L', 'R']);
    expect(await client.setJavaOutputChannel('R')).toBe(true);
    expect(await client.getJavaOutputChannel()).toBe('R');
  });

  it('uses an advertised legacy configuration and never treats a queued Stop as confirmed', async () => {
    let posted: unknown;
    const client = fakeRew((path, method, body) => {
      if (path === '/doc.json') return { openapi: '3.0.0', paths: {
        '/generator/commands': { get: {}, post: {} }, '/spl-meter/{id}/configuration': { post: {}, get: {} }
      }, components: { schemas: { SPLMeterConfiguration: { properties: { weighting: {}, mode: {} } } } } };
      if (path === '/generator/commands') return new Response(null, { status: 202 });
      if (method === 'POST') posted = body;
      return posted ?? {};
    });
    await client.healthCheck();
    expect(client.supportsPath('/generator/command','post')).toBe(false);
    expect(client.supportsPath('/spl-meter/1/configuration','post')).toBe(true);
    expect(await client.setSPLMeterConfig(1, { weighting: 'C', mode: 'SPL' })).toBe(true);
    expect(posted).toEqual({ weighting: 'C', mode: 'SPL' });
    expect(await client.executeGeneratorCommand('Stop')).toBe(false);
  });

  it('posts named measurement parameters and reports asynchronous acceptance separately', async () => {
    const measurement_uuid = 'a4114da6-435d-48c5-9478-e17fb2916141';
    let received: unknown;
    fakeRew((path, method, body) => {
      if (path === '/doc.json') return { swagger: '2.0', paths: { '/measurements/{id}/command': { post: {} } } };
      if (path === '/application/blocking') return false;
      if (path === '/measurements') return [{uuid: measurement_uuid}];
      if (path === '/measurements/' + measurement_uuid + '/command' && method === 'POST') received = body;
      return new Response(null, { status: 202 });
    });
    await executeApiConnect({ host: 'fixture.invalid', port: 4735, timeout_ms: 1000 });
    const parameters = { smoothing: '1/12' };
    const result = await executeApiMeasurementCommands({ action: 'execute', measurement_uuid, command: 'Smooth', parameters });
    expect(received).toEqual({ command: 'Smooth', parameters });
    expect(result.data?.pending).toBe(true);
    expect(result.data?.message).toContain('unconfirmed');
  });

  it('rejects an ignored meter setting before Start and supports split weighting', async () => {
    const requests: string[] = [];
    let sent: unknown;
    fakeRew((path, method, body) => {
      if (path === '/doc.json') return { swagger: '2.0', definitions: {
        SPLMeterConfiguration: { properties: { splWeighting: {}, leqWeighting: {}, selWeighting: {} } }
      }};
      if (path === '/application/blocking') return false;
      if (path === '/measurements') return [];
      if (method === 'POST') {
        requests.push(path);
        sent = body;
      }
      return { splWeighting: 'A', leqWeighting: 'C' };
    });
    await executeApiConnect({ host: 'fixture.invalid', port: 4735, timeout_ms: 1000 });
    const config = { splWeighting: 'Z', leqWeighting: 'C' } as const;
    const result = await executeApiSPLMeter({ action: 'start', meter_id: 1, config });
    expect(result.status).toBe('error');
    expect(requests).toEqual(['/spl-meter/1/configuration']);
    expect(sent).toEqual(config);
  });

  it('does not equate a command list, Play request or queued Stop with physical status', async () => {
    const client = fakeRew(path => {
      if (path === '/generator/commands') return ['Play', 'Stop'];
      if (path === '/generator/level') return { level: -25, unit: 'dBFS' };
      if (path === '/generator/signal') return { signal: 'sine' };
      return new Response(null, { status: 202 });
    });
    const status = await client.getGeneratorStatus();
    expect(status.playing).toBeUndefined();
    expect(status.level).toBe(-25);
    expect(await client.executeGeneratorCommand('Play')).toBe(false);
    expect(await client.executeGeneratorCommand('Stop')).toBe(false);
    expect(await client.executeSPLMeterCommand(1, 'Stop')).toBe(false);
  });

  it('uses the generator status endpoint when REW advertises it', async () => {
    const client = fakeRew(path => {
      if (path === '/doc.json') return { swagger: '2.0', paths: {
        '/generator/command': { post: {} }, '/generator/status': { get: {} }
      }};
      if (path === '/generator/status') return { playing: true };
      return new Response(null, { status: 202 });
    });
    await client.healthCheck();
    expect(await client.executeGeneratorCommand('Play')).toBe(true);
    expect(await client.executeGeneratorCommand('Stop')).toBe(false);
  });
});
