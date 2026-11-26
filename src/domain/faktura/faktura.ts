import { add, delaOchAvrunda, negate, sum, ZERO, type Ore } from '../belopp/ore';
import type { Uuid } from '../id/uuidv7';
import type { Kontonummer } from '../konto/konto';
import type { Datum } from '../tid/datum';
import type { Verifikatserie } from '../verifikat/serie';

/**
 * The documents the book hands to a customer: invoices, receipts and credit
 * notes.
 *
 * A document is written once and never changed. A mistake is undone with a
 * credit note that points at it, the same way a booked verifikat is reversed.
 * Whether it has been paid is not stored on it: that is read from the books
 * (see status.ts), so the two cannot disagree.
 */
export type Forsaljningsslag = 'faktura' | 'kvitto' | 'kreditfaktura';

export const SLAGNAMN: Record<Forsaljningsslag, string> = {
  faktura: 'Faktura',
  kvitto: 'Kvitto',
  kreditfaktura: 'Kreditfaktura',
};

export type Momssats = 0 | 6 | 12 | 25;

/**
 * What the seller prints about itself. A copy is stored on every document, so
 * that a later change of address does not rewrite what was already sent.
 */
export interface Avsandare {
  readonly namn: string;
  /** One line per line of the address. */
  readonly adress: string;
  /** Organisationsnummer, or personnummer for a sole proprietor. */
  readonly orgnr: string;
  /** Empty for a seller that is not registered for moms. */
  readonly momsnummer: string;
  readonly fskatt: boolean;
  readonly epost: string;
  readonly telefon: string;
  readonly bankgiro: string;
  readonly plusgiro: string;
  readonly bankkonto: string;
  readonly swish: string;
  readonly betalningsdagar: number;
  /** Printed on a document that has a row without moms. */
  readonly undantagstext: string;
  /** Where a series starts, for someone who has sent invoices before. */
  readonly forstaNummer: number;
}

export const TOM_AVSANDARE: Avsandare = {
  namn: '',
  adress: '',
  orgnr: '',
  momsnummer: '',
  fskatt: false,
  epost: '',
  telefon: '',
  bankgiro: '',
  plusgiro: '',
  bankkonto: '',
  swish: '',
  betalningsdagar: 30,
  undantagstext: 'Undantagen från momsplikt.',
  forstaNummer: 1,
};

export interface Kund {
  readonly namn: string;
  readonly adress: string;
  readonly orgnr: string;
  readonly epost: string;
}

export interface Forsaljningsrad {
  readonly text: string;
  /** Quantity in hundredths, so that 1,5 hours is the integer 150. */
  readonly antal: number;
  /** Price of one, without moms. */
  readonly apris: Ore;
  readonly momssats: Momssats;
  /** The answer in the booking questions that says what was sold. */
  readonly lov: string;
  /** The income account that answer led to when the document was written. */
  readonly konto: Kontonummer;
}

export interface Forsaljning {
  readonly id: Uuid;
  readonly slag: Forsaljningsslag;
  /** The device's series, as for verifikat, so two devices never collide. */
  readonly serie: Verifikatserie;
  readonly nummer: number;
  readonly datum: Datum;
  /** When it was delivered, where that is another day than {@link datum}. */
  readonly leveransdatum?: Datum;
  readonly forfallodag?: Datum;
  readonly avsandare: Avsandare;
  readonly momsregistrerad: boolean;
  readonly kund: Kund;
  readonly rader: readonly Forsaljningsrad[];
  readonly meddelande: string;
  /** The document a credit note takes back, and what that one was called. */
  readonly krediterar?: Uuid;
  readonly krediterarNummer?: string;
}

/** "A-12". The hyphen keeps it apart from the verifikat called A12. */
export function fakturanummer(post: {
  readonly serie: string;
  readonly nummer: number;
}): string {
  return `${post.serie}-${post.nummer}`;
}

/**
 * One row's amount without moms.
 *
 * Rounded to the nearest öre, halves away from zero, so that a credit note
 * mirrors its invoice exactly.
 */
export function radnetto(rad: Pick<Forsaljningsrad, 'antal' | 'apris'>): Ore {
  return delaOchAvrunda(rad.antal * rad.apris, 100);
}

export interface Momsgrupp {
  readonly sats: Momssats;
  readonly netto: Ore;
  readonly moms: Ore;
}

export interface Summor {
  readonly grupper: readonly Momsgrupp[];
  readonly netto: Ore;
  readonly moms: Ore;
  readonly attBetala: Ore;
}

/**
 * Moms is worked out once for each rate, on the sum of that rate's rows, and
 * rounded to the nearest öre with halves away from zero. Rounding each row
 * and adding them up would drift by an öre on a long invoice.
 */
export function summor(rader: readonly Forsaljningsrad[]): Summor {
  const satser = [...new Set(rader.map((rad) => rad.momssats))].sort((a, b) => b - a);
  const grupper = satser.map((sats): Momsgrupp => {
    const netto = sum(rader.filter((rad) => rad.momssats === sats).map(radnetto));
    return { sats, netto, moms: delaOchAvrunda(netto * sats, 100) };
  });
  const netto = sum(grupper.map((grupp) => grupp.netto));
  const moms = sum(grupper.map((grupp) => grupp.moms));
  return { grupper, netto, moms, attBetala: add(netto, moms) };
}

/**
 * The highest total, moms included, a simplified invoice may have.
 *
 * Skatteverket, "Momslagens regler om fakturering" (förenklad faktura,
 * mervärdesskattelagen (2023:200) 17 kap.): at most 4 000 kr.
 */
export const FORENKLAD_GRANS = 400_000 as Ore;

