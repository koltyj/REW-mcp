import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { MeasSweepConfiguration, MeasureValue } from '../api/schemas.js';
import { REWApiError } from '../api/rew-api-error.js';
import { manualMeasureGuidance } from './measure-fallback.js';

let active: AbortController | undefined;
let settled = Promise.resolve();

export async function shutdownRun(): Promise<void> {
  cancelRun();
  await settled;
}

export async function runExclusive<T>(
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  if (active) throw new Error('A REW operation is already in progress. Wait for it to finish or cancel it.');
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  let finish!: () => void;
  settled = new Promise((resolve) => {
    finish = resolve;
  });
  active = controller;
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await run(controller.signal);
  } finally {
    signal?.removeEventListener('abort', cancel);
    active = undefined;
    finish();
  }
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel(): void {
      clearTimeout(timer);
      reject(new Error('REW operation cancelled.'));
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function cancelRun(): boolean {
  if (!active) return false;
  active.abort();
  return true;
}

export function runInProgress(): boolean {
  return !!active;
}

export const outputChannel = z.enum(['left', 'right', 'both', 'sub']);
export type OutputChannel = z.infer<typeof outputChannel>;
export const playbackLevel = z.number().min(-60).max(-12);
const channelNames: Record<OutputChannel, RegExp> = {
  left: /^(?:L|Left|FL|Front Left)$/i,
  right: /^(?:R|Right|FR|Front Right)$/i,
  both: /^(?:L\+R|Left\+Right)$/i,
  sub: /^(?:Sub|Subwoofer|LFE)$/i,
};

export function requireAck(ok: boolean, action: string): void {
  if (!ok) throw new Error(`REW did not confirm ${action}.`);
}

export async function selectOutput(client: REWApiClient, channel?: OutputChannel): Promise<() => Promise<void>> {
  if (!/^java$/i.test(await client.getAudioDriver())) {
    throw new Error('Cannot verify output routing on this driver. Select Java audio or measure manually in REW.');
  }
  const choices = await client.getJavaOutputChannels();
  const prior = await client.getJavaOutputChannel();
  if (!prior || !choices.includes(prior)) throw new Error('Cannot verify the current REW output channel.');
  const wanted = channel ?? outputChannel.options.find((key) => channelNames[key].test(prior));
  if (!wanted) throw new Error('Unknown REW output. Choose a labelled channel or measure manually.');
  const candidates = choices.filter((name) => channelNames[wanted].test(name));
  if (candidates.length !== 1)
    throw new Error(`Cannot identify a unique ${wanted} REW output. Check the channel labels.`);
  const selected = candidates[0];
  async function change(value: string): Promise<void> {
    requireAck(
      (await client.setJavaOutputChannel(value)) && (await client.getJavaOutputChannel()) === value,
      `output channel ${value}`
    );
  }
  if (selected === prior) return async () => {};
  try {
    await change(selected);
  } catch (error) {
    await change(prior);
    throw error;
  }
  return () => change(prior);
}

export function readLevel(level: MeasureValue): number {
  if (
    level?.unit !== 'dBFS' ||
    typeof level.value !== 'number' ||
    !Number.isFinite(level.value) ||
    level.value < -60 ||
    level.value > 0
  ) {
    throw new Error('Cannot verify output level. Check the dBFS setting in REW.');
  }
  return level.value;
}

export async function withSettings<T>(
  run: (restore: (undo: () => Promise<void>) => void) => Promise<T>
): Promise<T> {
  const undo: Array<() => Promise<void>> = [];
  const outcome = await run((fn) => undo.push(fn)).then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  const failures: string[] = [];
  for (const revert of undo.reverse()) {
    try {
      await revert();
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length) {
    if ('error' in outcome && outcome.error instanceof Error) failures.push(outcome.error.message);
    throw new Error(`Check REW before continuing. ${failures.join(' ')}`);
  }
  if ('error' in outcome) throw outcome.error;
  return outcome.value;
}

export async function findNewMeasurement(
  client: REWApiClient,
  baseline: string[]
): Promise<{ uuid: string; name: string }> {
  const before = new Set(baseline);
  const after = await client.listMeasurements({ requireVerifiedIds: true });
  const candidates = after.filter((m) => !before.has(m.uuid));
  if (candidates.length !== 1 || before.size !== baseline.length || after.length !== before.size + 1) {
    throw new REWApiError(
      candidates.length > 1
        ? 'Multiple new measurements appeared. List measurements and explicitly select the correct UUID.'
        : 'Could not verify one new measurement. Check REW before retrying.',
      'INVALID_RESPONSE',
      200
    );
  }
  return { uuid: candidates[0].uuid, name: candidates[0].name };
}

interface CaptureRequest {
  command?: 'Measure' | 'SPL';
  output_channel?: OutputChannel;
  level_dbfs?: number;
  notes?: string;
  start_freq_hz?: number;
  end_freq_hz?: number;
  sweep_length?: string;
}

type CaptureResult =
  | { success: true; uuid: string; name: string; duration_ms: number; level_dbfs: number }
  | { success: false; baseline: string[]; message: string };

export async function captureMeasurement(
  client: REWApiClient,
  request: CaptureRequest,
  signal: AbortSignal
): Promise<CaptureResult> {
  signal.throwIfAborted();
  return client.withBlockingMode(() =>
    withSettings(async (restore) => {
      signal.throwIfAborted();
      const priorLevel = readLevel(await client.getMeasureLevel());
      const level = request.level_dbfs ?? Math.min(priorLevel, -12);
      if (level > priorLevel) {
        throw new Error(
          'Requested sweep exceeds the current measurement level. Set the intended level in REW before measuring.'
        );
      }
      let stopped = true;
      if (level !== priorLevel) {
        restore(async () => {
          if (stopped)
            requireAck(
              (await client.setMeasureLevel(priorLevel, 'dBFS')) &&
                readLevel(await client.getMeasureLevel()) === priorLevel,
              'restoring measurement level'
            );
        });
        requireAck(await client.setMeasureLevel(level, 'dBFS'), 'measurement level');
      }
      const sweep: MeasSweepConfiguration = {};
      if (request.start_freq_hz !== undefined) sweep.startFrequency = request.start_freq_hz;
      if (request.end_freq_hz !== undefined) sweep.endFrequency = request.end_freq_hz;
      if (request.sweep_length !== undefined) sweep.length = request.sweep_length;
      if (Object.keys(sweep).length) {
        const previous = await client.getSweepConfig();
        const keys = Object.keys(sweep) as Array<keyof MeasSweepConfiguration>;
        if (keys.some((k) => previous[k] === undefined))
          throw new Error('Cannot restore the current sweep settings.');
        const start = sweep.startFrequency ?? previous.startFrequency;
        const end = sweep.endFrequency ?? previous.endFrequency;
        if (start !== undefined && end !== undefined && start >= end)
          throw new Error('Sweep start must be below sweep end.');
        restore(async () => requireAck(await client.setSweepConfig(previous), 'restoring sweep settings'));
        requireAck(await client.setSweepConfig(sweep), 'sweep settings');
        const current = await client.getSweepConfig();
        requireAck(
          keys.every((k) => current[k] === sweep[k]),
          'requested sweep settings'
        );
      }
      if (request.notes !== undefined) {
        const previous = await client.getMeasureNotes();
        if (typeof previous !== 'string') throw new Error('Cannot restore the current measurement notes.');
        restore(async () => requireAck(await client.setMeasureNotes(previous), 'restoring measurement notes'));
        requireAck(await client.setMeasureNotes(request.notes), 'measurement notes');
      }
      const baseline = (await client.listMeasurements({ requireVerifiedIds: true })).map((m) => m.uuid);
      const actual = readLevel(await client.getMeasureLevel());
      requireAck(actual <= -12 && Math.abs(actual - level) < 0.1, 'the requested measurement level');
      const restoreRoute = await selectOutput(client, request.output_channel);
      restore(async () => {
        if (stopped) await restoreRoute();
      });
      signal.throwIfAborted();
      const started = Date.now();
      let cancellation: Promise<boolean> | undefined;
      const cancel = (): void => {
        cancellation ??= client.executeMeasureCommand('Cancel').then(
          (r) => r.status === 200 && r.success,
          () => false
        );
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const result = await client.executeMeasureCommand(request.command ?? 'Measure');
        if ([0, 202, 408, 504].includes(result.status)) cancel();
        if (cancellation) {
          stopped = await cancellation;
          requireAck(stopped, 'cancellation. Stop the measurement in REW before continuing');
          throw new Error(
            'REW did not confirm completion. The measurement was cancelled. Check REW before retrying.'
          );
        }
        if (result.proLicenseRequired || result.status === 401) {
          return {
            success: false,
            baseline,
            message: manualMeasureGuidance({ ...request, level_dbfs: actual }, 'read_manual_measurement'),
          };
        }
        const body = result.data as
          { success?: boolean; error?: unknown; uuid?: string; message?: string } | undefined;
        const text = typeof result.data === 'string' ? result.data : (body?.message ?? '');
        if (
          result.status !== 200 ||
          !result.success ||
          body?.error ||
          body?.success === false ||
          /\b(?:error|failed|cancelled|canceled|aborted|rejected|pending|queued)\b/i.test(text)
        ) {
          throw new Error(`Measurement failed (HTTP ${result.status}). ${text}`);
        }
        const found = await findNewMeasurement(client, baseline);
        if (body?.uuid && body.uuid !== found.uuid)
          throw new Error('Measurement UUID differs from the REW command result.');
        signal.throwIfAborted();
        return { success: true, ...found, level_dbfs: actual, duration_ms: Date.now() - started };
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    })
  );
}
