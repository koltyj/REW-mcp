import { rmSync } from 'node:fs';
import { afterAll, vi } from 'vitest';
import { testRoot } from './src/store/local-files.js';

if (!testRoot) throw new Error('Missing isolated REW test directory');
vi.stubEnv('REW_MCP_DATA_DIR', testRoot);
afterAll(() => rmSync(testRoot, { recursive: true, force: true }));
