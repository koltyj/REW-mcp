#!/usr/bin/env node

/**
 * REW MCP Server
 * 
 * Model Context Protocol server for Room EQ Wizard measurement analysis.
 * 
 * Entry point: Sets up the MCP server and connects via stdio transport.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerTools } from './tools/index.js';
import { registerResources } from './resources/index.js';
import { registerPrompts } from './prompts/index.js';
import { startBridge, stopBridge } from './bridge/index.js';

/**
 * Create and start the MCP server
 */
async function main() {
  // Create server instance
  // Per MCP spec 2025-06-18: capabilities should declare specific options
  const server = new Server(
    {
      name: 'rew-mcp',
      version: '2.0.0'
    },
    {
      capabilities: {
        tools: {},
        prompts: {},
        resources: {}
      }
    }
  );

  // Register all tools
  const shutdownTools = registerTools(server);

  // Register all resources
  registerResources(server);

  // Register all prompts
  registerPrompts(server);

  // Log server start
  server.onerror = (error) => {
    console.error('[MCP Error]', error);
  };

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      await shutdownTools();
    } catch (error) {
      console.error('Check REW and stop any playback manually.', error);
      process.exitCode = 1;
    } finally {
      await stopBridge();
      await server.close();
    }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', shutdown);
  server.onclose = shutdown;

  // Connect via stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('REW MCP Server running on stdio');

  startBridge().catch((err: Error) => {
    console.error('[TUI Bridge] Failed to start:', err.message);
  });
}

// Start the server
main().catch((error) => {
  console.error('Fatal error starting server:', error);
  process.exit(1);
});
