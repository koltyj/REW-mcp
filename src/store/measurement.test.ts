import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { executeIngest } from '../tools/ingest.js';
import { createSession, getSession, updateSession } from '../session/session-state.js';
import { measurementStore } from './measurement.js';

const file_contents = '* Measurement: Left\r\n* Freq(Hz) SPL(dB) Phase\r\n20 72 0\r\n50 78 0\r\n100 74 0\r\n';
const metadata = {
  speaker_id: 'L' as const, condition: 'base', project_id: 'studio',
  mic_position_id: 'front', room_revision: 'A', layout_id: 'corner',
};

it('refuses replacements, unsafe IDs and cross-project reads', async () => {
  const result = await executeIngest({ file_contents, metadata });
  const id = result.data!.measurement_id;
  const capture = measurementStore.get(id, 'studio')!;
  expect(capture.metadata).toEqual(metadata);
  expect(measurementStore.get(id, 'other')).toBeUndefined();
  expect(measurementStore.get('../captures/' + id)).toBeUndefined();
  capture.frequency_response.spl_db[1] = 95;
  expect(() => measurementStore.store(capture)).toThrow();
  expect(() => measurementStore.store({ ...capture, id: '../outside' })).toThrow();
  expect(measurementStore.get(id)!.frequency_response.spl_db).toEqual([72, 78, 74]);
});

it('rejects a new session link that changes the project, UUID or previous capture', async () => {
  const { session_id } = createSession('Test', { project_id: 'studio' });
  const source = { file_contents, metadata, measurement_uuid: 'source' };
  const first = await executeIngest(source);
  const other = await executeIngest({ ...source, metadata: { ...metadata, project_id: 'garage' } });
  const left = {
    measurement_id: first.data!.measurement_id, uuid: 'source',
    name: 'Left', channel: 'left' as const, timestamp: 123,
  };
  updateSession(session_id, { measurements: [left] });
  const foreign = { ...left, measurement_id: other.data!.measurement_id };
  expect(() => updateSession(session_id, { measurements: [left, foreign] })).toThrow(/project/);
  expect(() => updateSession(session_id, { measurements: [{ ...left, uuid: 'wrong' }] })).toThrow(/UUID/);
  expect(() => updateSession(session_id, { measurements: [foreign] })).toThrow(/replace/);
  expect(getSession(session_id).measurements).toEqual([left]);
});

it('keeps partial writes out of the catalog', async () => {
  const result = await executeIngest({ file_contents, metadata });
  const capture = measurementStore.get(result.data!.measurement_id)!;
  const before = measurementStore.list();
  expect(before.some(m => m.id === capture.id)).toBe(true);
  capture.frequency_response.spl_db[1] = NaN;
  expect(() => measurementStore.store({ ...capture, id: 'partial' })).toThrow(/non-finite/);
  expect(measurementStore.list()).toEqual(before);
});

it('reopens captures and session links in a fresh process even after a same-name import', () => {
  const directory = mkdtempSync(join(tmpdir(), 'rew-restart-'));
  const run = (code: string) => {
    const filename = join(directory, 'replay.ts');
    writeFileSync(filename, code);
    const env = { ...process.env, REW_MCP_DATA_DIR: directory };
    delete env.VITEST;
    const result = execFileSync(process.execPath, [resolve('node_modules/vite-node/vite-node.mjs'), filename], {
      env, encoding: 'utf8',
    });
    return JSON.parse(result);
  };
  try {
    const { session, id } = run(`
      import { executeIngest } from '/src/tools/ingest.ts';
      import { createSession, updateSession } from '/src/session/session-state.ts';
      const result = await executeIngest(${JSON.stringify({ file_contents, metadata })});
      const id = result.data.measurement_id;
      const session = createSession('Test', { project_id: 'studio' }).session_id;
      updateSession(session, { measurements: [{ measurement_id: id, name: 'Left', channel: 'left', timestamp: 123 }] });
      console.log(JSON.stringify({ session, id }));
    `);
    const next = run(`
      import { executeIngest } from '/src/tools/ingest.ts';
      import { readHistoryResource } from '/src/resources/history-resource.ts';
      import { readMeasurementResource } from '/src/resources/measurement-resource.ts';
      const result = await executeIngest(${JSON.stringify({ file_contents: file_contents.replace('78', '88'), metadata })});
      console.log(JSON.stringify({
        id: result.data.measurement_id,
        history: readHistoryResource(${JSON.stringify(session)}),
        first: readMeasurementResource(${JSON.stringify(id)}),
        second: readMeasurementResource(result.data.measurement_id),
      }));
    `);
    expect(next.id).not.toBe(id);
    expect(next.history.measurements).toMatchObject([{ measurement_id: id, summary: { peak_spl_db: 78 } }]);
    expect(next.first).toMatchObject({ metadata, frequency_response: { spl_db: [72, 78, 74] } });
    expect(next.second.frequency_response.spl_db).toEqual([72, 88, 74]);
    expect(readFileSync(join(directory, 'captures', id, 'original.txt'), 'utf8')).toEqual(file_contents);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 15000);
