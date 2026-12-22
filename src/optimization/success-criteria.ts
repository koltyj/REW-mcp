import { bandStats, matchedResponses } from '../analysis/frequency-bands.js';
import type { StoredMeasurement, FrequencyResponseData } from '../types/index.js';

export type SuccessZone = 'good' | 'acceptable' | 'needs_work' | 'unavailable';

export interface ZoneEvaluation {
  zone: SuccessZone;
  peak_to_peak_db: number | null;
  variance_db: number | null;
  target_db: number;
  message: string;
}

export interface BalanceEvaluation {
  zone: SuccessZone;
  max_deviation_db: number | null;
  target_db: number;
  message: string;
}

export interface SuccessCriteriaResult {
  smoothness: ZoneEvaluation;
  lr_balance: BalanceEvaluation;
  sub_integration: ZoneEvaluation;
  overall_zone: SuccessZone;
  should_stop: boolean;
  progress_summary: string;
  limitation_note?: string;
}

export interface SuccessCriteriaOptions {
  leftMeasurement?: StoredMeasurement;
  rightMeasurement?: StoredMeasurement;
  subMeasurement?: StoredMeasurement;
}

export function evaluateSuccessCriteria(
  measurement: StoredMeasurement,
  options: SuccessCriteriaOptions = {}
): SuccessCriteriaResult {
  const { leftMeasurement, rightMeasurement, subMeasurement } = options;

  // Evaluate smoothness (primary metric)
  const smoothness = evaluateRange(measurement.frequency_response, 200, 3);

  // Evaluate L/R balance (if separate measurements provided)
  const lr_balance = evaluateLRBalance(leftMeasurement, rightMeasurement);

  // Evaluate sub integration (if sub measurement provided)
  const crossover = subMeasurement
    ? matchedResponses(measurement.frequency_response, subMeasurement.frequency_response).left
    : measurement.frequency_response;
  const sub_integration = evaluateRange(crossover, 100, 4);

  // Determine overall zone (worst of the three)
  const overall_zone = smoothness.zone === 'unavailable' ? 'unavailable'
    : getWorstZone([smoothness.zone, lr_balance.zone, sub_integration.zone]);

  // Determine if optimization should stop
  const should_stop = smoothness.zone === 'good';

  // Generate progress summary
  const progress_summary = generateProgressSummary(smoothness, lr_balance, sub_integration);

  // Generate limitation note if applicable
  const limitation_note = generateLimitationNote(smoothness, measurement);

  return {
    smoothness,
    lr_balance,
    sub_integration,
    overall_zone,
    should_stop,
    progress_summary,
    limitation_note
  };
}

// ============================================================================
// Zone Evaluations
// ============================================================================

function evaluateRange(fr: FrequencyResponseData, endHz: number, target_db: number): ZoneEvaluation {
  const range = bandStats(fr, 40, endHz).peakToPeak;
  const values = { target_db, peak_to_peak_db: range, variance_db: range };
  if (range === null) {
    return { ...values, zone: 'unavailable', message: `Insufficient data between 40 and ${endHz} Hz.` };
  }
  const measured = `${range.toFixed(1)} dB peak-to-peak`;
  if (range <= target_db) {
    const message = endHz === 100 ? `Smooth crossover region at ${measured}.`
      : `Within target at ${measured}. Further gains will be marginal.`;
    return { ...values, zone: 'good', message };
  }
  const zone = range <= target_db + 2 ? 'acceptable' : 'needs_work';
  const prefix = zone === 'acceptable' ? 'Close to target. ' : '';
  return { ...values, zone, message: `${prefix}${measured}. The target is ${target_db} dB peak-to-peak.` };
}

/**
 * Evaluate L/R balance.
 */
