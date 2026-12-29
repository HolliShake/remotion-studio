// Minimal MCP client for the studio's Streamable HTTP endpoint (stateless POST).
// Every studio operation in the teaser pipeline goes through this file.
import fs from 'node:fs/promises';

export const createMcpClient = async ({ url, token, log = () => {} }) => {
  let nextId = 1;

  const rpc = async (method, params) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    });
    if (!response.ok) throw new Error(`MCP ${method} → HTTP ${response.status}: ${await response.text()}`);
    const contentType = response.headers.get('content-type') ?? '';
    const raw = await response.text();
    let message;
    if (contentType.includes('text/event-stream')) {
      const datas = raw
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim());
      message = JSON.parse(datas[datas.length - 1]);
    } else {
      message = JSON.parse(raw);
    }
    if (message.error) throw new Error(`MCP ${method} → ${JSON.stringify(message.error)}`);
    return message.result;
  };

  await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'teaser-driver', version: '1.0.0' },
  });

  /** Calls a tool; throws on tool errors; returns the parsed text payload. */
  const call = async (name, args = {}) => {
    log(`→ ${name} ${JSON.stringify(args).slice(0, 120)}${JSON.stringify(args).length > 120 ? '…' : ''}`);
    const result = await rpc('tools/call', { name, arguments: args });
    const content = result.content ?? [];
    const textPart = content.find((part) => part.type === 'text');
    if (result.isError) throw new Error(`${name}: ${textPart?.text ?? 'tool error'}`);
    const text = textPart?.text ?? '';
    try {
      return { json: JSON.parse(text), content, text };
    } catch {
      return { json: null, content, text };
    }
  };

  /** Waits for a job (long-poll in chunks) and returns the final job view. */
  const wait = async (jobId, { timeoutSeconds = 60, maxMinutes = 40 } = {}) => {
    const deadline = Date.now() + maxMinutes * 60 * 1000;
    let afterSeq = 0;
    for (;;) {
      const { json } = await call('wait_for_job', { jobId, timeoutSeconds, afterSeq });
      for (const event of json.events) {
        if (['agent-message', 'status', 'render-progress', 'worker-finish'].includes(event.type)) {
          if (event.type !== 'render-progress' || event.value % 10 === 0) {
            log(`  [${event.type}] ${event.message ?? event.status ?? event.value ?? ''}`);
          }
        }
      }
      afterSeq = json.events.length ? json.events[json.events.length - 1].seq : afterSeq;
      if (!json.timedOut) return json.job;
      if (Date.now() > deadline) throw new Error(`Job ${jobId} did not finish in ${maxMinutes} minutes.`);
    }
  };

  const downloadToFile = async (jobId, file) => {
    const response = await fetch(`${url.replace(/\/api\/mcp$/, '')}/api/jobs/${jobId}/download`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`download → HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    await fs.writeFile(file, bytes);
    return bytes.length;
  };

  return { call, wait, downloadToFile, listTools: () => rpc('tools/list') };
};
