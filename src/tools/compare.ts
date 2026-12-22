import { z } from 'zod';
import { CaptureContextSchema } from '../store/metadata.js';
import { measurementStore } from '../store/measurement.js';
import { bandStats, lowestConfidence, matchedResponses } from '../analysis/frequency-bands.js';
import type {
  ToolResponse, FrequencyBandAnalysis, ComparisonType, AssessmentVerdict, ConfidenceLevel, StoredMeasurement
} from '../types/index.js';
import { tuiEventBus } from '../events/index.js';

export const CompareInputSchema = z.object({
  project_id: CaptureContextSchema.shape.project_id,
  measurement_ids: z.array(z.string().min(1)).min(2).max(10)
    .refine(ids => new Set(ids).size === ids.length, 'Provide distinct measurement IDs'),
  comparison_type: z.enum(['before_after', 'placement_comparison', 'lr_symmetry', 'with_without_sub']),
  reference_measurement_id: z.string().min(1).optional(),
  frequency_range_hz: z.tuple([
    z.number().min(1).max(30000),
    z.number().min(1).max(30000)
  ]).refine(([low, high]) => low < high && low < 20000 && high > 20,
    'Choose an increasing range that overlaps 20 to 20000 Hz').optional()
});

export type CompareInput = z.infer<typeof CompareInputSchema>;

interface Assessment {
  verdict: AssessmentVerdict;
  confidence: ConfidenceLevel;
  improvement_score: number | null;
  summary: {
    bands_improved: number;
    bands_regressed: number;
    bands_unchanged: number;
    bands_unavailable: number;
  };
}

export interface CompareResult {
  comparison_id: string;
  comparison_type: ComparisonType;
  reference_measurement_id: string;
  measurements_compared: Array<{ id: string; role: string; condition: string }>;
  frequency_band_analysis: FrequencyBandAnalysis[];
  candidate_assessments: Array<Assessment & { comparison_measurement_id: string }>;
  overall_assessment: Assessment;
  analysis_confidence: ConfidenceLevel;
  analysis_limitations: string[];
}

const bands: Array<[string, number, number]> = [
  ['Deep Bass', 20, 60],
  ['Bass', 60, 200],
  ['Lower Midrange', 200, 500],
  ['Midrange', 500, 2000],
  ['Upper Midrange', 2000, 6000],
  ['Treble', 6000, 20000]
];

function assessBand(delta: number | null): AssessmentVerdict {
  if (delta === null) return 'unavailable';
  if (delta < -3) return 'improved';
  if (delta < -1.5) return 'slightly_improved';
  if (delta > 3) return 'regressed';
  if (delta > 1.5) return 'slightly_regressed';
  return 'unchanged';
}

function comparePair(
  reference: StoredMeasurement,
  candidate: StoredMeasurement,
  [min, max]: [number, number] = [20, 20000]
): FrequencyBandAnalysis[] {
  const pair = matchedResponses(reference.frequency_response, candidate.frequency_response);
  const rows: FrequencyBandAnalysis[] = [];
  for (const [name, start, end] of bands) {
    const low = Math.max(start, min);
    const high = Math.min(end, max);
    if (low >= high) continue;
    const includeEnd = high === max || high === 20000;
    const a = bandStats(pair.left, low, high, includeEnd);
    const b = bandStats(pair.right, low, high, includeEnd);
    const delta = a.peakToPeak === null || b.peakToPeak === null ? null : b.peakToPeak - a.peakToPeak;
    rows.push({
      reference_measurement_id: reference.id,
      comparison_measurement_id: candidate.id,
      band_name: name,
      frequency_range_hz: [low, high],
      matched_range_hz: a.coverage,
      matched_bins: a.count,
      reference_avg_db: delta === null ? null : a.average,
      comparison_avg_db: delta === null ? null : b.average,
      reference_peak_to_peak_db: a.peakToPeak,
      comparison_peak_to_peak_db: b.peakToPeak,
      peak_to_peak_delta_db: delta,
      reference_variance_db: a.peakToPeak,
      comparison_variance_db: b.peakToPeak,
      variance_delta_db: delta,
      level_delta_db: delta === null ? null : b.average! - a.average!,
      assessment: assessBand(delta),
      assessment_reason: delta === null
        ? 'At least two shared frequency bins are required.'
        : `Peak-to-peak range changed by ${delta.toFixed(1)} dB.`
    });
  }
  return rows;
}

