import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { REWApiClient } from './rew-client.js';

it('times out when headers arrive but the body stalls', async () => {
  let wroteHeaders = false;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{');
    wroteHeaders = true;
    // Deliberately never end the body.
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Could not open local test socket');
    const client = new REWApiClient({ timeout: 500, port: address.port });
    await expect(client.listMeasurements({ requireVerifiedIds: true }))
      .rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(wroteHeaders).toBe(true);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}, 3000);
