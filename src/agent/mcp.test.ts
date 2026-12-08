import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { mcpServer, type Verktyg } from './mcp';

const eko: Verktyg = {
  namn: 'eko',
  beskrivning: 'Svarar med det den fick.',
  indata: z.object({ text: z.string(), prova: z.boolean().default(true) }),
  lasande: true,
  kor: async (indata) => {
    const { text, prova } = indata as { text: string; prova: boolean };
    if (text === 'fel') {
      throw new Error('Kontot finns inte.');
    }
    return [{ type: 'text', text: `${text} ${prova}` }];
  },
};

const server = mcpServer(
  { namn: 'bokfink', version: '1.0.0', instruktioner: 'Bokför aldrig.' },
  [eko],
);

const anrop = (id: number, method: string, params?: unknown) =>
  server(JSON.stringify({ jsonrpc: '2.0', id, method, params }));

describe('the MCP server', () => {
  it('introduces itself in the version the client asked for, when it knows it', async () => {
    const svar = await anrop(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'hermes', version: '1' },
    });
    expect(svar).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'bokfink', version: '1.0.0' },
        instructions: 'Bokför aldrig.',
      },
    });

    const okand = await anrop(2, 'initialize', { protocolVersion: '1999-01-01' });
    expect(okand).toMatchObject({ result: { protocolVersion: '2025-06-18' } });
  });

  it('answers no notification', async () => {
    expect(
      await server(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      ),
    ).toBeUndefined();
  });

  it('lists the tools with their input as JSON Schema', async () => {
    const svar = await anrop(3, 'tools/list');
    expect(svar).toMatchObject({
      result: {
        tools: [
          {
            name: 'eko',
            description: 'Svarar med det den fick.',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' }, prova: { default: true } },
              required: ['text'],
            },
            annotations: { readOnlyHint: true },
          },
        ],
      },
    });
    expect(JSON.stringify(svar)).not.toContain('$schema');
  });

  it('runs a tool with its defaults filled in', async () => {
    expect(
      await anrop(4, 'tools/call', { name: 'eko', arguments: { text: 'hej' } }),
    ).toEqual({
      jsonrpc: '2.0',
      id: 4,
      result: { content: [{ type: 'text', text: 'hej true' }] },
    });
  });

  /*
   * A refusal from the books is something for the model to read and act on,
   * so it comes back as the tool's answer, marked as an error, not as a
   * failure of the protocol that a client might hide.
   */
  it('gives a refusal back as the tool’s answer, marked as an error', async () => {
    expect(
      await anrop(5, 'tools/call', { name: 'eko', arguments: { text: 'fel' } }),
    ).toMatchObject({
      result: { content: [{ type: 'text', text: 'Kontot finns inte.' }], isError: true },
    });
    expect(await anrop(6, 'tools/call', { name: 'eko', arguments: {} })).toMatchObject({
      result: { isError: true },
    });
  });

  it('says what is wrong with what it cannot handle', async () => {
    expect(await server('inte json')).toMatchObject({ error: { code: -32700 } });
    expect(await server('{"id":1}')).toMatchObject({ error: { code: -32600 } });
    expect(await anrop(7, 'resources/list')).toMatchObject({ error: { code: -32601 } });
    expect(await anrop(8, 'tools/call', { name: 'bokfor' })).toMatchObject({
      error: { code: -32602 },
    });
    expect(await anrop(9, 'ping')).toEqual({ jsonrpc: '2.0', id: 9, result: {} });
  });
});
