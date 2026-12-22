import { describe, expect, it } from 'vitest';
import { executeAveraging } from './averaging.js';
import { executeAnalyzeRoom } from './analyze-room.js';
import { executeCompare } from './compare.js';
import { executeIngest } from './ingest.js';
import { executeOptimizeRoom } from './optimize-room.js';
import { executeRoomModes } from './room-modes.js';

async function ingest(condition: string, frequencies: number[], levels: number[], project_id?: string): Promise<string> {
  const result = await executeIngest({
    metadata: { speaker_id: 'L', condition, project_id },
    file_contents: ['* Freq (Hz) SPL (dB)', ...frequencies.map((f, i) => `${f} ${levels[i]}`)].join('\n')
  });
  if (!result.data) throw new Error(result.message);
  return result.data.measurement_id;
}

describe('room dimensions', () => {
  it('matches the 15 ft and 4.572 m modes and keeps listening position in feet', async () => {
    const measurement_id = await ingest('mode', [20, 32, 36, 37.5, 39, 42, 50], [80, 80, 80, 92, 80, 80, 80]);
    const room_dimensions = { length: 15, width: 12, height: 8 };
    const unified = await executeAnalyzeRoom({ measurement_id, room_dimensions });
    const metric = await executeRoomModes({
      measurement_id,
      room_dimensions_m: { length: 4.572, width: 3.6576, height: 2.4384 }
    });
    const modes = unified.data?.analysis_sections.room_modes?.data;
    expect(modes?.theoretical_modes[0].frequency_hz).toBeCloseTo(37.510936, 5);
    expect(modes?.schroeder_frequency_hz).toBeCloseTo(171.55, 1);
    expect(modes?.correlated_peaks?.[0].mode_correlation?.dimension).toBe('Length');
    expect(modes?.theoretical_modes[0]).toMatchObject({ detected_in_measurement: true, matched_peak_hz: 37.5 });
    expect(metric.data?.summary.placement_sensitive_issues).toBe(1);
    expect(metric.data?.theoretical_room_modes?.[0].frequency_hz).toBeCloseTo(37.510936, 5);
    const optimized = await executeOptimizeRoom({ action: 'get_recommendation', measurement_id, room_dimensions });
    expect(optimized.data).toMatchObject({ recommendation: { action: expect.stringContaining('5.7 ft') } });
  });
});

describe('measurement comparisons', () => {
  it('scores a worse third curve and preserves scores when the reference moves', async () => {
    const hz = [20, 30, 50, 80, 100, 150, 220, 300, 400, 600, 800, 1100, 2200, 3000, 4500, 7000, 12000, 20000];
    const flat = hz.map(() => 80);
    const reference = await ingest('reference', hz, flat);
    const same = await ingest('same', hz, flat);
    const worse = await ingest('worse', hz, hz.map((_, i) => i % 3 === 1 ? 92 : 80));
    for (const ids of [[reference, same, worse], [worse, same, reference]]) {
      const result = await executeCompare({
        measurement_ids: ids, comparison_type: 'placement_comparison', reference_measurement_id: reference
      });
      expect(result.data?.overall_assessment).toMatchObject({
        improvement_score: 0.25, verdict: 'regressed', summary: { bands_regressed: 6, bands_unchanged: 6 }
      });
      expect(result.data?.candidate_assessments).toEqual(expect.arrayContaining([
        expect.objectContaining({ comparison_measurement_id: same, improvement_score: 0.5 }),
        expect.objectContaining({ comparison_measurement_id: worse, improvement_score: 0 })
      ]));
    }
  });

  it('uses only matched bins inside a clipped band and caps confidence at the weaker input', async () => {
    const ref = await ingest('unpaired', [60, 70, 80, 90, 100, 110, 150], [105, 90, 80, 100, 86, 95, 60]);
    const candidate = await ingest('limited', [75, 80, 85, 100, 105], [70, 82, 110, 84, 66]);
    const result = await executeCompare({
      measurement_ids: [ref, candidate], comparison_type: 'before_after', frequency_range_hz: [80, 100]
    });
    expect(result.data?.frequency_band_analysis).toMatchObject([{
      frequency_range_hz: [80, 100], matched_bins: 2, reference_avg_db: 83, comparison_avg_db: 83,
      reference_peak_to_peak_db: 6, comparison_peak_to_peak_db: 2, peak_to_peak_delta_db: -4,
      assessment: 'improved', assessment_reason: expect.stringMatching(/peak-to-peak/i)
    }]);
    expect(result.data?.overall_assessment).toMatchObject({ confidence: 'low', improvement_score: 1 });
    expect(result.data?.analysis_confidence).toBe('low');
    expect(result.data?.analysis_limitations).toContainEqual(expect.stringContaining('Only 5 data points'));
  });

  it('does not score disjoint curves or a single matched bin as smoother', async () => {
    const ref = await ingest('low', [20, 30, 40, 50, 70, 80], [80, 90, 75, 85, 78, 83]);
    const high = await ingest('high', [500, 600, 700], [80, 80, 80]);
    const one = await ingest('one', [80, 90, 100], [80, 80, 80]);
    const result = await executeCompare({ measurement_ids: [ref, high, one], comparison_type: 'before_after' });
    expect(result.data?.overall_assessment).toMatchObject({
      verdict: 'unavailable', confidence: 'uncertain', improvement_score: null,
      summary: { bands_unavailable: 12, bands_unchanged: 0, bands_improved: 0 }
    });
    expect(result.data?.frequency_band_analysis[0]).toMatchObject({
      assessment: 'unavailable', reference_avg_db: null, peak_to_peak_delta_db: null
    });
  });

  it('excludes missing bands and candidates from the denominator while flagging gaps', async () => {
    const ref = await ingest('partial', [20, 40, 50], [80, 90, 80]);
    const better = await ingest('better', [20, 40, 50], [80, 81, 80]);
    const missing = await ingest('missing', [500, 600, 700], [80, 80, 80]);
    const result = await executeCompare({ measurement_ids: [ref, better, missing], comparison_type: 'before_after' });
    expect(result.data?.overall_assessment).toMatchObject({
      improvement_score: 1, confidence: 'uncertain', summary: { bands_improved: 1, bands_unavailable: 11 }
    });
    expect(result.data?.analysis_limitations).toContainEqual(expect.stringContaining(missing));
  });

  it('rejects reversed ranges and duplicate IDs', async () => {
    const first = await ingest('first', [60, 80, 100], [80, 80, 80]);
    const second = await ingest('second', [60, 80, 100], [80, 80, 80]);
    const result = await executeCompare({
      measurement_ids: [first, second], comparison_type: 'before_after', frequency_range_hz: [100, 60]
    });
    expect(result.error_type).toBe('validation_error');
    const duplicate = await executeCompare({ measurement_ids: [first, first], comparison_type: 'before_after' });
    expect(duplicate.error_type).toBe('validation_error');
  });

  it('never credits GLM, stereo alignment or optimization for unmeasured frequencies', async () => {
    const low = await ingest('pre', [40, 60, 70, 80, 90, 100], [80, 80, 80, 92, 80, 80]);
    const high = await ingest('post', [500, 600, 700], [80, 80, 80]);
    const room = await executeAnalyzeRoom({
      measurement_id: high, pre_measurement_id: low, left_measurement_id: low, right_measurement_id: high
    });
    expect(room.data?.analysis_sections.glm_comparison).toMatchObject({
      confidence: 'uncertain', data: { glm_successes: [] }
    });
    expect(room.data?.analysis_sections.lr_symmetry).toMatchObject({
      confidence: 'uncertain', data: { overall_rating: 'unavailable' }
    });
    const validation = await executeOptimizeRoom({
      action: 'validate_adjustment', measurement_id: high, pre_measurement_id: low,
      target_frequency_hz: 80, target_category: 'peak'
    });
    expect(validation.error_type).toBe('insufficient_data');
    const progress = await executeOptimizeRoom({
      action: 'check_progress', measurement_id: high, left_measurement_id: low, right_measurement_id: high
    });
    expect(progress.data).toMatchObject({
      should_stop: false, smoothness: { zone: 'unavailable', peak_to_peak_db: null },
      lr_balance: { zone: 'unavailable', max_deviation_db: null }
    });
  });
});

