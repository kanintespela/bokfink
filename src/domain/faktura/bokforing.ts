import { add, isZero, negate, type Ore } from '../belopp/ore';
import { lovMallId } from '../beslutstrad/beslutstrad';
import type { Uuid } from '../id/uuidv7';
import type { Kontonummer } from '../konto/konto';
import { forvaltMomskonto } from '../moms/momskonto';
import type { Datum } from '../tid/datum';
import {
  skapaUtkast,
  type Kontering,
  type Verifikatutkast,
} from '../verifikat/verifikat';
import { fakturanummer, SLAGNAMN, summor, radnetto, type Forsaljning } from './faktura';

/**
 * The rows a sale is booked with: the whole amount on `motkonto` (the bank,
 * the cash box or the receivable), the income without moms on each row's
 * account, and the utgående moms on the account for its rate. A credit note's
 * amounts are negative, so the same rows come out turned round.
 */
export function forsaljningskonteringar(
  post: Forsaljning,
  motkonto: Kontonummer,
): Kontering[] {
  const { grupper, attBetala } = summor(post.rader);
  const krediter = new Map<Kontonummer, Ore>();
  const lagg = (konto: Kontonummer, belopp: Ore) => {
    const forra = krediter.get(konto);
    krediter.set(konto, forra === undefined ? belopp : add(forra, belopp));
  };

  for (const rad of post.rader) {
    lagg(rad.konto, radnetto(rad));
  }
  for (const grupp of grupper) {
    const momskonto = forvaltMomskonto('inkomst', grupp.sats);
    if (momskonto !== undefined && !isZero(grupp.moms)) {
      lagg(momskonto, grupp.moms);
    }
  }

  return [
    { konto: motkonto, belopp: attBetala },
    ...[...krediter]
      .filter(([, belopp]) => !isZero(belopp))
      .map(([konto, belopp]) => ({ konto, belopp: negate(belopp) })),
  ];
}

export function beskrivning(post: Forsaljning): string {
  const kund = post.kund.namn.trim();
  const namn = `${SLAGNAMN[post.slag]} ${fakturanummer(post)}`;
  return kund === '' ? namn : `${namn}, ${kund}`;
}

/** The sale itself as a draft: to the bank, or to the receivable. */
export function forsaljningsutkast(
  post: Forsaljning,
  uppgifter: {
    readonly id: Uuid;
    readonly datum: Datum;
    readonly motkonto: Kontonummer;
    /** Set when this settles a receivable booked earlier. */
    readonly betalar?: Uuid;
  },
): Verifikatutkast {
  const forsta = post.rader[0];
  return {
    ...skapaUtkast({
      id: uppgifter.id,
      datum: uppgifter.datum,
      beskrivning: beskrivning(post),
      konteringar: forsaljningskonteringar(post, uppgifter.motkonto),
    }),
    faktura: post.id,
    ...(forsta === undefined ? {} : { mall: lovMallId(forsta.lov) }),
    ...(uppgifter.betalar === undefined ? {} : { betalar: uppgifter.betalar }),
  };
}

/** The payment of a sale already on the receivable. No income, no moms. */
export function betalningsutkast(
  post: Forsaljning,
  uppgifter: {
    readonly id: Uuid;
    readonly datum: Datum;
    readonly belopp: Ore;
    readonly betalkonto: Kontonummer;
    readonly fordringskonto: Kontonummer;
    /** The booking of the receivable, where the book holds it as a verifikat. */
    readonly fordran?: Uuid;
  },
): Verifikatutkast {
  return {
    ...skapaUtkast({
      id: uppgifter.id,
      datum: uppgifter.datum,
      beskrivning: `Betalning ${beskrivning(post)}`,
      konteringar: [
        { konto: uppgifter.betalkonto, belopp: uppgifter.belopp },
        { konto: uppgifter.fordringskonto, belopp: negate(uppgifter.belopp) },
      ],
    }),
    faktura: post.id,
    ...(uppgifter.fordran === undefined ? {} : { betalar: uppgifter.fordran }),
  };
}
