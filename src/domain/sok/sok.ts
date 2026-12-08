import { formatKronor, kronorString, oreFromKronor, type Ore } from '../belopp/ore';
import type { Uuid } from '../id/uuidv7';
import type { Konto, Kontonummer } from '../konto/konto';
import type { Underlag } from '../underlag/underlag';
import {
  beteckning,
  omslutning,
  type BokfortVerifikat,
  type Verifikatutkast,
} from '../verifikat/verifikat';

/** What the search reads: the whole book, every year. */
export interface Sokunderlag {
  readonly verifikat: readonly BokfortVerifikat[];
  readonly utkast: readonly Verifikatutkast[];
  /** Receipts stored and linked to nothing yet. */
  readonly kvitton: readonly Underlag[];
  /** The evidence linked to each verifikat, searched as part of it. */
  readonly underlagPerVerifikat: ReadonlyMap<Uuid, readonly Underlag[]>;
  readonly konton: ReadonlyMap<Kontonummer, Konto>;
}

export interface Sokresultat {
  /** Newest first. */
  readonly verifikat: readonly BokfortVerifikat[];
  readonly utkast: readonly Verifikatutkast[];
  readonly kvitton: readonly Underlag[];
}

/**
 * Everything in the book that matches every word of the question.
 *
 * A verifikat is found by its beteckning, date, description, the text and
 * accounts on its rows - by number and by name - and by what its receipts
 * say, so "lantmännen" finds the purchase whose description only says
 * "Foder". Case and accents are folded, since a supplier's name read off a
 * thermal receipt rarely keeps its dots.
 *
 * A word that is a number is a different question. "1930" is an account and
 * "500" or "1 211,74" an amount, and neither should match every receipt that
 * happens to contain the digits somewhere in its text. So a number matches an
 * account with exactly that number, or a row or total of exactly that amount,
 * either sign. A whole question that reads as one amount, spaces and all, is
 * taken as that amount.
 */
export function sokIBoken(fraga: string, underlag: Sokunderlag): Sokresultat {
  const ord = tolkaFraga(fraga);
  if (ord.length === 0) {
    return { verifikat: [], utkast: [], kvitton: [] };
  }

  const verifikat = underlag.verifikat
    .filter((post) =>
      traffar(ord, verifikatsText(post, underlag), belopp(post), konton(post)),
    )
    .sort(
      (a, b) =>
        b.datum.localeCompare(a.datum) ||
        b.serie.localeCompare(a.serie) ||
        b.nummer - a.nummer,
    );

  const utkast = underlag.utkast.filter((post) =>
    traffar(ord, verifikatsText(post, underlag), belopp(post), konton(post)),
  );

  const kvitton = underlag.kvitton.filter((post) =>
    ord.every((del) =>
      del.typ === 'text'
        ? folda(kvittotext(post)).includes(del.text)
        : // A waiting receipt has no rows, only what OCR read, so the
          // amount is looked for as it is printed.
          beloppIText(del.ore, folda(post.text ?? '')),
    ),
  );

  return { verifikat, utkast, kvitton };
}

type Ord =
  | { readonly typ: 'text'; readonly text: string }
  | {
      readonly typ: 'tal';
      readonly ore: Ore;
      /** The number as typed, for matching an account. */
      readonly text: string;
    };

const TAL = /^-?\d+(?:[,.]\d{1,2})?$/;

function tolkaFraga(fraga: string): Ord[] {
  const hel = fraga.replace(/[\s\u00a0]/g, '');
  if (/\s/.test(fraga.trim()) && TAL.test(hel)) {
    return [{ typ: 'tal', ore: absolut(oreFromKronor(hel)), text: hel }];
  }
  return folda(fraga)
    .split(/\s+/)
    .filter((del) => del.length > 0)
    .map((del) =>
      TAL.test(del)
        ? { typ: 'tal', ore: absolut(oreFromKronor(del)), text: del }
        : { typ: 'text', text: del },
    );
}

function traffar(
  ord: readonly Ord[],
  text: string,
  beloppen: ReadonlySet<Ore>,
  kontonumren: ReadonlySet<string>,
): boolean {
  return ord.every((del) =>
    del.typ === 'text'
      ? text.includes(del.text)
      : beloppen.has(del.ore) || kontonumren.has(del.text),
  );
}

function verifikatsText(
  post: BokfortVerifikat | Verifikatutkast,
  underlag: Sokunderlag,
): string {
  return folda(
    [
      post.status === 'bokfort' ? beteckning(post) : '',
      post.datum,
      post.beskrivning,
      ...post.konteringar.flatMap((rad) => [
        rad.text ?? '',
        underlag.konton.get(rad.konto)?.namn ?? '',
      ]),
      ...(underlag.underlagPerVerifikat.get(post.id) ?? []).map(kvittotext),
    ].join(' '),
  );
}

/** Every row's amount and the total, without sign: a search for 500 means either side. */
function belopp(post: BokfortVerifikat | Verifikatutkast): ReadonlySet<Ore> {
  return new Set([
    ...post.konteringar.map((rad) => absolut(rad.belopp)),
    absolut(omslutning(post)),
  ]);
}

function konton(post: BokfortVerifikat | Verifikatutkast): ReadonlySet<string> {
  return new Set(post.konteringar.map((rad) => String(rad.konto)));
}

function kvittotext(post: Underlag): string {
  return [
    post.filnamn,
    post.tillagd.slice(0, 10),
    post.forfallodag ?? '',
    post.text ?? '',
  ].join(' ');
}

/**
 * An amount in a receipt's text, as receipts print it: "1 211,74",
 * "1211,74" or "1211.74", and a whole krona also without its öre.
 */
function beloppIText(belopp: Ore, text: string): boolean {
  const svensk = formatKronor(belopp);
  const varianter = [
    svensk,
    svensk.replace(/[\s\u00a0]/g, ''),
    svensk.replace(/[\s\u00a0]/g, ' '),
    kronorString(belopp),
  ];
  if (belopp % 100 === 0) {
    varianter.push(String(belopp / 100));
  }
  return varianter.some((variant) =>
    // Not preceded by a digit, a decimal mark, or a digit and a thousands
    // space: 211,74 is not the end of 1 211,74.
    new RegExp(
      `(?<![\\d,.])(?<!\\d[\\s\u00a0])${variant.replace(/[.]/g, '\\.')}(?![\\d])`,
    ).test(text),
  );
}

function absolut(belopp: Ore): Ore {
  return (belopp < 0 ? -belopp : belopp) as Ore;
}

function folda(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}