function summarize(rows: FrequencyBandAnalysis[], sourceConfidence: ConfidenceLevel): Assessment {
  const improved = rows.filter(b => b.assessment === 'improved' || b.assessment === 'slightly_improved').length;
  const regressed = rows.filter(b => b.assessment === 'regressed' || b.assessment === 'slightly_regressed').length;
  const unchanged = rows.filter(b => b.assessment === 'unchanged').length;
  const available = improved + regressed + unchanged;
  let verdict: AssessmentVerdict;
  if (!available) verdict = 'unavailable';
  else if (improved > regressed * 2) verdict = 'improved';
  else if (improved > regressed) verdict = 'slightly_improved';
  else if (regressed > improved * 2) verdict = 'regressed';
  else if (regressed > improved) verdict = 'slightly_regressed';
  else if (improved > 0) verdict = 'mixed';
  else verdict = 'unchanged';

  const coverage = !available ? 'uncertain' : available < rows.length ? 'low'
    : rows.some(b => b.matched_bins < 10) ? 'medium' : 'high';
  return {
    verdict,
    confidence: lowestConfidence(sourceConfidence, coverage),
    improvement_score: available ? (improved + 0.5 * unchanged) / available : null,
    summary: {
      bands_improved: improved,
      bands_regressed: regressed,
      bands_unchanged: unchanged,
      bands_unavailable: rows.length - available
    }
  };
}

export async function executeCompare(input: CompareInput): Promise<ToolResponse<CompareResult>> {
  try {
    const validated = CompareInputSchema.parse(input);
    const measurements: StoredMeasurement[] = [];
    for (const id of validated.measurement_ids) {
      const measurement = measurementStore.get(id, validated.project_id);
      if (!measurement) {
        return { status: 'error', error_type: 'measurement_not_found', message: `Measurement '${id}' not found` };
      }
      measurements.push(measurement);
    }
    if (new Set(measurements.map(m => m.metadata.project_id)).size > 1) {
      return { status: 'error', error_type: 'validation_error', message: 'Choose measurements from one project.' };
    }
    const refId = validated.reference_measurement_id ?? validated.measurement_ids[0];
    const reference = measurements.find(m => m.id === refId);
    if (!reference) {
      return { status: 'error', error_type: 'validation_error', message: 'Reference measurement ID not in measurement_ids list' };
    }
    const rows: FrequencyBandAnalysis[] = [];
    const candidates: CompareResult['candidate_assessments'] = [];
    const limitations = measurements.flatMap(m => m.data_quality.warnings.map(w => `${m.id}: ${w.message}`));
    for (const candidate of measurements) {
      if (candidate === reference) continue;
      const pairRows = comparePair(reference, candidate, validated.frequency_range_hz);
      rows.push(...pairRows);
      const confidence = lowestConfidence(reference.data_quality.confidence, candidate.data_quality.confidence);
      const assessment = summarize(pairRows, confidence);
      candidates.push({ comparison_measurement_id: candidate.id, ...assessment });
      const missing = pairRows.filter(b => b.assessment === 'unavailable').map(b => b.band_name);
      if (missing.length) {
        limitations.push(`${candidate.id} shares fewer than two bins with ${refId} in ${missing.join(', ')}.`);
      }
    }
    const overall = summarize(rows, lowestConfidence(...candidates.map(c => c.confidence)));
    const result: CompareResult = {
      comparison_id: `comp_${Date.now()}`,
      comparison_type: validated.comparison_type,
      reference_measurement_id: refId,
      measurements_compared: measurements.map(m => ({
        id: m.id,
        role: m === reference ? 'reference' : 'comparison',
        condition: m.metadata.condition
      })),
      frequency_band_analysis: rows,
      candidate_assessments: candidates,
      overall_assessment: overall,
      analysis_confidence: overall.confidence,
      analysis_limitations: limitations
    };
    tuiEventBus.emit('analysis:comparison_complete', result);
    return { status: 'success', data: result };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`
      };
    }
    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}
