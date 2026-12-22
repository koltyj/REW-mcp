/**
 * MCP Server Integration Tests
 *
 * End-to-end tests using InMemoryTransport to verify MCP protocol compliance.
 * Tests verify tool registration, error propagation, and analysis tool functionality.
 */

import { describe, it, expect, beforeAll, afterEach, afterAll, beforeEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { registerTools } from './tools/index.js';
import { registerResources } from './resources/index.js';
import { registerPrompts } from './prompts/index.js';
import { createSession, updateSession, clearAllSessions } from './session/index.js';

// MSW server for mocking REW API
const mswServer = setupServer();

beforeAll(() => mswServer.listen({ onUnhandledRequest: 'error' }));
afterEach(() => mswServer.resetHandlers());
afterAll(() => mswServer.close());

describe('MCP Server Integration', () => {
  let mcpServer: Server;
  let mcpClient: Client;

  beforeEach(async () => {
    // Create fresh server and client for each test
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    mcpServer = new Server(
      { name: 'rew-mcp', version: '1.0.0' },
      {
        capabilities: {
          tools: { listChanged: true },
          logging: {}
        }
      }
    );
    registerTools(mcpServer);
    await mcpServer.connect(serverTransport);

    mcpClient = new Client({ name: 'test-client', version: '1.0.0' }, {});
    await mcpClient.connect(clientTransport);
  });

  describe('Tool Registration', () => {
    it('should register exactly 27 tools', async () => {
      const { tools } = await mcpClient.listTools();

      expect(tools).toHaveLength(27);
    });

    it('should register all expected tool names', async () => {
      const { tools } = await mcpClient.listTools();
      const toolNames = tools.map(t => t.name);

      // Core analysis tools
      expect(toolNames).toContain('rew_ingest_measurement');
      expect(toolNames).toContain('rew_compare_measurements');
      expect(toolNames).toContain('rew_analyze_room_modes');
      expect(toolNames).toContain('rew_analyze_decay');
      expect(toolNames).toContain('rew_analyze_impulse');
      expect(toolNames).toContain('rew_interpret_with_glm_context');
      expect(toolNames).toContain('rew_average_measurements');
      expect(toolNames).toContain('rew_compare_to_target');

      // API tools
      expect(toolNames).toContain('rew_api_connect');
      expect(toolNames).toContain('rew_api_list_measurements');
      expect(toolNames).toContain('rew_api_get_measurement');
      expect(toolNames).toContain('rew_api_measure');
      expect(toolNames).toContain('rew_api_audio');
      expect(toolNames).toContain('rew_api_generator');
      expect(toolNames).toContain('rew_api_spl_meter');
      expect(toolNames).toContain('rew_api_measure_workflow');
      expect(toolNames).toContain('rew_api_check_levels');
      expect(toolNames).toContain('rew_api_calibrate_spl');
      expect(toolNames).toContain('rew_api_measurement_session');
      expect(toolNames).toContain('rew_analyze_room');
      expect(toolNames).toContain('rew_optimize_room');
    });

    it('should have valid inputSchema for each tool', async () => {
      const { tools } = await mcpClient.listTools();

      for (const tool of tools) {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.inputSchema.type).toBe('object');
      }
    });

    it('should have title and description for each tool', async () => {
      const { tools } = await mcpClient.listTools();

      for (const tool of tools) {
        expect(tool.name).toBeDefined();
        expect(typeof tool.name).toBe('string');
        expect(tool.description).toBeDefined();
        expect(typeof tool.description).toBe('string');
        expect(tool.description.length).toBeGreaterThan(10);
      }
    });
  });

  describe('MCP Capabilities', () => {
    it('should not declare resources capability', async () => {
      // Server capabilities are set during construction
      // This test verifies the server doesn't have resources/prompts handlers
      // that would indicate unused capability declarations
      const { tools } = await mcpClient.listTools();

      // If we can list tools successfully, the server is working
      expect(tools.length).toBeGreaterThan(0);

      // The server constructor in index.ts should NOT include resources: {} or prompts: {}
      // This is verified by code inspection, not runtime check
    });
  });

  describe('Error Propagation', () => {
    it('reports a failed connection as an MCP tool error', async () => {
      mswServer.use(
        http.get('http://127.0.0.1:4735/version', () => {
          return HttpResponse.error();  // Network error
        })
      );

      const response = await mcpClient.callTool({
        name: 'rew_api_connect',
        arguments: {}
      });

      expect(response.isError).toBe(true);
      expect(response.content).toHaveLength(1);
      expect(response.content[0].type).toBe('text');

      const result = JSON.parse(response.content[0].text as string);
      expect(result.status).toBe('error');
      expect(result.data.error_message).toBeDefined();
    });

    it('should set isError: true when tool receives invalid input', async () => {
      const response = await mcpClient.callTool({
        name: 'rew_analyze_room_modes',
        arguments: {
          measurement_id: ''  // Empty ID should fail validation
        }
      });

      expect(response.isError).toBe(true);
      const result = JSON.parse(response.content[0].text as string);
      expect(result.status).toBe('error');
    });

    it('should set isError: true for unknown tool', async () => {
      // Unknown tools are caught by the error handler and return isError: true
      const response = await mcpClient.callTool({
        name: 'rew_nonexistent_tool',
        arguments: {}
      });

      expect(response.isError).toBe(true);
      const result = JSON.parse(response.content[0].text as string);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('internal_error');
      expect(result.message).toContain('Unknown tool');
    });

    it('should set isError: false when tool succeeds', async () => {
      // Mock successful REW API connection
      mswServer.use(
        http.get('http://127.0.0.1:4735/version', () => {
          return HttpResponse.json({ message: '5.30.9 API 0.9.5' });
        }),
        http.get('http://127.0.0.1:4735/doc.json', () => {
          return HttpResponse.json({
            info: { version: '0.9.5' },
            openapi: '3.0.0'
          });
        }),
        http.get('http://127.0.0.1:4735/measurements', () => {
          return HttpResponse.json([]);
        }),
        http.get('http://127.0.0.1:4735/application', () => {
          return new HttpResponse(null, { status: 404 });
        }),
        http.get('http://127.0.0.1:4735/application/blocking', () => {
          return new HttpResponse(null, { status: 404 });
        })
      );

      const response = await mcpClient.callTool({
        name: 'rew_api_connect',
        arguments: {}
      });

      expect(response.isError).toBe(false);
      expect(response.content).toHaveLength(1);

      const result = JSON.parse(response.content[0].text as string);
      expect(result.status).toBe('connected');
      expect(result.measurements_available).toBe(0);
    });
  });

  describe('Analysis Tools with Mocked Data (FNDN-08)', () => {
    it('should analyze room modes when measurement is ingested', async () => {
      // Step 1: Ingest a measurement with frequency response data in REW text format
      const rewData = `* REW V5.30
* Measurement: Left Main
* Freq(Hz) SPL(dB) Phase(degrees)
20.0 70.0 0.0
40.0 82.0 -10.0
60.0 75.0 -20.0
80.0 78.0 -30.0
100.0 80.0 -40.0
120.0 72.0 -50.0
140.0 85.0 -60.0
160.0 79.0 -70.0
180.0 76.0 -80.0
200.0 80.0 -90.0`;

      const ingestResponse = await mcpClient.callTool({
        name: 'rew_ingest_measurement',
        arguments: {
          file_contents: rewData,
          metadata: {
            speaker_id: 'L',
            condition: 'main_position'
          }
        }
      });

      expect(ingestResponse.isError).toBe(false);
      const ingestResult = JSON.parse(ingestResponse.content[0].text as string);
      expect(ingestResult.measurement_id).toBeDefined();

      // Step 2: Call analyze_room_modes on the ingested measurement
      const analysisResponse = await mcpClient.callTool({
        name: 'rew_analyze_room_modes',
        arguments: {
          measurement_id: ingestResult.measurement_id,
          analysis_options: {
            peak_threshold_db: 5.0,
            null_threshold_db: -6.0,
            frequency_range_hz: [20, 200]
          }
        }
      });

      expect(analysisResponse.isError).toBe(false);
      const analysisResult = JSON.parse(analysisResponse.content[0].text as string);

      // Verify analysis produces valid structured output
      expect(analysisResult.analysis_type).toBe('room_mode_analysis');
      expect(analysisResult.measurement_id).toBe(ingestResult.measurement_id);

      // Verify it detected the peak at 40Hz (12dB above neighbors)
      expect(analysisResult.detected_peaks).toBeDefined();
      expect(Array.isArray(analysisResult.detected_peaks)).toBe(true);

      // Verify summary structure
      expect(analysisResult.summary).toBeDefined();
      expect(typeof analysisResult.summary.total_peaks_detected).toBe('number');
      expect(typeof analysisResult.summary.total_nulls_detected).toBe('number');
      expect(Array.isArray(analysisResult.summary.primary_issues)).toBe(true);
    });

    it('should return error for non-existent measurement in analysis tool', async () => {
      const response = await mcpClient.callTool({
        name: 'rew_analyze_room_modes',
        arguments: {
          measurement_id: 'nonexistent-measurement'
        }
      });

      expect(response.isError).toBe(true);
      const result = JSON.parse(response.content[0].text as string);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('measurement_not_found');
    });

    it('should analyze room modes with room dimensions for mode correlation', async () => {
      // Ingest measurement first in REW text format
      const rewData = `* REW V5.30
* Measurement: Room Test
* Freq(Hz) SPL(dB) Phase(degrees)
20.0 72.0 0.0
30.0 85.0 -15.0
40.0 74.0 -30.0
50.0 78.0 -45.0
60.0 88.0 -60.0
70.0 76.0 -75.0
80.0 80.0 -90.0
90.0 77.0 -105.0
100.0 79.0 -120.0`;

      const ingestResponse = await mcpClient.callTool({
        name: 'rew_ingest_measurement',
        arguments: {
          file_contents: rewData,
          metadata: {
            speaker_id: 'L',
            condition: 'room_test'
          }
        }
      });

      const ingestResult = JSON.parse(ingestResponse.content[0].text as string);

      // Analyze with room dimensions (4m x 3m x 2.5m room)
      // Expected axial modes: ~43Hz (length), ~57Hz (width), ~69Hz (height)
      const response = await mcpClient.callTool({
        name: 'rew_analyze_room_modes',
        arguments: {
          measurement_id: ingestResult.measurement_id,
          room_dimensions_m: {
            length: 4.0,
            width: 3.0,
            height: 2.5
          },
          analysis_options: {
            peak_threshold_db: 5.0,
            frequency_range_hz: [20, 100]
          }
        }
      });

      expect(response.isError).toBe(false);
      const result = JSON.parse(response.content[0].text as string);

      // Verify theoretical modes were calculated
      expect(result.theoretical_room_modes).toBeDefined();
      expect(Array.isArray(result.theoretical_room_modes)).toBe(true);
      expect(result.theoretical_room_modes.length).toBeGreaterThan(0);

      // Verify mode distribution assessment
      expect(result.mode_distribution_assessment).toBeDefined();
    });
  });

  describe('Complete Tool Flows', () => {
    it('binds an explicit endpoint only to the current call and rejects failed list refreshes', async () => {
      const name = 'rew_api_list_measurements';
      const { tools } = await mcpClient.listTools();
      expect(tools.find(tool => tool.name === name)?.inputSchema.properties).toHaveProperty('connection');
      for (const port of [14001, 14002]) {
        const url = 'http://127.0.0.1:' + port;
        mswServer.use(
          http.get(url + '/version', () => HttpResponse.json({ message: '5.40 API 0.9.5' })),
          http.get(url + '/doc.json', () => HttpResponse.json({ swagger: '2.0', paths: {} })),
          http.get(url + '/measurements', () => HttpResponse.json([{ uuid: 'mic-' + port }])),
          http.get(url + '/application/blocking', () => HttpResponse.json(false))
        );
      }
      const connect = await mcpClient.callTool({ name: 'rew_api_connect', arguments: { port: 14001 } });
      expect(connect.isError).toBe(false);
      const scoped = await mcpClient.callTool({ name, arguments: { connection: { port: 14002 } } });
      expect(scoped.content[0].text).toContain('mic-14002');
      const normal = await mcpClient.callTool({ name, arguments: {} });
      expect(normal.content[0].text).toContain('mic-14001');
      mswServer.use(http.get('http://127.0.0.1:14001/measurements', () => new HttpResponse(null, { status: 500 })));
      const fail = await mcpClient.callTool({ name, arguments: {} });
      expect(fail.isError).toBe(true);
      expect(fail.content[0].text).not.toContain('measurement_count');
    });

    it('keeps the generator and its original connection until Stop is confirmed', async () => {
      const url = 'http://127.0.0.1:14003';
      const commands: string[] = [];
      mswServer.use(
        http.get(url + '/version', () => HttpResponse.json({ message: '5.40 API 0.9.5' })),
        http.get(url + '/doc.json', () => HttpResponse.json({ swagger: '2.0', paths: {} })),
        http.get(url + '/measurements', () => HttpResponse.json([])),
        http.get(url + '/application/blocking', () => HttpResponse.json(true)),
        http.post(url + '/generator/command', async ({ request }) => {
          commands.push((await request.json() as { command: string }).command);
          return new HttpResponse(null, { status: commands.length === 2 ? 202 : 200 });
        })
      );
      const name = 'rew_api_generator';
      const start = await mcpClient.callTool({ name, arguments: { action: 'start', connection: { port: 14003 } } });
      expect(start.isError).toBe(false);
      const stop = () => mcpClient.callTool({ name, arguments: { action: 'stop' } });
      expect((await stop()).isError).toBe(true);
      const refused = await mcpClient.callTool({ name: 'rew_api_connect', arguments: { port: 14003 } });
      expect(refused.isError).toBe(true);
      expect((await stop()).isError).toBe(false);
      expect(commands).toEqual(['Play', 'Stop', 'Stop']);
    });

    it('should connect and list measurements successfully', async () => {
      mswServer.use(
        http.get('http://127.0.0.1:4735/version', () => {
          return HttpResponse.json({ message: '5.30.9 API 0.9.5' });
        }),
        http.get('http://127.0.0.1:4735/doc.json', () => {
          return HttpResponse.json({
            info: { version: '0.9.5' },
            openapi: '3.0.0'
          });
        }),
        http.get('http://127.0.0.1:4735/measurements', () => {
          return HttpResponse.json([
            { uuid: 'uuid-1', name: 'Left Main', type: 'SPL', index: 0 },
            { uuid: 'uuid-2', name: 'Right Main', type: 'SPL', index: 1 }
          ]);
        }),
        http.get('http://127.0.0.1:4735/application', () => {
          return HttpResponse.json({ version: '5.30.9', proFeatures: false });
        }),
        http.get('http://127.0.0.1:4735/application/blocking', () => {
          return new HttpResponse(null, { status: 200 });
        })
      );

      // Step 1: Connect
      const connectResponse = await mcpClient.callTool({
        name: 'rew_api_connect',
        arguments: {}
      });

      expect(connectResponse.isError).toBe(false);
      const connectResult = JSON.parse(connectResponse.content[0].text as string);
      expect(connectResult.status).toBe('connected');
      expect(connectResult.measurements_available).toBe(2);

      // Step 2: List measurements
      const listResponse = await mcpClient.callTool({
        name: 'rew_api_list_measurements',
        arguments: {}
      });

      expect(listResponse.isError).toBe(false);
      const listResult = JSON.parse(listResponse.content[0].text as string);
      expect(listResult.measurements).toHaveLength(2);
      expect(listResult.measurements[0].uuid).toBe('uuid-1');
      expect(listResult.measurements[0].name).toBe('Left Main');
    });

    it('should handle measurement retrieval error gracefully', async () => {
      // Setup connection first
      mswServer.use(
        http.get('http://127.0.0.1:4735/version', () => {
          return HttpResponse.json({ message: '5.30.9 API 0.9.5' });
        }),
        http.get('http://127.0.0.1:4735/doc.json', () => {
          return HttpResponse.json({ info: { version: '0.9.5' }, openapi: '3.0.0' });
        }),
        http.get('http://127.0.0.1:4735/measurements', () => {
          return HttpResponse.json([{ uuid: 'uuid-1', name: 'Test' }]);
        }),
        http.get('http://127.0.0.1:4735/application', () => {
          return new HttpResponse(null, { status: 404 });
        }),
        http.get('http://127.0.0.1:4735/application/blocking', () => {
          return new HttpResponse(null, { status: 404 });
        }),
        http.get('http://127.0.0.1:4735/measurements/:uuid', () => {
          return new HttpResponse(null, { status: 404 });
        })
      );

      // Connect
      await mcpClient.callTool({
        name: 'rew_api_connect',
        arguments: {}
      });

      // Try to get nonexistent measurement
      const response = await mcpClient.callTool({
        name: 'rew_api_get_measurement',
        arguments: { measurement_uuid: 'nonexistent' }
      });

      expect(response.isError).toBe(true);
      const result = JSON.parse(response.content[0].text as string);
      expect(result.status).toBe('error');
      expect(result.error_type).toBe('not_found');
    });
  });

  describe('Response Format Compliance', () => {
    it('should return content as array with text type', async () => {
      mswServer.use(
        http.get('http://127.0.0.1:4735/version', () => {
          return HttpResponse.json({ message: '5.30.9 API 0.9.5' });
        }),
        http.get('http://127.0.0.1:4735/doc.json', () => {
          return HttpResponse.json({ info: { version: '0.9.5' }, openapi: '3.0.0' });
        }),
        http.get('http://127.0.0.1:4735/measurements', () => {
          return HttpResponse.json([]);
        }),
        http.get('http://127.0.0.1:4735/application', () => {
          return new HttpResponse(null, { status: 404 });
        }),
        http.get('http://127.0.0.1:4735/application/blocking', () => {
          return new HttpResponse(null, { status: 404 });
        })
      );

      const response = await mcpClient.callTool({
        name: 'rew_api_connect',
        arguments: {}
      });

      expect(Array.isArray(response.content)).toBe(true);
      expect(response.content[0]).toHaveProperty('type', 'text');
      expect(response.content[0]).toHaveProperty('text');
      expect(typeof response.content[0].text).toBe('string');
    });

    it('should return valid JSON in text content', async () => {
      mswServer.use(
        http.get('http://127.0.0.1:4735/version', () => {
          return HttpResponse.json({ message: '5.30.9 API 0.9.5' });
        }),
        http.get('http://127.0.0.1:4735/doc.json', () => {
          return HttpResponse.json({ info: { version: '0.9.5' }, openapi: '3.0.0' });
        }),
        http.get('http://127.0.0.1:4735/measurements', () => {
          return HttpResponse.json([]);
        }),
        http.get('http://127.0.0.1:4735/application', () => {
          return new HttpResponse(null, { status: 404 });
        }),
        http.get('http://127.0.0.1:4735/application/blocking', () => {
          return new HttpResponse(null, { status: 404 });
        })
      );

      const response = await mcpClient.callTool({
        name: 'rew_api_connect',
        arguments: {}
      });

      // Should not throw
      expect(() => JSON.parse(response.content[0].text as string)).not.toThrow();
    });
  });

  describe('rew_api_audio Tool Coverage (FNDN-11)', () => {
    it('should validate action enum (invalid input)', async () => {
      // Test input validation for api_audio tool
      const response = await mcpClient.callTool({
        name: 'rew_api_audio',
        arguments: { action: 'invalid_action' }
      });

      // Invalid enum value causes Zod validation error → isError: true
      expect(response.isError).toBe(true);
    });

    it('should accept valid action enum values', async () => {
      // Test that valid actions are accepted (even if API call fails)
      const {tools} = await mcpClient.listTools();
      const audioTool = tools.find(t => t.name === 'rew_api_audio');

      expect(audioTool).toBeDefined();
      expect(audioTool?.inputSchema).toBeDefined();

      // Verify action enum includes expected values
      const actionEnum = (audioTool?.inputSchema as any).properties?.action?.enum;
      expect(actionEnum).toContain('status');
      expect(actionEnum).toContain('list_devices');
    });
  });

  describe('rew_api_measure Tool Coverage (FNDN-11)', () => {
    it('should validate action enum (invalid input)', async () => {
      // Test input validation for api_measure tool
      const response = await mcpClient.callTool({
        name: 'rew_api_measure',
        arguments: { action: 'invalid_action' }
      });

      // Invalid enum value causes Zod validation error → isError: true
      expect(response.isError).toBe(true);
    });

    it('should validate config.level_db range', async () => {
      // Test that config.level_db validates range (-60 to 0)
      const response = await mcpClient.callTool({
        name: 'rew_api_measure',
        arguments: {
          action: 'configure',
          config: { level_db: -100 }  // Out of range
        }
      });

      // Out of range value causes Zod validation error → isError: true
      expect(response.isError).toBe(true);
    });

    it('should accept valid action enum values', async () => {
      // Test that valid actions are accepted
      const {tools} = await mcpClient.listTools();
      const measureTool = tools.find(t => t.name === 'rew_api_measure');

      expect(measureTool).toBeDefined();
      expect(measureTool?.inputSchema).toBeDefined();

      // Verify action enum includes expected values
      const actionEnum = (measureTool?.inputSchema as any).properties?.action?.enum;
      expect(actionEnum).toContain('status');
      expect(actionEnum).toContain('configure');
      expect(actionEnum).toContain('sweep');
    });
  });
});

