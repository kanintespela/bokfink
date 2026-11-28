#!/usr/bin/env node
/**
 * Measures how well the app reads a folder of real underlag.
 *
 *   node scripts/matt-ocr.mjs <mapp> <facit.csv> [--sie=fil.se ...] [--bara=jpg|pdf]
 *        [--ut=resultat.json]
 *
 * Runs the app's own pipeline - lasKvittotext, the choice between readings
 * and tolkaKvitto - in Chromium against a Vite dev server, so the canvas,
 * the worker and the wasm are the ones a phone runs. Nothing here is part of
 * the build, and no underlag lives in the repo: the folder and the answer key
 * are given on the command line.
 *
 * The answer key is a CSV with the columns lokal_fil, belopp_ore and datum,
 * the export made when the books moved from the earlier program. With --sie
 * and an underlag-verifikat.csv beside it, the moms of each verifikat is read
 * from the SIE files too (accounts 2610-2649, as booked).
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const IDAG = '2026-11-28';

const argument = process.argv.slice(2);
const flaggor = Object.fromEntries(
  argument
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [nyckel, ...varde] = a.slice(2).split('=');
      return [nyckel, varde.join('=')];
    }),
);
const sieFiler = argument.filter((a) => a.startsWith('--sie=')).map((a) => a.slice(6));
const [mapp, facitfil] = argument.filter((a) => !a.startsWith('--'));
if (mapp === undefined || facitfil === undefined) {
  console.error(
    'Användning: node scripts/matt-ocr.mjs <mapp> <facit.csv> [--sie=fil.se]',
  );
  process.exit(2);
}

/** A CSV line split on commas outside quotes. */
function csvrad(rad) {
  const falt = [];
  let nu = '';
  let citat = false;
  for (const tecken of rad) {
    if (tecken === '"') citat = !citat;
    else if (tecken === ',' && !citat) {
      falt.push(nu);
      nu = '';
    } else nu += tecken;
  }
  falt.push(nu);
  return falt;
}

async function lasCsv(fil) {
  const [huvud, ...rader] = (await readFile(fil, 'utf8')).trim().split(/\r?\n/);
  const namn = csvrad(huvud);
  return rader.map((rad) => Object.fromEntries(csvrad(rad).map((v, i) => [namn[i], v])));
}

/** Moms per "år/nummer" from SIE files, in öre. */
async function lasSiemoms(filer) {
  const moms = new Map();
  for (const fil of filer) {
    const text = (await readFile(fil)).toString('latin1');
    const ar = /#RAR 0 (\d{4})/.exec(text)?.[1];
    let nyckel;
    for (const rad of text.split(/\r?\n/)) {
      const ver = /^#VER "?A"? (\d+)/.exec(rad);
      if (ver) {
        nyckel = `${ar}/${ver[1]}`;
        moms.set(nyckel, 0);
        continue;
      }
      const trans = /^#TRANS (\d{4}) \{[^}]*\} (-?[\d.]+)/.exec(rad);
      if (trans && nyckel !== undefined) {
        const konto = Number(trans[1]);
        if (konto >= 2610 && konto <= 2649) {
          const [kr, ore = '0'] = trans[2].replace('-', '').split('.');
          moms.set(
            nyckel,
            moms.get(nyckel) + Number(kr) * 100 + Number(ore.padEnd(2, '0')),
          );
        }
      }
    }
  }
  return moms;
}

const facit = new Map((await lasCsv(facitfil)).map((r) => [r.lokal_fil, r]));
const verifikatfil = path.join(path.dirname(facitfil), 'underlag-verifikat.csv');
const siemoms = sieFiler.length > 0 ? await lasSiemoms(sieFiler) : new Map();
const verifikat = existsSync(verifikatfil)
  ? new Map((await lasCsv(verifikatfil)).map((r) => [r.lokal_fil, r]))
  : new Map();

const filer = (await readdir(mapp))
  .filter((f) => /\.(pdf|jpe?g|png)$/i.test(f))
  .filter((f) => facit.has(f))
  .filter((f) => !flaggor.bara || f.toLowerCase().endsWith(flaggor.bara))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

const server = await createServer({
  root: path.resolve(import.meta.dirname, '..'),
  logLevel: 'error',
  // No reloads: an edit to src/ mid-run would otherwise reload the page under
  // a reading and end the measurement.
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
});
await server.listen();
const adress = server.resolvedUrls.local[0];

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const webblasare = await chromium.launch(executablePath ? { executablePath } : {});
const sida = await webblasare.newPage();
await sida.route('**/__underlag/**', async (route) => {
  const namn = decodeURIComponent(
    new URL(route.request().url()).pathname.split('/').pop(),
  );
  await route.fulfill({ body: await readFile(path.join(mapp, namn)) });
});
await sida.goto(adress);

