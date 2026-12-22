/**
 * Tool: rew_api_connect
 * 
 * Connect to a running REW instance's REST API.
 * REW must be launched with -api flag or have API enabled in preferences.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { createREWApiClient, REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';

// Input schema
export const ApiConnectInputSchema = z.object({
  port: z.number().int().min(1025).max(65535).default(4735)
    .describe('REW API port (default 4735)'),
  timeout_ms: z.number().int().min(1000).max(60000).default(10000)
    .describe('Connection timeout in milliseconds'),
  host: z.string().regex(/^(?:[a-z0-9][a-z0-9.-]*|\[[0-9a-f:]+\])$/i, 'Use a hostname or IP address').default('127.0.0.1')
    .describe('Host address (default localhost)')
});

export type ApiConnectInput = z.infer<typeof ApiConnectInputSchema>;

export interface ApiConnectResult {
  status: 'connected' | 'error';
  rew_version?: string;
  api_version?: string;
  api_version_supported?: boolean;
  compatibility_warning?: string;
  measurements_available: number;
  api_capabilities: {
    pro_features: boolean;
    blocking_mode: boolean;
    blocking_enabled?: boolean;
  };
  error_message?: string;
  diagnostics?: {
    server_responding: boolean;
    openapi_available: boolean;
    api_version?: string;
    tested_url: string;
  };
}

// Store active client connection
let activeClient: REWApiClient | null = null;
const scopedClient = new AsyncLocalStorage<REWApiClient>();

export async function withApiConnection<T>(input: unknown, run: () => Promise<T>, bound?: REWApiClient): Promise<T> {
  if (input === undefined) return bound ? scopedClient.run(bound, run) : run();
  const { host, port, timeout_ms } = ApiConnectInputSchema.strict().parse(input);
  const client = createREWApiClient({ host, port, timeout: timeout_ms });
  if (bound) {
    if (client.endpoint !== bound.endpoint) throw new Error('Use the original REW endpoint to stop or check playback.');
    return scopedClient.run(bound, run);
  }
  try {
    await client.healthCheck();
    const status = await client.connect();
    if (!status.connected) throw new Error(status.error_message ?? 'Cannot connect to REW');
    return await scopedClient.run(client, run);
  } finally {
    client.disconnect();
  }
}

/**
 * Get the active API client (for use by other tools)
 */
export function getActiveApiClient(): REWApiClient | null {
  return scopedClient.getStore() ?? activeClient;
}

/**
 * Execute API connect tool
 */
export async function executeApiConnect(input: ApiConnectInput): Promise<ToolResponse<ApiConnectResult>> {
  try {
    // Validate input
    const validated = ApiConnectInputSchema.parse(input);

    const candidate = createREWApiClient({
      host: validated.host,
      port: validated.port,
      timeout: validated.timeout_ms
    });

    const testedUrl = `http://${validated.host}:${validated.port}`;

    // First run a health check to get diagnostics
    const healthCheck = await candidate.healthCheck();

    // Attempt full connection
    const connectionStatus = await candidate.connect();

    if (!connectionStatus.connected) {
      activeClient?.disconnect();
      activeClient = null;
      return {
        status: 'error',
        error_type: 'connection_error',
        message: connectionStatus.error_message ?? 'Could not connect to REW',
        data: {
          status: 'error',
          api_version: connectionStatus.api_version,
          api_version_supported: connectionStatus.api_version_supported,
          compatibility_warning: connectionStatus.compatibility_warning,
          measurements_available: 0,
          api_capabilities: {
            pro_features: false,
            blocking_mode: false
          },
          error_message: connectionStatus.error_message || 'Failed to connect to REW API',
          diagnostics: {
            server_responding: healthCheck.server_responding,
            openapi_available: healthCheck.openapi_available,
            api_version: healthCheck.api_version,
            tested_url: testedUrl
          }
        }
      };
    }

    activeClient?.disconnect();
    activeClient = candidate;
    const connectResult = {
      status: 'success' as const,
      data: {
        status: 'connected' as const,
        rew_version: connectionStatus.rew_version,
        api_version: connectionStatus.api_version,
        api_version_supported: connectionStatus.api_version_supported,
        compatibility_warning: connectionStatus.compatibility_warning,
        measurements_available: connectionStatus.measurements_available,
        api_capabilities: connectionStatus.api_capabilities,
        diagnostics: {
          server_responding: true,
          openapi_available: healthCheck.openapi_available,
          api_version: healthCheck.api_version,
          tested_url: testedUrl
        }
      }
    };

    tuiEventBus.emit('health:rew_connected', {
      rew_version: connectResult.data.rew_version,
      measurements_available: connectResult.data.measurements_available,
      api_capabilities: connectResult.data.api_capabilities,
      diagnostics: connectResult.data.diagnostics,
    });

    return connectResult;

  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check that port and timeout values are within valid ranges'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check server logs for details'
    };
  }
}
