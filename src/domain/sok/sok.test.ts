import { describe, expect, it } from 'vitest';

import { ore } from '../belopp/ore';
import { uuidv7, type Uuid } from '../id/uuidv7';
import { kontonummer, skapaKonto, type Konto, type Kontonummer } from '../konto/konto';
import { datum } from '../tid/datum';
import { skapaUnderlag, type Underlag } from '../underlag/underlag';
import { verifikatserie } from '../verifikat/serie';
import { bokfor, skapaUtkast, type BokfortVerifikat } from '../verifikat/verifikat';
import { sokIBoken, type Sokunderlag } from './sok';

let klockslag = 1_791_000_000_000;
const nyttId = () => uuidv7((klockslag += 1), new Uint8Array(10).fill(8));

const konton: ReadonlyMap<Kontonummer, Konto> = new Map(
  (
    [
      ['1930', 'Företagskonto'],
      ['2640', 'Ingående moms'],
      ['4010', 'Inköp av material och varor'],
      ['5060', 'Städning och renhållning'],
    ] as const
  ).map(([nummer, namn]) => [kontonummer(nummer), skapaKonto({ nummer, namn })]),
);

function verifikat(
  nummer: number,
  dag: string,
  beskrivning: string,
  rader: readonly (readonly [string, number])[],
): BokfortVerifikat {
  return bokfor(
    skapaUtkast({
      id: nyttId(),
      datum: datum(dag),
      beskrivning,
      konteringar: rader.map(([konto, belopp]) => ({
        konto: kontonummer(konto),
        belopp: ore(belopp),
      })),
    }),
    { serie: verifikatserie('A'), nummer, bokfortDatum: datum(dag), kalla: 'manuell' },
  );
}

function kvitto(filnamn: string, text?: string): Underlag {
  const post = skapaUnderlag({
    id: nyttId(),
    sha256: 'a'.repeat(64) as Underlag['sha256'],
    mime: 'image/jpeg',
    storlek: 1000,
    filnamn,
    tillagd: '2026-09-05T10:00:00.000Z',
  });
  return text === undefined ? post : { ...post, text };
}

// 400 + 100 moms paid from the bank; a cleaning invoice; last year's A1.
const foder = verifikat(1, '2026-09-04', 'Foder', [
  ['4010', 40000],
  ['2640', 10000],
  ['1930', -50000],
]);
const stadning = verifikat(2, '2026-11-17', 'Profina, inkasso', [
  ['5060', 73100],
  ['1930', -121174],
  ['4010', 48074],
]);
const fjol = verifikat(1, '2025-06-01', 'Gammalt foder', [
  ['4010', 10000],
  ['1930', -10000],
]);

const kvittoForFoder = kvitto(
  'foder.jpg',
  'LANTMÄNNEN\nKraftfoder 25 kg\nAtt betala 500,00',
);

const underlag: Sokunderlag = {
  verifikat: [fjol, foder, stadning],
  utkast: [],
  kvitton: [kvitto('okant.jpg', 'Byggmax\nSpik\nTotalt 1 211,74 kr'), kvitto('bild.jpg')],
  underlagPerVerifikat: new Map<Uuid, readonly Underlag[]>([
    [foder.id, [kvittoForFoder]],
  ]),
  konton,
};

const hittade = (fraga: string) => sokIBoken(fraga, underlag);
const beteckningar = (fraga: string) =>
  hittade(fraga).verifikat.map((post) => `${post.serie}${post.nummer} ${post.datum}`);

describe('sokIBoken', () => {
  it('finds nothing for an empty question', () => {
    expect(hittade('  ')).toEqual({ verifikat: [], utkast: [], kvitton: [] });
  });

  it('finds every year, newest first, with case and accents folded', () => {
    expect(beteckningar('FODER')).toEqual(['A1 2026-09-04', 'A1 2025-06-01']);
  });

  it('finds a verifikat by what its receipt says', () => {
    expect(beteckningar('lantmannen')).toEqual(['A1 2026-09-04']);
  });

  it('wants every word to match', () => {
    expect(beteckningar('foder gammalt')).toEqual(['A1 2025-06-01']);
    expect(beteckningar('foder profina')).toEqual([]);
  });

  it('finds an account by number and by name', () => {
    expect(beteckningar('5060')).toEqual(['A2 2026-11-17']);
    expect(beteckningar('städning')).toEqual(['A2 2026-11-17']);
  });

  /*
   * 500 is a row on A1 and 1 211,74 the total paid on A2. Neither is found
   * by a number that only appears inside another: 100 is the moms on A1 but
   * not "100" inside 10000 or a date.
   */
  it('finds amounts exactly, in either sign and however they are typed', () => {
    expect(beteckningar('500')).toEqual(['A1 2026-09-04']);
    expect(beteckningar('500,00')).toEqual(['A1 2026-09-04']);
    expect(beteckningar('1 211,74')).toEqual(['A2 2026-11-17']);
    expect(beteckningar('1211.74')).toEqual(['A2 2026-11-17']);
    expect(beteckningar('-1211,74')).toEqual(['A2 2026-11-17']);
    expect(beteckningar('100')).toEqual(['A1 2026-09-04', 'A1 2025-06-01']);
    expect(beteckningar('121')).toEqual([]);
  });

  it('finds by beteckning and by month', () => {
    expect(beteckningar('a2')).toEqual(['A2 2026-11-17']);
    expect(beteckningar('2026-09')).toEqual(['A1 2026-09-04']);
  });

  it('finds waiting receipts by their text and by the amount printed on them', () => {
    expect(hittade('spik').kvitton.map((post) => post.filnamn)).toEqual(['okant.jpg']);
    expect(hittade('1211,74').kvitton.map((post) => post.filnamn)).toEqual(['okant.jpg']);
    expect(hittade('1 211,74').kvitton.map((post) => post.filnamn)).toEqual([
      'okant.jpg',
    ]);
    expect(hittade('211,74').kvitton).toEqual([]);
    expect(hittade('bild').kvitton.map((post) => post.filnamn)).toEqual(['bild.jpg']);
  });

  it('finds drafts like verifikat', () => {
    const utkast = skapaUtkast({
      id: nyttId(),
      datum: datum('2026-12-01'),
      beskrivning: 'Väntande foder',
      konteringar: [
        { konto: kontonummer('4010'), belopp: ore(2500) },
        { konto: kontonummer('1930'), belopp: ore(-2500) },
      ],
    });
    const svar = sokIBoken('25', { ...underlag, utkast: [utkast] });
    expect(svar.utkast).toEqual([utkast]);
    expect(svar.verifikat).toEqual([]);
  });
});
