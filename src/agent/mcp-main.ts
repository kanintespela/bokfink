/*
 * The receipt assistant's commands as an MCP server on stdio, for any agent
 * that can start one: Hermes with whichever model drives it, or Claude Code.
 * Node only: bundled by vite.agent.config.ts in mode mcp, never part of the
 * app. See server/mcp/README.md.
 *
 * Stdout carries the protocol and nothing else; anything for a person goes
 * to stderr.
 */
import 'fake-indexeddb/auto';

import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { BokfinkDatabase } from '../data/db';
import { mcpServer } from './mcp';
import { oppnaServern, somBild } from './nod';
import { bokfinksVerktyg, INSTRUKTIONER } from './verktyg';

let raknare = 0;

const hantera = mcpServer(
  { namn: 'bokfink', version: '1.0.0', instruktioner: INSTRUKTIONER },
  bokfinksVerktyg({
    oppna: oppnaServern,
    nyDb: () => new BokfinkDatabase(`bokfink-mcp-${process.pid}-${(raknare += 1)}`),
    somBild: async (fil) => {
      // Pictures from the app are already JPEG within the camera's bounds.
      if (fil.mime !== 'application/pdf') {
        return fil;
      }
      const katalog = await mkdtemp(join(tmpdir(), 'bokfink-mcp-'));
      try {
        await chmod(katalog, 0o700);
        return {
          data: new Uint8Array(await readFile(await somBild(katalog, fil))),
          mime: 'image/png',
        };
      } finally {
        await rm(katalog, { recursive: true, force: true });
      }
    },
  }),
);

/*
 * One message at a time, in the order they came. Two calls that both write
 * to the books would otherwise sync past each other, and a client that sends
 * a second call before the first is answered can wait a second.
 */
let kon: Promise<void> = Promise.resolve();
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (rad) => {
  if (rad.trim() === '') {
    return;
  }
  kon = kon.then(async () => {
    try {
      const svar = await hantera(rad);
      if (svar !== undefined) {
        process.stdout.write(`${JSON.stringify(svar)}\n`);
      }
    } catch (orsak) {
      process.stderr.write(`${orsak instanceof Error ? orsak.message : String(orsak)}\n`);
    }
  });
});
