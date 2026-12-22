/**
 * Session Resource Handler
 *
 * Provides read access to session state via MCP Resources.
 * URI scheme: session://{session_id}
 */

import { getSession, listActiveSessions, type SessionState } from '../session/index.js';

export type SessionResourceData = SessionState;

export function readSessionResource(sessionId: string): SessionResourceData {
  return getSession(sessionId);
}

/**
 * List all active session resources for dynamic resource list
 *
 * @returns Array of resource descriptors for active sessions
 */
export function listSessionResources(): Array<{
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}> {
  const sessions = listActiveSessions();
  return sessions.map((session) => ({
    uri: `session://${session.session_id}`,
    name: `Session ${session.session_id.substring(0, 8)}`,
    description: `Measurement session created at ${new Date(session.created_at).toISOString()}, step: ${session.sequence_step}`,
    mimeType: 'application/json',
  }));
}
