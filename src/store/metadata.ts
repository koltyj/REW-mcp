import { z } from 'zod';

const label = z.string().trim().min(1);
const coordinate = z.number().finite();

export const CaptureContextSchema = z.object({
  project_id: label.optional(),
  room_revision: label.optional(),
  layout_id: label.optional(),
  mic_position_id: label.optional(),
  mic_pose: z.object({
    x_m: coordinate,
    y_m: coordinate,
    z_m: coordinate,
    yaw_deg: coordinate.optional(),
    pitch_deg: coordinate.optional(),
    roll_deg: coordinate.optional(),
  }).strict().optional(),
  captured_at: z.string().datetime({ offset: true }).optional(),
  settings: z.record(z.unknown()).optional(),
}).strict();

export type CaptureContext = z.infer<typeof CaptureContextSchema>;

export const MeasurementMetadataSchema = CaptureContextSchema.extend({
  speaker_id: z.enum(['L', 'R', 'C', 'Sub', 'Combined', 'LFE', 'SL', 'SR', 'RL', 'RR']),
  condition: z.string().regex(/^[a-zA-Z0-9_]+$/, 'Condition must be alphanumeric with underscores'),
  notes: z.string().max(1000).optional(),
});
