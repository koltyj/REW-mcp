import { getSession } from '../session/index.js';
import { measurementStore } from '../store/measurement.js';

export interface MeasurementSummary {
  measurement_id?: string;
  measurement_uuid?: string;
  channel: 'left' | 'right' | 'sub';
  timestamp: number;
  summary: {
    peak_to_peak_20_200hz_db?: number | null;
    peak_spl_db?: number;
    frequency_range?: [number, number];
  };
}

export interface HistoryResourceData {
  session_id: string;
  measurements: MeasurementSummary[];
}

export function readHistoryResource(sessionId: string): HistoryResourceData {
  const session = getSession(sessionId, true);
  const measurements = session.measurements.map((m): MeasurementSummary => {
    const entry: MeasurementSummary = {
      measurement_id: m.measurement_id,
      measurement_uuid: m.uuid,
      channel: m.channel,
      timestamp: m.timestamp,
      summary: {},
    };
    if (!m.measurement_id) return entry;
    const stored = measurementStore.get(m.measurement_id);
    if (!stored || stored.metadata.project_id !== session.metadata?.project_id ||
        (m.uuid && stored.measurement_uuid !== m.uuid)) return entry;
    const { frequencies_hz, spl_db } = stored.frequency_response;
    if (frequencies_hz.length && spl_db.length) {
      entry.summary = {
        peak_to_peak_20_200hz_db: stored.quick_stats.peak_to_peak_20_200hz_db ?? stored.quick_stats.variance_20_200hz_db,
        peak_spl_db: spl_db.reduce((peak, value) => Math.max(peak, value)),
        frequency_range: [frequencies_hz[0], frequencies_hz[frequencies_hz.length - 1]],
      };
    }
    return entry;
  });

  return { session_id: session.session_id, measurements };
}
