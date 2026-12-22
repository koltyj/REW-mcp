import type { REWApiClient } from '../api/rew-client.js';
import type { ApiCalibrateSPLInput } from './api-calibrate-spl.js';

interface Playback {
  client: REWApiClient;
  calibration?: ApiCalibrateSPLInput;
  timer?: NodeJS.Timeout;
  lastMeterTime?: number;
  stopping?: Promise<boolean>;
}

let active: Playback | undefined;

export const unconfirmedStop = 'REW did not confirm shutdown. Mute the output and check the generator and SPL meter in REW.';

export function currentPlayback(): Playback | undefined {
  return active;
}

export async function stopPlayback(client: REWApiClient, meterId?: number): Promise<boolean> {
  const state = active;
  if (state && state.client.endpoint !== client.endpoint) {
    throw new Error('Stop playback on the original REW connection first.');
  }
  if (state?.stopping) return state.stopping;
  const id = state?.calibration?.meter_id ?? meterId;
  const stop = async (): Promise<boolean> => {
    const results = await Promise.allSettled([
      client.executeGeneratorCommand('Stop'),
      id ? client.executeSPLMeterCommand(id, 'Stop') : Promise.resolve(true)
    ]);
    const failure = results.find(r => r.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    return results.every(r => r.status === 'fulfilled' && r.value === true);
  };
  if (!state) return stop();
  clearTimeout(state.timer);
  state.stopping = stop();
  try {
    const ok = await state.stopping;
    if (ok) active = undefined;
    return ok;
  } finally {
    state.stopping = undefined;
  }
}

export async function shutdownPlayback(): Promise<void> {
  if (active && !await stopPlayback(active.client)) throw new Error(unconfirmedStop);
}

export async function startPlayback(
  client: REWApiClient, signal?: AbortSignal, calibration?: ApiCalibrateSPLInput
): Promise<boolean> {
  if (active) throw new Error('Stop the active generator before starting another signal.');
  signal?.throwIfAborted();
  const state: Playback = { client, calibration };
  active = state;
  const stop = (): void => {
    shutdownPlayback().catch(() => console.error(unconfirmedStop));
  };
  state.timer = setTimeout(stop, 60_000);
  state.timer.unref();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const ok = await client.executeGeneratorCommand('Play');
    if (!ok || signal?.aborted || state !== active || state.stopping) {
      if (!await stopPlayback(client, calibration?.meter_id)) throw new Error(unconfirmedStop);
      signal?.throwIfAborted();
      return false;
    }
    return true;
  } catch (error) {
    if (state === active && !await stopPlayback(client).catch(() => false)) throw new Error(unconfirmedStop, { cause: error });
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