const resultat = [];
for (const fil of filer) {
  const ratt = facit.get(fil);
  const ver = verifikat.get(fil);
  const rattMoms =
    ver?.rakenskapsar && ver.ver_nr
      ? siemoms.get(`${ver.rakenskapsar}/${ver.ver_nr}`)
      : undefined;
  const mime = fil.toLowerCase().endsWith('.pdf')
    ? 'application/pdf'
    : fil.toLowerCase().endsWith('.png')
      ? 'image/png'
      : 'image/jpeg';

  const start = performance.now();
  const svar = await sida.evaluate(
    async ({ fil, mime, idag }) => {
      const { lasKvittotext } = await import('/src/platform/ocr.ts');
      const { tolkaKvitto } = await import('/src/domain/underlag/kvittotolkning.ts');
      const data = new Uint8Array(
        await (await fetch(`/__underlag/${encodeURIComponent(fil)}`)).arrayBuffer(),
      );
      try {
        const lasningar = await lasKvittotext(data, mime);
        // As valjLasning in src/features/Bokfink.tsx: corroboration first,
        // the engine's confidence only as a tie-break.
        let basta = lasningar[0];
        let bastaStod = tolkaKvitto(basta.text, idag).stod ?? 0;
        for (const lasning of lasningar.slice(1)) {
          const stod = tolkaKvitto(lasning.text, idag).stod ?? 0;
          if (
            stod > bastaStod ||
            (stod === bastaStod && lasning.sakerhet > basta.sakerhet)
          ) {
            basta = lasning;
            bastaStod = stod;
          }
        }
        const forslag = tolkaKvitto(basta.text, idag);
        return {
          antal: lasningar.length,
          sakerhet: Math.round(basta.sakerhet),
          brutto: forslag.brutto,
          moms: forslag.moms,
          datum: forslag.datum,
          text: basta.text,
        };
      } catch (orsak) {
        return { fel: String(orsak) };
      }
    },
    { fil, mime, idag: IDAG },
  );
  const tid = Math.round(performance.now() - start);

  // The app offers nothing below LASBAR_SAKERHET, so neither does this.
  const erbjuds = svar.fel === undefined && svar.sakerhet >= 40;
  const rad = {
    fil,
    typ: mime === 'application/pdf' ? 'pdf' : 'bild',
    tid,
    ...svar,
    rattBrutto: Number(ratt.belopp_ore),
    rattDatum: ratt.datum,
    rattMoms,
    bruttoRatt: erbjuds && svar.brutto === Number(ratt.belopp_ore),
    datumRatt: erbjuds && svar.datum === ratt.datum,
    momsRatt: erbjuds && rattMoms !== undefined && (svar.moms ?? 0) === rattMoms,
  };
  resultat.push(rad);
  console.log(
    [
      fil.padEnd(44),
      `${String(rad.sakerhet ?? '-').padStart(3)}`,
      rad.bruttoRatt ? 'B✓' : 'B·',
      rad.datumRatt ? 'D✓' : 'D·',
      rattMoms === undefined ? '  ' : rad.momsRatt ? 'M✓' : 'M·',
      `${(tid / 1000).toFixed(1)} s`,
      svar.fel ?? `${svar.brutto ?? '-'} / ${rad.rattBrutto}`,
    ].join('  '),
  );
}

await webblasare.close();
await server.close();

for (const typ of ['bild', 'pdf']) {
  const urval = resultat.filter((r) => r.typ === typ);
  if (urval.length === 0) continue;
  const medMoms = urval.filter((r) => r.rattMoms !== undefined);
  const tid = urval.reduce((s, r) => s + r.tid, 0) / urval.length / 1000;
  console.log(
    `\n${typ}: ${urval.length} st` +
      `\n  belopp rätt: ${urval.filter((r) => r.bruttoRatt).length}` +
      `\n  datum rätt:  ${urval.filter((r) => r.datumRatt).length}` +
      `\n  moms rätt:   ${medMoms.filter((r) => r.momsRatt).length} av ${medMoms.length}` +
      `\n  erbjuds (konfidens ≥ 40): ${urval.filter((r) => r.sakerhet >= 40).length}` +
      `\n  medeltid:    ${tid.toFixed(1)} s`,
  );
}

if (flaggor.ut) {
  await writeFile(flaggor.ut, JSON.stringify(resultat, null, 2));
}
