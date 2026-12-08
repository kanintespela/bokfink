/*
 * What the assistant's entries share on the machine they run on: the
 * settings file, the login, the choice of book, and the system tools that
 * prepare pictures. Node only: bundled by vite.agent.config.ts and never
 * part of the app.
 */
import { execFile } from 'node:child_process';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { newIdentifier } from '../data/id';
import type { Synktransport } from '../data/synk';
import { hashaFil } from '../platform/hash';
import { systemklocka } from '../platform/klocka';
import { bockerPaServern, loggaIn, pocketbaseTransport } from '../platform/pocketbase';
import { synkkrypto } from '../platform/synkkrypto';
import type { Agentberoenden } from './agent';
import { kannIgenBocker, valjBok, type Bokpaserver } from './bocker';
import type { Bildkodare } from './fil';
import { tolkaKonfig, type Agentkonfig } from './konfig';

export const KONFIG =
  process.env['KONTERA_AGENT_KONFIG'] ??
  join(homedir(), '.config', 'kontera', 'agent.json');

/** The sync server as one run of the assistant meets it. */
export interface Server {
  readonly konfig: Agentkonfig;
  /** Everything a device needs except the book it writes to. */
  readonly gemensamt: Omit<Agentberoenden, 'transport'>;
  readonly bocker: readonly Bokpaserver[];
}

/**
 * Reads agent.json, logs in and lists the books on the server.
 *
 * Done afresh for every run, and for every tool call in the MCP server: a
 * login that is never kept cannot expire halfway through a long session.
 */
export async function oppnaServern(): Promise<Server> {
  const [info, text] = await Promise.all([stat(KONFIG), readFile(KONFIG, 'utf8')]).catch(
    () => {
      throw new Error(
        `Hittar ingen inställningsfil på ${KONFIG}. Se .claude/skills/kvitto/SKILL.md ` +
          'för hur den skrivs.',
      );
    },
  );
  const konfig = tolkaKonfig(KONFIG, { lage: info.mode, text });

  const inloggning = await loggaIn(konfig.url, konfig.epost, konfig.losenord);
  const krypto = await synkkrypto(konfig.losenfras);
  const gemensamt = {
    krypto,
    enhet: konfig.enhet,
    nu: () => new Date().toISOString(),
    idag: () => systemklocka().idag(),
    nyttId: () => newIdentifier(),
    hasha: hashaFil,
    lasFil: async (sokvag: string) => new Uint8Array(await readFile(sokvag)),
    lasText: (sokvag: string) => readFile(sokvag, 'utf8'),
    kodaBild: magick,
  };

  // Every book on the server; which of them a command is for is chosen later.
  const bocker = (await bockerPaServern(inloggning)).map((bok) => ({
    id: bok.bok,
    beskrivning: bok.beskrivning,
    transport: pocketbaseTransport(inloggning, bok.bok),
  }));

  return { konfig, gemensamt, bocker };
}

/** One book, chosen by name or identity, or by agent.json when none is asked for. */
export async function valjServernsBok(
  server: Server,
  onskad: string | undefined,
): Promise<{
  readonly id: string;
  readonly namn: string;
  readonly transport: Synktransport;
}> {
  const vald = valjBok(
    await kannIgenBocker(server.bocker, server.gemensamt),
    onskad,
    server.konfig.bok,
  );
  const transport = server.bocker.find((bok) => bok.id === vald.id)?.transport;
  if (transport === undefined) {
    throw new Error(`Boken ${vald.id} finns inte på servern.`);
  }
  return { id: vald.id, namn: vald.beskrivning?.namn ?? vald.id, transport };
}

/**
 * ImageMagick does the re-encoding the phone does in a canvas.
 *
 * A system tool rather than an npm dependency: it is already on the machine
 * this runs on, it reads HEIC, and nothing of it ends up in the app bundle.
 * `-auto-orient` before `-strip`, so the picture is turned the way the camera
 * held it before the orientation tag is thrown away with the rest of EXIF.
 */
export const magick: Bildkodare = (sokvag, { maxKant, kvalitet }) =>
  new Promise((losa, avvisa) => {
    execFile(
      'magick',
      [
        sokvag,
        '-auto-orient',
        '-resize',
        `${maxKant}x${maxKant}>`,
        '-quality',
        String(Math.round(kvalitet * 100)),
        '-strip',
        'jpg:-',
      ],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      (fel, utdata, felutdata) => {
        if (fel !== null) {
          avvisa(
            new Error(
              (fel as NodeJS.ErrnoException).code === 'ENOENT'
                ? 'ImageMagick (kommandot magick) saknas, och bilden kan inte förberedas.'
                : `Bilden ${sokvag} gick inte att läsa: ${felutdata.toString().trim()}`,
            ),
          );
          return;
        }
        losa(new Uint8Array(utdata));
      },
    );
  });

/**
 * A receipt as one picture: a photo turned upright and kept below 2000 px,
 * a PDF's first two pages stacked into one image. Written into `katalog`,
 * which the caller owns and removes.
 */
export async function somBild(
  katalog: string,
  { data, mime }: { readonly data: Uint8Array; readonly mime: string },
): Promise<string> {
  const original = join(katalog, mime === 'application/pdf' ? 'kvitto.pdf' : 'kvitto');
  await writeFile(original, data, { mode: 0o600 });
  const bild = join(katalog, 'kvitto.png');
  if (mime === 'application/pdf') {
    await kommando('pdftoppm', [
      '-r',
      '150',
      '-png',
      '-f',
      '1',
      '-l',
      '2',
      original,
      join(katalog, 'sida'),
    ]);
    const sidor = (await readdir(katalog))
      .filter((namn) => namn.startsWith('sida') && namn.endsWith('.png'))
      .sort()
      .map((namn) => join(katalog, namn));
    await kommando('magick', [...sidor, '-append', bild]);
  } else {
    await kommando('magick', [original, '-auto-orient', '-resize', '2000x2000>', bild]);
  }
  return bild;
}

/** How long one program may run, a question to Hermes included. */
const TIDSGRANS_MS = 4 * 60 * 1000;

export class Kommandofel extends Error {
  constructor(
    meddelande: string,
    /** Stopped by the time limit rather than failing on its own. */
    readonly avbruten: boolean,
  ) {
    super(meddelande);
  }
}

/** Runs a program and gives back what it printed, or says why it failed. */
export function kommando(program: string, argv: readonly string[]): Promise<string> {
  return new Promise((losa, avvisa) => {
    execFile(
      program,
      argv,
      { timeout: TIDSGRANS_MS, maxBuffer: 16 * 1024 * 1024 },
      (fel, utdata, felutdata) => {
        if (fel !== null) {
          avvisa(
            new Kommandofel(
              (fel as NodeJS.ErrnoException).code === 'ENOENT'
                ? `Programmet ${program} saknas på den här datorn.`
                : `${program} misslyckades: ${
                    `${String(felutdata).trim()} ${String(utdata).trim()}`.trim() ||
                    fel.message
                  }`,
              fel.killed === true,
            ),
          );
          return;
        }
        losa(String(utdata));
      },
    );
  });
}
