import { negate, sum, subtract, ZERO, type Ore } from '../belopp/ore';
import type { Uuid } from '../id/uuidv7';
import { kontonummer, type Kontonummer } from '../konto/konto';
import type { Bokprofil } from '../bok/bokprofil';
import type { Datum } from '../tid/datum';
import type { BokfortVerifikat } from '../verifikat/verifikat';
import { summor, type Forsaljning } from './faktura';

/**
 * The account a sale not yet paid for is held on: 1500 in BAS K1, which a
 * firm's book follows, and 1510 in the association's starter accounts.
 */
export function kundfordringskonto(profil: Bokprofil): Kontonummer {
  return kontonummer(profil === 'forening' ? '1510' : '1500');
}

export type Forsaljningsstatus =
  /** Sent and not paid for. Nothing, or a receivable, is booked. */
  | 'obetald'
  | 'betald'
  /** Taken back by a credit note before it was paid. */
  | 'krediterad'
  /** A credit note on something paid: the money has not gone back yet. */
  | 'att_aterbetala'
  | 'aterbetald'
  /** A credit note whose booking against the receivable has been reversed. */
  | 'att_bokfora'
  /** A credit note that left nothing to pay either way. */
  | 'klar';

export interface Lage {
  readonly status: Forsaljningsstatus;
  /** What is left on a booked receivable, when there is one. */
  readonly fordran?: { readonly verifikat: BokfortVerifikat; readonly kvar: Ore };
  /** The credit note that takes this document back. */
  readonly kreditnota?: Forsaljning;
  /**
   * When the money came, for a sale that is paid: the day of the last payment
   * of the receivable, wherever it was registered, or of the booking that put
   * the sale straight on a money account.
   */
  readonly betaldag?: Datum;
  /** The verifikat this document is booked in, oldest first. */
  readonly verifikat: readonly BokfortVerifikat[];
}

/** Bookings that still stand: neither reversed nor reversing. */
function levande(alla: readonly BokfortVerifikat[]): BokfortVerifikat[] {
  const annullerade = new Set(
    alla.flatMap((v) => (v.annullerar === undefined ? [] : [v.annullerar])),
  );
  return alla.filter((v) => v.annullerar === undefined && !annullerade.has(v.id));
}

const paKonto = (verifikat: BokfortVerifikat, konto: Kontonummer): Ore =>
  sum(verifikat.konteringar.filter((r) => r.konto === konto).map((rad) => rad.belopp));

/**
 * Where every document stands, read from what has been booked.
 *
 * A reversed booking counts for nothing, so reversing a payment makes the
 * invoice unpaid again without anything about the invoice being changed.
 */
export function lagen(
  forsaljningar: readonly Forsaljning[],
  alla: readonly BokfortVerifikat[],
  profil: Bokprofil,
): Map<Uuid, Lage> {
  const konto = kundfordringskonto(profil);
  const gallande = levande(alla);
  const kreditnotor = new Map(
    forsaljningar.flatMap((post) =>
      post.krediterar === undefined ? [] : [[post.krediterar, post] as const],
    ),
  );

  const resultat = new Map<Uuid, Lage>();
  // Originals first, so that a credit note can ask where its original stands.
  const ordnade = [...forsaljningar].sort(
    (a, b) => Number(a.krediterar !== undefined) - Number(b.krediterar !== undefined),
  );

  for (const post of ordnade) {
    const egna = gallande.filter((v) => v.faktura === post.id);
    const total = summor(post.rader).attBetala;
    // The booking that put the sale on the receivable, in the total's direction.
    const bokadFordran = egna.find(
      (v) => v.betalar === undefined && paKonto(v, konto) === total,
    );
    const fordran =
      bokadFordran === undefined || post.slag === 'kreditfaktura'
        ? undefined
        : {
            verifikat: bokadFordran,
            kvar: subtract(
              total,
              negate(
                sum(
                  gallande
                    .filter((v) => v.betalar === bokadFordran.id)
                    .map((v) => paKonto(v, konto)),
                ),
              ),
            ),
          };
    const kreditnota = kreditnotor.get(post.id);

    const nu = status();
    const pengar =
      fordran === undefined
        ? egna
        : gallande.filter(
            (v) =>
              v.betalar === fordran.verifikat.id &&
              (kreditnota === undefined || v.faktura !== kreditnota.id),
          );
    const betaldag =
      nu === 'betald'
        ? pengar
            .map((v) => v.datum)
            .sort()
            .at(-1)
        : undefined;

    resultat.set(post.id, {
      status: nu,
      ...(betaldag === undefined ? {} : { betaldag }),
      ...(fordran === undefined ? {} : { fordran }),
      ...(kreditnota === undefined ? {} : { kreditnota }),
      verifikat: egna,
    });

    function status(): Forsaljningsstatus {
      if (post.slag === 'kreditfaktura') {
        const original =
          post.krediterar === undefined ? undefined : resultat.get(post.krediterar);
        // Booked against the receivable when it was written: nothing to repay.
        if (egna.some((v) => v.betalar !== undefined)) return 'klar';
        if (egna.length > 0) return 'aterbetald';
        if (original?.fordran !== undefined && original.fordran.kvar !== ZERO) {
          return 'att_bokfora';
        }
        const betalades =
          original !== undefined &&
          original.verifikat.length > 0 &&
          (original.fordran === undefined || original.fordran.kvar === ZERO);
        return betalades ? 'att_aterbetala' : 'klar';
      }
      if (fordran !== undefined && fordran.kvar !== ZERO) return 'obetald';
      if (kreditnota !== undefined) {
        // Paid is money received; the credit note's own booking is not that.
        const betalad =
          fordran === undefined
            ? egna.length > 0
            : gallande.some(
                (v) => v.betalar === fordran.verifikat.id && v.faktura !== kreditnota.id,
              );
        return betalad ? 'betald' : 'krediterad';
      }
      return egna.length === 0 ? 'obetald' : 'betald';
    }
  }
  return resultat;
}
