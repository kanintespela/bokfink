import { z } from 'zod';

/**
 * The Model Context Protocol, as much of it as a server with tools needs.
 *
 * JSON-RPC 2.0 over stdio, one message per line: initialize, ping, tools/list
 * and tools/call. Written here rather than taken from the SDK, which brings a
 * web server, a schema library of its own and a dozen packages for what is
 * a hundred lines of message handling (CLAUDE.md, Beroenden).
 *
 * Any agent that can start an MCP server reaches the books this way - Hermes
 * with whichever model drives it, or Claude Code - so the protocol stays
 * free of anything one client expects and another does not.
 */

/** What a tool answers with: text, or a picture of a receipt. */
export type Innehall =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string };

export interface Verktyg<S extends z.ZodType = z.ZodType> {
  readonly namn: string;
  readonly beskrivning: string;
  readonly indata: S;
  /** Whether the tool only reads. Clients may ask less before running it. */
  readonly lasande: boolean;
  readonly kor: (indata: z.infer<S>) => Promise<readonly Innehall[]>;
}

export interface Serverinfo {
  readonly namn: string;
  readonly version: string;
  /** How the tools are meant to be used, for a client that shows it to its model. */
  readonly instruktioner: string;
}

/** Newest first. The client's version is used when this server knows it. */
const PROTOKOLLVERSIONER = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** JSON-RPC's own error codes. */
const FEL = {
  tolkning: -32700,
  ogiltig: -32600,
  okandMetod: -32601,
  ogiltigaParametrar: -32602,
} as const;

type Id = string | number | null;

export type Svar =
  | { readonly jsonrpc: '2.0'; readonly id: Id; readonly result: unknown }
  | {
      readonly jsonrpc: '2.0';
      readonly id: Id;
      readonly error: { readonly code: number; readonly message: string };
    };

const meddelandeschema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Handles one line from the client. Undefined for a notification, which
 * gets no answer.
 */
export function mcpServer(
  info: Serverinfo,
  verktyg: readonly Verktyg[],
): (rad: string) => Promise<Svar | undefined> {
  const efterNamn = new Map(verktyg.map((post) => [post.namn, post]));

  return async (rad) => {
    let json: unknown;
    try {
      json = JSON.parse(rad);
    } catch {
      return fel(null, FEL.tolkning, 'Meddelandet är inte JSON.');
    }
    const tolkat = meddelandeschema.safeParse(json);
    if (!tolkat.success) {
      return fel(null, FEL.ogiltig, 'Meddelandet är inte en JSON-RPC 2.0-begäran.');
    }
    const { id, method, params = {} } = tolkat.data;
    if (id === undefined) {
      // notifications/initialized, notifications/cancelled and the like.
      return undefined;
    }

    switch (method) {
      case 'initialize': {
        const onskad = params['protocolVersion'];
        const version = PROTOKOLLVERSIONER.find((kand) => kand === onskad);
        return svar(id, {
          protocolVersion: version ?? PROTOKOLLVERSIONER[0],
          capabilities: { tools: {} },
          serverInfo: { name: info.namn, version: info.version },
          instructions: info.instruktioner,
        });
      }
      case 'ping':
        return svar(id, {});
      case 'tools/list':
        return svar(id, {
          tools: verktyg.map((post) => ({
            name: post.namn,
            description: post.beskrivning,
            inputSchema: jsonSchema(post.indata),
            annotations: {
              readOnlyHint: post.lasande,
              destructiveHint: false,
              openWorldHint: false,
            },
          })),
        });
      case 'tools/call': {
        const namn = params['name'];
        const valt = typeof namn === 'string' ? efterNamn.get(namn) : undefined;
        if (valt === undefined) {
          return fel(
            id,
            FEL.ogiltigaParametrar,
            `Det finns inget verktyg ${String(namn)}.`,
          );
        }
        const indata = valt.indata.safeParse(params['arguments'] ?? {});
        if (!indata.success) {
          return svar(id, verktygsfel(`Fel indata: ${z.prettifyError(indata.error)}`));
        }
        try {
          return svar(id, { content: await valt.kor(indata.data) });
        } catch (orsak) {
          // A refusal from the books is an answer for the model to read and
          // act on, not a failure of the protocol (hard rule 11 all the same).
          return svar(
            id,
            verktygsfel(orsak instanceof Error ? orsak.message : String(orsak)),
          );
        }
      }
      default:
        return fel(id, FEL.okandMetod, `Metoden ${method} finns inte.`);
    }
  };
}

/** The input schema as JSON Schema, without the draft marker some clients refuse. */
function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const resultat: Record<string, unknown> = {
    ...(z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>),
  };
  delete resultat['$schema'];
  return resultat;
}

function verktygsfel(text: string) {
  return { content: [{ type: 'text', text }], isError: true };
}

function svar(id: Id, result: unknown): Svar {
  return { jsonrpc: '2.0', id, result };
}

function fel(id: Id, code: number, message: string): Svar {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
