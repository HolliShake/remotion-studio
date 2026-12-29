#!/usr/bin/env node
/**
 * stdio → Streamable HTTP bridge, for MCP clients that only launch local
 * commands. No dependencies (Node 20+).
 *
 *   REMOTIONSTUDIO_MCP_TOKEN=mcp_… node bin/remotionstudio-mcp.mjs [--check]
 *   REMOTIONSTUDIO_URL defaults to http://localhost:3000
 */
import { createInterface } from 'node:readline';

const token = process.env.REMOTIONSTUDIO_MCP_TOKEN;
const base = process.env.REMOTIONSTUDIO_URL ?? 'http://localhost:3000';
const endpoint = new URL('/api/mcp', base);

if (!token) {
  console.error('Set REMOTIONSTUDIO_MCP_TOKEN (copy it from AI settings in the studio).');
  process.exit(1);
}

const send = async (message) => {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(message),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.slice(0, 300)}`);
  if (!body.trim()) return []; // notifications are only acknowledged
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    return body
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)));
  }
  return [JSON.parse(body)].flat();
};

if (process.argv.includes('--check')) {
  try {
    const [reply] = await send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    if (!reply?.result) throw new Error(reply?.error?.message ?? 'No result.');
    console.log(`Connected to ${endpoint.origin}: ${reply.result.tools.length} tools.`);
  } catch (error) {
    console.error(`Connection failed: ${error.message}`);
    process.exitCode = 1;
  }
} else {
  const pending = new Set();
  const forward = async (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    try {
      for (const reply of await send(message)) process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch (error) {
      if (message.id === undefined) return;
      const failure = { code: -32000, message: error.message };
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: failure })}\n`,
      );
    }
  };
  // Requests run concurrently, so a long wait_for_job does not block pings.
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const task = forward(line).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
}