function evaluateLRBalance(
  leftMeasurement?: StoredMeasurement,
  rightMeasurement?: StoredMeasurement
): BalanceEvaluation {
  if (!leftMeasurement || !rightMeasurement) {
    return {
      zone: 'unavailable',
      max_deviation_db: null,
      target_db: 1,
      message: 'L/R measurements not provided - skipping balance evaluation'
    };
  }

  const max_deviation_db = calculateLRDeviation(leftMeasurement, rightMeasurement);
  const target_db = 1;
  if (max_deviation_db === null) {
    return { zone: 'unavailable', max_deviation_db, target_db, message: 'Insufficient shared frequencies between 40 and 200 Hz.' };
  }

  let zone: SuccessZone;
  let message: string;

  if (max_deviation_db <= 1) {
    zone = 'good';
    message = "Excellent balance (" + max_deviation_db.toFixed(1) + " dB deviation) - within +-" + target_db + " dB target";
  } else if (max_deviation_db <= 2) {
    zone = 'acceptable';
    message = "Good balance (" + max_deviation_db.toFixed(1) + " dB vs " + target_db + " dB goal) - slight adjustment may help";
  } else {
    zone = 'needs_work';
    message = max_deviation_db.toFixed(1) + " dB deviation - target is +-" + target_db + " dB for excellent imaging";
  }

  return { zone, max_deviation_db, target_db, message };
}

export function calculateLRDeviation(
  leftMeasurement: StoredMeasurement,
  rightMeasurement: StoredMeasurement
): number | null {
  const { left, right } = matchedResponses(leftMeasurement.frequency_response, rightMeasurement.frequency_response);
  let maxDeviation = 0;
  let count = 0;
  for (let i = 0; i < left.frequencies_hz.length; i++) {
    const frequency = left.frequencies_hz[i];
    if (frequency < 40 || frequency > 200) continue;
    count++;
    maxDeviation = Math.max(maxDeviation, Math.abs(left.spl_db[i] - right.spl_db[i]));
  }
  return count < 2 ? null : maxDeviation;
}

// ============================================================================
// Summary Helpers
// ============================================================================

/**
 * Get worst zone from multiple evaluations.
 */
function getWorstZone(zones: SuccessZone[]): SuccessZone {
  if (zones.includes('needs_work')) return 'needs_work';
  if (zones.includes('acceptable')) return 'acceptable';
  return 'good';
}

/**
 * Generate plain language progress summary.
 */
function generateProgressSummary(
  smoothness: ZoneEvaluation,
  lr_balance: BalanceEvaluation,
  sub_integration: ZoneEvaluation
): string {
  const parts: string[] = [];

  parts.push("Smoothness: " + capitalizeFirstLetter(smoothness.zone.replace('_', ' ')));

  parts.push("L/R Balance: " + capitalizeFirstLetter(lr_balance.zone.replace('_', ' ')));

  parts.push("Sub: " + capitalizeFirstLetter(sub_integration.zone.replace('_', ' ')));

  return parts.join('. ') + '.';
}

/**
 * Generate limitation note if target may not be achievable.
 */
function generateLimitationNote(
  smoothness: ZoneEvaluation,
  measurement: StoredMeasurement
): string | undefined {
  if (smoothness.zone === 'needs_work' && smoothness.peak_to_peak_db !== null && smoothness.peak_to_peak_db > 8) {
    // Check for persistent issues in frequency response
    const { frequencies_hz, spl_db } = measurement.frequency_response;

    // Find worst deviation in 40-200 Hz
    let worstDeviation = 0;
    let worstFrequency = 0;

    for (let i = 0; i < frequencies_hz.length; i++) {
      const freq = frequencies_hz[i];
      if (freq < 40 || freq > 200) continue;

      // Calculate local average
      const localAvg = calculateLocalAverage(frequencies_hz, spl_db, i);
      const deviation = Math.abs(spl_db[i] - localAvg);

      if (deviation > worstDeviation) {
        worstDeviation = deviation;
        worstFrequency = freq;
      }
    }

    if (worstDeviation > 10) {
      return "A 3 dB peak-to-peak target may not be achievable without treatment at " + worstFrequency.toFixed(0) + " Hz";
    }
  }

  return undefined;
}

/**
 * Calculate local average SPL around a frequency.
 */
function calculateLocalAverage(
  frequencies: number[],
  spl: number[],
  centerIndex: number
): number {
  const windowOctaves = 0.3;
  const centerFreq = frequencies[centerIndex];
  const minFreq = centerFreq / Math.pow(2, windowOctaves);
  const maxFreq = centerFreq * Math.pow(2, windowOctaves);

  let sum = 0;
  let count = 0;

  for (let i = 0; i < frequencies.length; i++) {
    if (i === centerIndex) continue;
    if (frequencies[i] >= minFreq && frequencies[i] <= maxFreq) {
      sum += spl[i];
      count++;
    }
  }

  return count > 0 ? sum / count : spl[centerIndex];
}

/**
 * Capitalize first letter of a string.
 */
function capitalizeFirstLetter(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
