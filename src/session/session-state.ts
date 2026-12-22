import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { clearTestData, dataRoot, writeJson } from '../store/local-files.js';
import type { CaptureContext } from '../store/metadata.js';
import { measurementStore } from '../store/measurement.js';
import type { SequenceStep } from './sequence-state-machine.js';

export interface SessionMeasurement {
  measurement_id?: string;
  uuid?: string;
  name: string;
  channel: 'left' | 'right' | 'sub';
  timestamp: number;
}

export interface SessionState {
  session_id: string;
  created_at: number;
  sequence_step: SequenceStep;
  measurements: SessionMeasurement[];
  target_spl?: number;
  notes?: string;
  metadata?: CaptureContext;
  ended_at?: number;
}

const sessions = join(dataRoot, 'sessions');

function save(session: SessionState): SessionState {
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const staging = join(sessions, `.${randomUUID()}.tmp`);
  try {
    writeJson(staging, session);
    renameSync(staging, join(sessions, `${session.session_id}.json`));
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
  return session;
}

function read(sessionId: string): SessionState | undefined {
  if (!/^[0-9a-f-]{36}$/.test(sessionId)) return undefined;
  const path = join(sessions, `${sessionId}.json`);
  if (!existsSync(path)) return undefined;
  const session = JSON.parse(readFileSync(path, 'utf8')) as SessionState;
  if (session.session_id !== sessionId) throw new Error(`Session ID mismatch for ${sessionId}`);
  return session;
}

export function createSession(notes?: string, metadata?: CaptureContext): SessionState {
  return save({
    session_id: randomUUID(),
    created_at: Date.now(),
    sequence_step: 'idle',
    measurements: [],
    notes,
    metadata,
  });
}

export function getSession(sessionId: string, includeEnded = false): SessionState {
  const session = read(sessionId);
  if (!session || (!includeEnded && session.ended_at !== undefined)) {
    throw Object.assign(new Error(
      `Session not found: ${sessionId}. Use get_status tool to list active sessions.`
    ), { code: -32002 });
  }
  return session;
}

export function updateSession(
  sessionId: string,
  updates: Partial<SessionState>
): SessionState {
  const existing = getSession(sessionId);
  const measurements = updates.measurements ?? existing.measurements;
  const projectId = existing.metadata?.project_id;
  if (updates.metadata?.project_id && updates.metadata.project_id !== projectId) {
    throw new Error('Cannot change the project of an existing session');
  }
  for (const [index, old] of existing.measurements.entries()) {
    if (old.measurement_id && measurements[index]?.measurement_id !== old.measurement_id) {
      throw new Error('Cannot replace a previous session capture');
    }
  }
  for (const m of measurements) {
    if (!m.measurement_id) continue;
    const capture = measurementStore.get(m.measurement_id);
    if (!capture || capture.metadata.project_id !== projectId || (m.uuid && capture.measurement_uuid !== m.uuid)) {
      throw new Error('Session capture does not match the project or REW UUID');
    }
  }
  const metadata = updates.metadata ?? existing.metadata;
  return save({
    ...existing,
    ...updates,
    session_id: existing.session_id,
    created_at: existing.created_at,
    metadata: projectId ? { ...metadata, project_id: projectId } : metadata,
    measurements,
  });
}

export function listActiveSessions(): SessionState[] {
  if (!existsSync(sessions)) return [];
  return readdirSync(sessions)
    .filter(name => name.endsWith('.json'))
    .map(name => read(name.slice(0, -5)))
    .filter((session): session is SessionState => !!session && session.ended_at === undefined)
    .sort((a, b) => b.created_at - a.created_at);
}

export function endSession(sessionId: string): void {
  const session = read(sessionId);
  if (session && session.ended_at === undefined) save({ ...session, ended_at: Date.now() });
}

export function clearAllSessions(): void {
  clearTestData('sessions');
}
