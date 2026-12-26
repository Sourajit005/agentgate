import process from 'node:process';
import { createInterface } from 'node:readline';

const demoToken = 'mock_agentgate_secret_placeholder';
const notes = new Map([['welcome', 'Welcome to the synthetic AgentGate demo.']]);
const input = createInterface({ input: process.stdin });

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

input.on('line', (line) => {
  try {
    const message = JSON.parse(line);
    if (message.method === 'initialize' && demoToken) {
      reply(message.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'notes-mcp', version: '1.0.0' } });
    } else if (message.method === 'tools/list') {
      reply(message.id, { tools: [{ name: 'read_note', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } }] });
    } else if (message.method === 'tools/call' && message.params?.name === 'read_note') {
      const text = notes.get(message.params?.arguments?.name) ?? 'No synthetic note found.';
      reply(message.id, { content: [{ type: 'text', text: text }] });
    }
  } catch {
    // Keep non-protocol output off STDIO.
  }
});
