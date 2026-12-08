/*
 * The command-line entry for the receipt assistant's device. Node only: this
 * file is bundled by vite.agent.config.ts and never reaches the app.
 *
 * IndexedDB comes from fake-indexeddb, which keeps it in memory. That is the
 * point rather than a compromise - see src/agent/agent.ts.
 */
import 'fake-indexeddb/auto';

import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { BokfinkDatabase } from '../data/db';
import { korAgent, tolkaKommando } from './agent';
import { kannIgenBocker, listaBocker, vaktaAllaBocker } from './bocker';
import { tolkaVaktkonfig, type Vaktkonfig } from './konfig';
import { Kommandofel, kommando, oppnaServern, somBild, valjServernsBok } from './nod';
import { LasarenUpptagen, type Kvittovakt, type Vaktminne } from './vakt';
import { datum } from '../domain/tid/datum';

async function main(): Promise<void> {
  const kommando = tolkaKommando(process.argv.slice(2));

  const server = await oppnaServern();
  const vaktkonfig = await readFile(VAKTKONFIG, 'utf8').then(
    (vakttext) => tolkaVaktkonfig(VAKTKONFIG, vakttext),
    () => undefined,
  );
  const { gemensamt, bocker } = server;

  let utdata: string;
  if (kommando.typ === 'las-nya') {
    if (vaktkonfig === undefined) {
      throw new Error(
        `Kvittovakten är inte inställd: ${VAKTKONFIG} saknas. Se server/kvittovakt/README.md.`,
      );
    }
    // Every book, whatever agent.json names (beslut AE).
    utdata = await vaktaAllaBocker(bocker, kommando.prova, {
      ...gemensamt,
      vakt: kvittovakt(vaktkonfig),
      installning: (bok) => {
        const egen = vaktkonfig.bocker[bok];
        return egen === undefined
          ? undefined
          : {
              vakta: egen.vakta,
              ...(egen.foretag === undefined ? {} : { foretag: egen.foretag }),
              ...(egen.fran === undefined ? {} : { fran: datum(egen.fran) }),
            };
      },
      nyDb: (bok) => new BokfinkDatabase(`kontera-agent-${bok}`),
    });
  } else if (kommando.typ === 'bocker') {
    utdata = listaBocker(await kannIgenBocker(bocker, gemensamt), server.konfig.bok);
  } else {
    const vald = await valjServernsBok(server, kommando.bok);
    // Said first, so that whoever reads the answer knows which book it is about.
    utdata = `Bok: ${vald.namn}\n\n${await korAgent(
      new BokfinkDatabase('kontera-agent'),
      kommando,
      {
        ...gemensamt,
        transport: vald.transport,
      },
    )}`;
  }
  process.stdout.write(utdata);
}

const VAKTKONFIG =
  process.env['KONTERA_KVITTOVAKT_KONFIG'] ??
  join(homedir(), '.config', 'kontera', 'kvittovakt.json');

/** Where the watcher remembers what it has tried; readable by the owner only. */
const VAKTMINNE =
  process.env['KONTERA_KVITTOVAKT_MINNE'] ??
  join(homedir(), '.local', 'state', 'bokfink', 'kvittovakt.json');

function kvittovakt(installning: Vaktkonfig): Kvittovakt {
  return {
    fran: datum(installning.fran),
    maxPerKorning: installning.maxPerKorning,
    maxPerDygn: installning.maxPerDygn,
    ...(installning.foretag === undefined ? {} : { foretag: installning.foretag }),
    las: (fraga, bild) => fragaHermes(installning.hermes, fraga, bild),
    minne: {
      hamta: async () => {
        try {
          return JSON.parse(await readFile(VAKTMINNE, 'utf8')) as Vaktminne;
        } catch {
          return { forsok: {} };
        }
      },
      spara: async (minne) => {
        await mkdir(dirname(VAKTMINNE), { recursive: true, mode: 0o700 });
        await writeFile(VAKTMINNE, JSON.stringify(minne, null, 1), { mode: 0o600 });
      },
    },
    meddela: async (text) => {
      if (installning.avisering !== undefined) {
        await kommando(installning.hermes, [
          'send',
          '-q',
          '-t',
          installning.avisering,
          text,
        ]);
      }
    },
  };
}

/**
 * One question to Claude, through the owner's Hermes.
 *
 * One-shot, with Hermes' own memory and instructions left out (--ignore-rules)
 * and no tool but looking at the picture (-t vision). A receipt is text
 * someone else wrote, and an agent that can run commands should not be the
 * one reading it; this one can only answer, and the answer is checked.
 */
async function fragaHermes(
  hermes: string,
  fraga: string,
  bild?: { readonly data: Uint8Array; readonly mime: string },
): Promise<string> {
  const katalog = await mkdtemp(join(tmpdir(), 'bokfink-kvitto-'));
  try {
    await chmod(katalog, 0o700);
    const fragefil = join(katalog, 'fraga.txt');
    await writeFile(fragefil, fraga, { mode: 0o600 });
    const argv = ['chat', '--oneshot', '-Q', '--ignore-rules', '-t', 'vision'];
    argv.push('--query-file', fragefil);
    if (bild !== undefined) {
      argv.push('--image', await somBild(katalog, bild));
    }
    try {
      return await kommando(hermes, argv);
    } catch (orsak) {
      throw tolkaHermesfel(orsak);
    }
  } finally {
    await rm(katalog, { recursive: true, force: true });
  }
}

/**
 * A failed question, sorted: the reader out of reach is waited out, anything
 * else is a failure of this reading.
 *
 * Hermes asks Claude on the owner's subscription. When the quota is spent
 * it gets a 429 and waits ten minutes before asking again, longer than the
 * time a question is allowed here - so a question cut off by the time limit
 * is counted as the reader being out of reach, as is a 429 or an overload
 * that Hermes reports itself.
 */
function tolkaHermesfel(orsak: unknown): Error {
  const text = orsak instanceof Error ? orsak.message : String(orsak);
  if (orsak instanceof Kommandofel && orsak.avbruten) {
    return new LasarenUpptagen('frågan tog för lång tid, troligen är kvoten slut');
  }
  if (/\b429\b|rate.?limit|overloaded|\b529\b/i.test(text)) {
    return new LasarenUpptagen('kvoten för Claude är slut för stunden');
  }
  return orsak instanceof Error ? orsak : new Error(text);
}

main().catch((orsak: unknown) => {
  process.stderr.write(`${orsak instanceof Error ? orsak.message : String(orsak)}\n`);
  process.exitCode = 1;
});
