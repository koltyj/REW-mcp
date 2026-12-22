import type { ConfidenceLevel, FrequencyResponseData } from '../types/index.js';

export function lowestConfidence(...levels: ConfidenceLevel[]): ConfidenceLevel {
  if (levels.includes('uncertain')) return 'uncertain';
  if (levels.includes('low')) return 'low';
  if (levels.includes('medium')) return 'medium';
  return 'high';
}

export function bandStats(response: FrequencyResponseData, start: number, end: number, includeEnd = true): {
  count: number;
  average: number | null;
  peakToPeak: number | null;
  coverage: [number, number] | null;
} {
  let count = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  let first = Infinity;
  let last = -Infinity;
  for (let i = 0; i < response.frequencies_hz.length; i++) {
    const f = response.frequencies_hz[i];
    const db = response.spl_db[i];
    if (!(f >= start && f <= end) || (!includeEnd && f === end) || !Number.isFinite(db)) continue;
    sum += db;
    count++;
    min = Math.min(min, db);
    max = Math.max(max, db);
    first = Math.min(first, f);
    last = Math.max(last, f);
  }
  return {
    count,
    average: count ? sum / count : null,
    peakToPeak: first < last ? max - min : null,
    coverage: count ? [first, last] : null
  };
}

function measuredBins(response: FrequencyResponseData): Map<number, number> {
  const bins = new Map<number, number>();
  response.frequencies_hz.forEach((f, i) => {
    if (f > 0 && Number.isFinite(f)) bins.set(f, bins.has(f) ? NaN : response.spl_db[i]);
  });
  return bins;
}

export function matchedResponses(left: FrequencyResponseData, right: FrequencyResponseData): {
  left: FrequencyResponseData;
  right: FrequencyResponseData;
} {
  const a = measuredBins(left);
  const b = measuredBins(right);
  const frequencies_hz = [...a.keys()]
    .filter(f => Number.isFinite(a.get(f)) && Number.isFinite(b.get(f)))
    .sort((x, y) => x - y);
  function aligned(bins: Map<number, number>): FrequencyResponseData {
    return { frequencies_hz, spl_db: frequencies_hz.map(f => bins.get(f)!), phase_degrees: [] };
  }
  return { left: aligned(a), right: aligned(b) };
}