export class OgiltigForsaljningError extends Error {
  constructor(readonly brister: readonly string[]) {
    super(brister.join(' '));
    this.name = 'OgiltigForsaljningError';
  }
}

const MOMSNUMMER = /^SE\d{10}01$/;

const tom = (text: string) => text.trim() === '';

/**
 * What is missing before the document may be sent.
 *
 * Skatteverket, "Momslagens regler om fakturering", and mervärdesskattelagen
 * (2023:200) 17 kap.: a full invoice has a date, a unique running number, the
 * seller's and the buyer's name and address, the seller's
 * momsregistreringsnummer, what was sold and how much, the unit price and the
 * base without moms for each rate, the rate and the moms, and a reference to
 * the exemption where no moms is charged. A simplified invoice, which a
 * receipt up to {@link FORENKLAD_GRANS} is, may leave the buyer out. A credit
 * note refers to the document it changes.
 */
export function brister(post: Omit<Forsaljning, 'id' | 'serie' | 'nummer'>): string[] {
  const funna: string[] = [];
  const { avsandare, kund, rader } = post;

  if (tom(avsandare.namn)) funna.push('Fyll i avsändarens namn.');
  if (tom(avsandare.adress)) funna.push('Fyll i avsändarens adress.');
  if (tom(avsandare.orgnr)) {
    funna.push('Fyll i avsändarens organisations- eller personnummer.');
  }
  if (
    post.momsregistrerad &&
    !MOMSNUMMER.test(avsandare.momsnummer.replace(/\s/g, '').toUpperCase())
  ) {
    funna.push(
      'Fyll i momsregistreringsnumret: SE följt av tio siffror och 01, till exempel SE556000000001.',
    );
  }

  if (rader.length === 0) funna.push('Lägg till minst en rad.');
  rader.forEach((rad, index) => {
    const vilken = `Rad ${index + 1}:`;
    if (tom(rad.text)) funna.push(`${vilken} skriv vad som har sålts.`);
    const tecken = post.slag === 'kreditfaktura' ? -1 : 1;
    if (!Number.isInteger(rad.antal) || rad.antal * tecken <= 0) {
      funna.push(`${vilken} antalet måste vara större än noll.`);
    }
    if (rad.apris <= ZERO) funna.push(`${vilken} priset måste vara större än noll.`);
    if (!post.momsregistrerad && rad.momssats !== 0) {
      funna.push(
        `${vilken} en bok som inte är momsregistrerad får inte ta ut eller ange moms.`,
      );
    }
  });
  if (rader.some((rad) => rad.momssats === 0) && tom(avsandare.undantagstext)) {
    funna.push('Skriv varför ingen moms tas ut.');
  }

  const total = summor(rader).attBetala;
  const forenklad =
    post.slag === 'kvitto' && Math.abs(total) <= (FORENKLAD_GRANS as number);
  const kreditAvForenklad = post.slag === 'kreditfaktura' && tom(kund.namn);
  if (!forenklad && !kreditAvForenklad) {
    if (tom(kund.namn)) funna.push('Fyll i kundens namn.');
    if (tom(kund.adress)) funna.push('Fyll i kundens adress.');
  }

  if (post.slag === 'faktura') {
    if (post.forfallodag === undefined) {
      funna.push('Välj en förfallodag.');
    } else if (post.forfallodag < post.datum) {
      funna.push('Förfallodagen kan inte vara före fakturadatumet.');
    }
  }
  if (post.slag === 'kreditfaktura' && post.krediterar === undefined) {
    funna.push('En kreditfaktura måste höra till en faktura eller ett kvitto.');
  }
  return funna;
}

/**
 * The next number in a series.
 *
 * Skatteverket, "Momslagens regler om fakturering": a unique running number
 * from one or more series. Taken from the highest number used, never from a
 * count, so that a number is never handed out twice.
 */
export function nastaFakturanummer(
  befintliga: Iterable<Pick<Forsaljning, 'serie' | 'nummer'>>,
  serie: Verifikatserie,
  forstaNummer = 1,
): number {
  let hogsta: number | undefined;
  for (const post of befintliga) {
    if (post.serie === serie && (hogsta === undefined || post.nummer > hogsta)) {
      hogsta = post.nummer;
    }
  }
  return hogsta === undefined ? forstaNummer : hogsta + 1;
}

/** Numbers two documents share, which happens if two devices use one series. */
export function dubblaNummer(
  poster: Iterable<Pick<Forsaljning, 'serie' | 'nummer'>>,
): string[] {
  const sedda = new Set<string>();
  const dubbla = new Set<string>();
  for (const post of poster) {
    const nummer = fakturanummer(post);
    if (sedda.has(nummer)) dubbla.add(nummer);
    sedda.add(nummer);
  }
  return [...dubbla].sort();
}

/** The rows of a credit note that takes the whole of `original` back. */
export function krediteradeRader(original: Forsaljning): Forsaljningsrad[] {
  return original.rader.map((rad) => ({ ...rad, antal: -rad.antal }));
}

/** An amount with its sign turned, for showing what is to be paid back. */
export function aterbetalning(post: Forsaljning): Ore {
  return negate(summor(post.rader).attBetala);
}

/** Customers written to before, the latest details for each name, by name. */
export function tidigareKunder(poster: Iterable<Forsaljning>): Kund[] {
  const senaste = new Map<string, Forsaljning>();
  for (const post of poster) {
    const namn = post.kund.namn.trim().toLowerCase();
    if (namn === '') continue;
    const forra = senaste.get(namn);
    if (forra === undefined || forra.id < post.id) senaste.set(namn, post);
  }
  return [...senaste.values()]
    .map((post) => post.kund)
    .sort((a, b) => a.namn.localeCompare(b.namn, 'sv'));
}
