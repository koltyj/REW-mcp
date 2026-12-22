import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import type { StoredMeasurement } from '../types/index.js';

export const RoomDimensionsFeetSchema = z.object({
  length: z.number().positive().max(100 / 0.3048),
  width: z.number().positive().max(100 / 0.3048),
  height: z.number().positive().max(20 / 0.3048)
});

export function getRelatedMeasurement(primary: StoredMeasurement, id: string): StoredMeasurement | undefined {
  const candidate = measurementStore.get(id);
  return candidate?.metadata?.project_id === primary.metadata?.project_id ? candidate : undefined;
}
