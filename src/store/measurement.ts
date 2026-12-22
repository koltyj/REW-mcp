import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StoredMeasurement, MeasurementMetadata } from '../types/index.js';
import { clearTestData, dataRoot, writeJson } from './local-files.js';

const captures = join(dataRoot, 'captures');
const validId = /^[a-zA-Z0-9_-]{1,180}$/;

type Manifest = Pick<StoredMeasurement, 'id' | 'metadata' | 'measurement_uuid' | 'timestamp'> & {
  data_type: 'combined' | 'frequency_response' | 'impulse_response';
  frequency_range_hz: [number, number];
};

class MeasurementStore {
  generateId(metadata: MeasurementMetadata): string {
    const prefix = `${metadata.speaker_id}_${metadata.condition}`.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
    return `${prefix.slice(0, 100)}_${randomUUID()}`;
  }

  store(measurement: StoredMeasurement, originalExport?: string): void {
    const { id, metadata, measurement_uuid, timestamp, frequency_response, impulse_response } = measurement;
    if (!validId.test(id)) throw new Error('Invalid capture ID');
    const frequencies = frequency_response.frequencies_hz;
    const manifest: Manifest = {
      id, metadata, measurement_uuid, timestamp,
      data_type: !impulse_response ? 'frequency_response' : frequencies.length ? 'combined' : 'impulse_response',
      frequency_range_hz: frequencies.length ? [frequencies[0], frequencies[frequencies.length - 1]] : [0, 0],
    };

    mkdirSync(captures, { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(join(captures, '.pending-'));
    try {
      writeJson(join(staging, 'manifest.json'), manifest);
      writeJson(join(staging, 'measurement.json'), measurement);
      if (originalExport !== undefined) {
        writeFileSync(join(staging, 'original.txt'), originalExport, { flag: 'wx', mode: 0o600 });
      }
      renameSync(staging, join(captures, id));
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  get(id: string, projectId?: string): StoredMeasurement | undefined {
    if (!this.has(id)) return undefined;
    const measurement = JSON.parse(readFileSync(join(captures, id, 'measurement.json'), 'utf8')) as StoredMeasurement;
    if (measurement.id !== id) throw new Error(`Capture ID mismatch for ${id}`);
    if (projectId !== undefined && measurement.metadata.project_id !== projectId) return undefined;
    return measurement;
  }

  has(id: string): boolean {
    return validId.test(id) && existsSync(join(captures, id, 'measurement.json'));
  }

  getAll(): StoredMeasurement[] {
    return this.ids().map(id => this.get(id)!);
  }

  getBySpeaker(speakerId: string): StoredMeasurement[] {
    return this.getAll().filter(m => m.metadata.speaker_id === speakerId);
  }

  getByCondition(condition: string): StoredMeasurement[] {
    return this.getAll().filter(m => m.metadata.condition === condition);
  }

  private ids(): string[] {
    if (!existsSync(captures)) return [];
    return readdirSync(captures, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validId.test(entry.name))
      .map(entry => entry.name);
  }

  list(): Array<Manifest & Pick<MeasurementMetadata, 'speaker_id' | 'condition'>> {
    return this.ids().map(id => {
      const manifest = JSON.parse(readFileSync(join(captures, id, 'manifest.json'), 'utf8')) as Manifest;
      if (manifest.id !== id) throw new Error(`Capture manifest ID mismatch for ${id}`);
      return { ...manifest, speaker_id: manifest.metadata.speaker_id, condition: manifest.metadata.condition };
    });
  }

  clear(): void {
    clearTestData('captures');
  }

  get count(): number {
    return this.ids().length;
  }
}

export const measurementStore = new MeasurementStore();
