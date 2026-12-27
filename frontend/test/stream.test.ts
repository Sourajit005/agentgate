import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../src/api';

afterEach(() => vi.unstubAllGlobals());

test('reads a POST event stream across chunk boundaries and preserves stage order', async () => {
  const encoder = new TextEncoder();
  const parts = [
    'event: progress\r', '\ndata: {"stage":"static"}\r\n\r\n',
    'event: progress\ndata: {"stage":"checks"}\n\n',
    'event: report\ndata: {"checks":[],"report":{"auditId":"demo"}}\n\n',
  ];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })));
  const stages: string[] = [];
  const data = await api.scan({ kind: 'demo' }, s => stages.push(s));
  expect(stages).toEqual(['static', 'checks']);
  expect(data.report.auditId).toBe('demo');
});

test('a disconnected stream cannot produce a verified result', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('event: progress\ndata: {"stage":"regression"}\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  })));
  await expect(api.patch('demo', 'finding', () => {})).rejects.toThrow('closed before a result');
});
