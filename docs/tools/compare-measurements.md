# rew_compare_measurements

Compare each candidate with the same reference. Use the capture IDs returned by ingest or API fetch. These IDs identify stored captures even if two measurements have the same title.

## Inputs

| Field | Meaning |
| --- | --- |
| `measurement_ids` | Two to ten distinct capture IDs from one project. |
| `comparison_type` | `before_after`, `placement_comparison`, `lr_symmetry` or `with_without_sub`. All four use the same level and response range calculations. |
| `reference_measurement_id` | Optional ID in the list. Defaults to the first ID. |
| `frequency_range_hz` | Optional increasing pair within 1 to 30,000 Hz. The requested range must overlap the analysis bands between 20 and 20,000 Hz. |
| `project_id` | Optional check that all captures belong to this project. |

For example, compare two speaker positions with the original position using the same microphone location.

```json
{
  "measurement_ids": ["baseline", "near_wall", "forward"],
  "reference_measurement_id": "baseline",
  "project_id": "studio",
  "comparison_type": "placement_comparison",
  "frequency_range_hz": [40, 200]
}
```

## Reading the result

`measurements_compared` identifies the reference and candidates. Each entry in `candidate_assessments` gives one candidate's verdict, score, confidence and counts. Use `frequency_band_analysis` to inspect the underlying measurements. Every row names both capture IDs.

The six bands start at 20, 60, 200, 500, 2,000 and 6,000 Hz. They end at the next boundary or 20,000 Hz. The tool clips each band to the requested range. A shared boundary belongs to the higher band. The last band includes the upper limit.

Each pair uses only distinct frequencies present exactly once in both captures with finite SPL values. The tool skips unmatched samples and never interpolates or extrapolates. `frequency_range_hz` shows the requested part of a band. `matched_range_hz` and `matched_bins` show what the two captures share. If a band has fewer than two shared frequencies, its assessment is `unavailable` and its level and range statistics are `null`. For curves with different grids, export both using the same frequency spacing.

| Field | Calculation in dB |
| --- | --- |
| `reference_avg_db`, `comparison_avg_db` | Arithmetic mean at the shared frequencies |
| `level_delta_db` | Candidate mean minus reference mean |
| `reference_peak_to_peak_db`, `comparison_peak_to_peak_db` | Highest minus lowest level at the shared frequencies |
| `peak_to_peak_delta_db` | Candidate peak-to-peak range minus reference range |

For compatibility, `reference_variance_db`, `comparison_variance_db` and `variance_delta_db` repeat the peak-to-peak values. These aliases do not represent statistical variance.

## Scoring and limitations

A smaller peak-to-peak range counts as smoother. Changes up to 1.5 dB count as unchanged. A change above 1.5 dB and up to 3 dB counts as slight. Larger changes count as improved or regressed. A constant level shift affects only `level_delta_db`.

`overall_assessment` counts every candidate and band pair once. Each improved pair scores 1, each unchanged pair 0.5 and each regressed pair 0. The score averages these values across available pairs. `bands_unavailable` records how many pairs were excluded. If no pair qualifies, the verdict is `unavailable`, confidence is `uncertain` and the score is `null`.

Confidence cannot exceed the weaker input's confidence. Fewer than ten shared bins in a band caps confidence at medium, missing bands cap it at low, and a candidate with no comparable bands makes overall confidence uncertain. `analysis_limitations` lists source warnings and identifies missing coverage by candidate.

A smoother range alone does not establish a closer match to a target, better stereo imaging, or successful subwoofer integration. Use `rew_analyze_room` with separate channel captures for the stereo assessment.

Invalid ranges, repeated IDs, mixed projects and a reference outside the list return `validation_error`. Missing captures and IDs outside the requested project return `measurement_not_found`.
