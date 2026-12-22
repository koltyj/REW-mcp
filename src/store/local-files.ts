import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const testRoot = process.env.VITEST ? mkdtempSync(join(tmpdir(), 'rew-mcp-')) : undefined;

export const dataRoot = testRoot ?? resolve(process.env.REW_MCP_DATA_DIR || join(homedir(), '.rew-mcp'));

export function clearTestData(collection: 'captures' | 'sessions'): void {
  if (!testRoot) throw new Error('Only temporary test records can be cleared');
  rmSync(join(testRoot, collection), { recursive: true, force: true });
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, (_key, part: unknown) => {
    if (typeof part === 'number' && !Number.isFinite(part)) {
      throw new Error('Cannot save a non-finite measurement value');
    }
    return part;
  }), { flag: 'wx', mode: 0o600 });
}