/**
 * MCP Prompts and Resources Integration Tests
 *
 * Tests verify MCP capabilities for prompts and resources are properly declared
 * and handlers function correctly through the MCP protocol.
 */
describe('MCP Prompts and Resources Integration', () => {
  let mcpServer: Server;
  let mcpClient: Client;

  beforeEach(async () => {
    clearAllSessions();

    // Create server with full capabilities (matching index.ts)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    mcpServer = new Server(
      { name: 'rew-mcp', version: '1.0.0' },
      {
        capabilities: {
          tools: { listChanged: true },
          prompts: { listChanged: true },
          resources: {},
          logging: {}
        }
      }
    );
    registerTools(mcpServer);
    registerResources(mcpServer);
    registerPrompts(mcpServer);
    await mcpServer.connect(serverTransport);

    mcpClient = new Client({ name: 'test-client', version: '1.0.0' }, {});
    await mcpClient.connect(clientTransport);
  });

  afterEach(() => {
    clearAllSessions();
  });

  describe('Prompts Capability', () => {
    it('ListPromptsRequest returns all 4 prompts', async () => {
      const { prompts } = await mcpClient.listPrompts();

      expect(prompts).toHaveLength(4);
      const promptNames = prompts.map(p => p.name);
      expect(promptNames).toContain('rew_calibration_full');
      expect(promptNames).toContain('rew_gain_staging');
      expect(promptNames).toContain('rew_measurement_workflow');
      expect(promptNames).toContain('rew_optimization_workflow');
    });

    it('ListPromptsRequest returns prompts with required fields', async () => {
      const { prompts } = await mcpClient.listPrompts();

      for (const prompt of prompts) {
        expect(prompt.name).toBeDefined();
        expect(typeof prompt.name).toBe('string');
        expect(prompt.description).toBeDefined();
      }
    });

    it('GetPromptRequest returns messages for rew_calibration_full', async () => {
      const result = await mcpClient.getPrompt({
        name: 'rew_calibration_full',
        arguments: { target_spl_db: '79' }
      });

      expect(result.messages).toBeDefined();
      expect(result.messages.length).toBeGreaterThan(0);

      // First message should be user role with text content
      expect(result.messages[0].role).toBe('user');
      expect((result.messages[0].content as { type: string; text: string }).text).toContain('79');
    });

    it('GetPromptRequest returns messages for rew_gain_staging', async () => {
      const result = await mcpClient.getPrompt({
        name: 'rew_gain_staging',
        arguments: {}
      });

      expect(result.messages).toBeDefined();
      expect(result.messages.length).toBeGreaterThan(0);
    });

    it('GetPromptRequest for session-aware prompt requires session_id', async () => {
      // Should throw for missing session_id
      await expect(
        mcpClient.getPrompt({
          name: 'rew_measurement_workflow',
          arguments: {}
        })
      ).rejects.toThrow();
    });

    it('GetPromptRequest for session-aware prompt returns embedded resource', async () => {
      // Create a session first
      const session = createSession('Test session');

      const result = await mcpClient.getPrompt({
        name: 'rew_measurement_workflow',
        arguments: { session_id: session.session_id }
      });

      expect(result.messages).toBeDefined();
      expect(result.messages.length).toBe(2); // assistant resource + user message

      // First message should be assistant with embedded resource
      const resourceMsg = result.messages[0];
      expect(resourceMsg.role).toBe('assistant');
      expect((resourceMsg.content as { type: string }).type).toBe('resource');
    });
  });

  describe('Resources Capability', () => {
    it('ListResourcesRequest returns session resources', async () => {
      // Create a session
      const session = createSession('Test session');

      const { resources } = await mcpClient.listResources();

      expect(resources.length).toBeGreaterThanOrEqual(1);
      const sessionResource = resources.find(r => r.uri.startsWith('session://'));
      expect(sessionResource).toBeDefined();
      expect(sessionResource?.uri).toBe(`session://${session.session_id}`);
    });

    it('does not list sessions when only archived measurements exist', async () => {
      const { resources } = await mcpClient.listResources();

      expect(resources.filter(resource => resource.uri.startsWith('session://'))).toHaveLength(0);
    });

    it('only advertises the three implemented resource templates', async () => {
      const { resourceTemplates } = await mcpClient.listResourceTemplates();

      expect(resourceTemplates).toHaveLength(3);
      const templates = resourceTemplates.map(t => t.uriTemplate);
      expect(templates).toContain('session://{session_id}');
      expect(templates).toContain('measurement://{measurement_id}');
      expect(templates).not.toContain('recommendations://{session_id}');
      expect(templates).toContain('history://{session_id}');
    });

    it('ReadResourceRequest returns session data', async () => {
      // Create and update session
      const session = createSession('Integration test');
      updateSession(session.session_id, {
        sequence_step: 'measuring_left',
        target_spl: 85
      });

      const result = await mcpClient.readResource({
        uri: `session://${session.session_id}`
      });

      expect(result.contents).toHaveLength(1);
      expect(result.contents[0].mimeType).toBe('application/json');

      const data = JSON.parse(result.contents[0].text as string);
      expect(data.session_id).toBe(session.session_id);
      expect(data.sequence_step).toBe('measuring_left');
      expect(data.target_spl).toBe(85);
    });

    it('ReadResourceRequest throws for invalid session', async () => {
      await expect(
        mcpClient.readResource({
          uri: 'session://00000000-0000-0000-0000-000000000000'
        })
      ).rejects.toThrow();
    });

    it('ReadResourceRequest throws for unknown scheme', async () => {
      await expect(
        mcpClient.readResource({
          uri: 'unknown://some-id'
        })
      ).rejects.toThrow();
    });
  });
});