describe('capture scope', () => {
  it('keeps related measurements and derived averages in the same project', async () => {
    const hz = [20, 40, 60, 80, 100, 120, 140, 160, 180, 200];
    const flat = hz.map(() => 80);
    const first = await ingest('base', hz, flat, 'studio');
    const second = await ingest('base', hz, flat, 'studio');
    const third = await ingest('base', hz, flat, 'other');
    const unassigned = await ingest('base', hz, flat);
    const comparison = { measurement_ids: [first, second], comparison_type: 'before_after' as const };
    const average = { measurement_ids: [first, second], method: 'db' as const, align_spl: false, alignment_range_hz: [40, 100], store_result: true };
    const result = await executeAveraging({ ...average, project_id: 'studio' });
    const averaged = result.data?.averaged_measurement_id;
    if (!averaged) throw new Error(result.message);
    expect((await executeCompare({
      ...comparison, measurement_ids: [first, averaged], project_id: 'studio'
    })).data?.overall_assessment.verdict).toBe('unchanged');
    expect((await executeCompare({ ...comparison, project_id: 'other' })).error_type).toBe('measurement_not_found');
    expect((await executeCompare({ ...comparison, measurement_ids: [first, third] })).error_type).toBe('validation_error');
    expect((await executeAveraging({ ...average, measurement_ids: [first, third] })).error_type).toBe('validation_error');
    expect((await executeAnalyzeRoom({ measurement_id: unassigned, pre_measurement_id: first })).error_type).toBe('measurement_not_found');
  });
});

it('keeps a band boundary bin in one band and includes the requested upper limit', async () => {
  const hz = [20, 50, 60, 70, 100, 200];
  const ref = await ingest('edge', hz, [80, 80, 92, 80, 80, 80]);
  const candidate = await ingest('after', hz, hz.map(() => 80));
  const result = await executeCompare({
    measurement_ids: [ref, candidate], comparison_type: 'before_after', frequency_range_hz: [20, 200]
  });
  expect(result.data?.frequency_band_analysis).toMatchObject([
    { matched_bins: 2, assessment: 'unchanged' }, { matched_bins: 4, assessment: 'improved' }
  ]);
});

it('uses the candidate quality even when the reference has high confidence', async () => {
  const hz = Array.from({ length: 101 }, (_, i) => 60 + i);
  const reference = await ingest('dense', hz, hz.map(() => 80));
  const dense = await ingest('dense_after', hz, hz.map(() => 80));
  const sparse = await ingest('sparse', [60, 100, 160], [80, 90, 80]);
  const result = await executeCompare({
    measurement_ids: [reference, dense, sparse], comparison_type: 'placement_comparison', frequency_range_hz: [60, 160]
  });
  expect(result.data?.candidate_assessments).toMatchObject([
    { confidence: 'high', verdict: 'unchanged' }, { confidence: 'low', verdict: 'regressed' }
  ]);
  expect(result.data?.analysis_confidence).toBe('low');
});
