import type { Bokprofil } from '../domain/bok/bokprofil';
import { allaLov } from '../domain/beslutstrad/beslutstrad';
import { beslutstradFor } from '../domain/beslutstrad/tradval';
import { betalningsutkast, forsaljningsutkast } from '../domain/faktura/bokforing';
import {
  brister,
  fakturanummer,
  krediteradeRader,
  nastaFakturanummer,
  OgiltigForsaljningError,
  summor,
  type Avsandare,
  type Forsaljning,
} from '../domain/faktura/faktura';
import { kundfordringskonto, lagen, type Lage } from '../domain/faktura/status';
import type { Uuid } from '../domain/id/uuidv7';
import { skapaKonto, type Konto, type Kontonummer } from '../domain/konto/konto';
import type { Redovisningsmetod } from '../domain/moms/redovisningsmetod';
import { kontrolleraInteFramtida } from '../domain/rakenskapsar/rakenskapsar';
import type { Datum } from '../domain/tid/datum';
import type { Verifikatserie } from '../domain/verifikat/serie';
import type { BokfortVerifikat, Verifikatutkast } from '../domain/verifikat/verifikat';
import { lasTillstand, tillampa } from './bokforing';
import type { BokfinkDatabase } from './db';
import { bokforUtkast, huvud, nyttId, skrivKonto, type Skrivkontext } from './kommandon';
import { KONTO_TABLE } from './schema';
import { kopplaUnderlag, sparaUnderlag, type Underlagsfil } from './underlag';

/** What the book is, which decides where a sale is booked. */
export interface Forsaljningsval {
  readonly serie: Verifikatserie;
  readonly profil: Bokprofil;
  /**
   * The document as a file, kept as the verifikat's underlag when it is
   * booked: the paper sent to the customer is the verifikation of the sale
   * (bokföringslagen 5 kap. 6 §).
   */
  readonly underlagsfil: (post: Forsaljning, betald?: Datum) => Promise<Underlagsfil>;
}

export interface Utfardande {
  readonly post: Forsaljning;
  /** Set when writing the document also booked it. */
  readonly verifikat?: BokfortVerifikat;
}

export class FelForsaljningError extends Error {
  constructor(meddelande: string) {
    super(meddelande);
    this.name = 'FelForsaljningError';
  }
}

const ANDRAD =
  'Boken ändrades medan dokumentet skapades. Inget har sparats; försök igen.';

export async function sparaAvsandare(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  avsandare: Avsandare,
): Promise<void> {
  await tillampa(db, { ...huvud(kontext), typ: 'avsandare.sparad', avsandare });
}

export type NyForsaljning = Omit<
  Forsaljning,
  'id' | 'serie' | 'nummer' | 'krediterar' | 'krediterarNummer' | 'slag'
> & { readonly slag: 'faktura' | 'kvitto' };

/**
 * Writes an invoice or a receipt.
 *
 * A receipt says the money is in, so it is booked to the account it went to.
 * An invoice is booked at once to the receivable with faktureringsmetoden, and
 * not at all with kontantmetoden, which books it when it is paid. The press
 * that creates the document is the person's decision to book it, and the
 * screen says what will be booked before it is pressed (hard rule 10).
 */
export async function utfardaForsaljning(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  ny: NyForsaljning,
  val: Forsaljningsval & {
    readonly metod: Redovisningsmetod;
    /** Where a receipt's money went. */
    readonly betalkonto?: Kontonummer;
  },
): Promise<Utfardande> {
  if (ny.slag === 'kvitto' && val.betalkonto === undefined) {
    throw new FelForsaljningError('Välj var pengarna för kvittot hamnade.');
  }
  const motkonto =
    ny.slag === 'kvitto'
      ? val.betalkonto
      : val.metod === 'faktureringsmetoden'
        ? kundfordringskonto(val.profil)
        : undefined;
  return skriv(db, kontext, ny, val, motkonto);
}

/**
 * Takes a whole invoice or receipt back with a credit note.
 *
 * A receivable not yet paid is cleared at once. Money already received is
 * booked back when it is repaid (see bokforBetalning), and an invoice that was
 * never booked needs nothing.
 */
export async function krediteraForsaljning(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  uppgifter: { readonly id: Uuid; readonly datum: Datum; readonly meddelande: string },
  val: Forsaljningsval,
): Promise<Utfardande> {
  const { post: original, lage } = await slaUpp(db, uppgifter.id, val.profil);
  if (original.slag === 'kreditfaktura') {
    throw new FelForsaljningError('En kreditfaktura kan inte krediteras.');
  }
  if (lage.kreditnota !== undefined) {
    throw new FelForsaljningError(
      `Den är redan krediterad med ${fakturanummer(lage.kreditnota)}.`,
    );
  }
  const fordran = lage.fordran;
  const kvar = fordran?.kvar ?? 0;
  if (kvar !== 0 && kvar !== summor(original.rader).attBetala) {
    throw new FelForsaljningError(
      'Fakturan är delvis betald. Registrera resten av betalningen först, eller ' +
        'rätta den med Fri kontering.',
    );
  }

  return skriv(
    db,
    kontext,
    {
      // What the original said about the two parties; its delivery and due
      // dates are not the credit note's.
      avsandare: original.avsandare,
      momsregistrerad: original.momsregistrerad,
      kund: original.kund,
      slag: 'kreditfaktura',
      datum: uppgifter.datum,
      rader: krediteradeRader(original),
      meddelande: uppgifter.meddelande,
      krediterar: original.id,
      krediterarNummer: fakturanummer(original),
    },
    val,
    kvar === 0 ? undefined : kundfordringskonto(val.profil),
    kvar === 0 ? undefined : fordran?.verifikat.id,
  );
}

async function skriv(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  ny: Omit<Forsaljning, 'id' | 'serie' | 'nummer'>,
  val: Forsaljningsval,
  motkonto: Kontonummer | undefined,
  betalar?: Uuid,
): Promise<Utfardande> {
  if (kontext.idag !== undefined) {
    kontrolleraInteFramtida(ny.datum, kontext.idag());
  }
  const funna = brister(ny);
  if (funna.length > 0) {
    throw new OgiltigForsaljningError(funna);
  }

  const nummer = async () => {
    const { forsaljningar } = await lasTillstand(db);
    return nastaFakturanummer(
      forsaljningar.values(),
      val.serie,
      ny.avsandare.forstaNummer,
    );
  };
  const post: Forsaljning = {
    ...ny,
    id: nyttId(kontext),
    serie: val.serie,
    nummer: await nummer(),
  };
  // Made before the transaction: writing a PDF would end it.
  const fil = motkonto === undefined ? undefined : await val.underlagsfil(post);

  return db.transaction('rw', db.tables, async () => {
    if ((await nummer()) !== post.nummer) {
      throw new FelForsaljningError(ANDRAD);
    }
    await tillampa(db, {
      ...huvud(kontext),
      typ: 'forsaljning.utfardad',
      forsaljning: post,
    });
    if (motkonto === undefined || fil === undefined) {
      return { post };
    }
    const utkast = forsaljningsutkast(post, {
      id: nyttId(kontext),
      datum: post.datum,
      motkonto,
      ...(betalar === undefined ? {} : { betalar }),
    });
    const verifikat = await bokfor(db, kontext, utkast, post, fil, val);
    return { post, verifikat };
  });
}

/**
 * Books the money for a document: an invoice being paid, or a credit note
 * being repaid.
 */
export async function bokforBetalning(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  uppgifter: {
    readonly id: Uuid;
    readonly datum: Datum;
    readonly betalkonto: Kontonummer;
    /**
     * For kontantmetoden over a year end: the invoice was already taken up as
     * a receivable in the bokslut, so the payment must not be income again.
     */
    readonly togsUppSomFordran?: boolean;
  },
  val: Forsaljningsval,
): Promise<BokfortVerifikat> {
  const { post, lage } = await slaUpp(db, uppgifter.id, val.profil);
  const fordringskonto = kundfordringskonto(val.profil);
  const underlag = { id: nyttId(kontext), datum: uppgifter.datum };
  let utkast: Verifikatutkast;

  if (lage.status === 'obetald' && lage.fordran !== undefined) {
    utkast = betalningsutkast(post, {
      ...underlag,
      belopp: lage.fordran.kvar,
      betalkonto: uppgifter.betalkonto,
      fordringskonto,
      fordran: lage.fordran.verifikat.id,
    });
  } else if (lage.status === 'obetald' && uppgifter.togsUppSomFordran === true) {
    utkast = betalningsutkast(post, {
      ...underlag,
      belopp: summor(post.rader).attBetala,
      betalkonto: uppgifter.betalkonto,
      fordringskonto,
    });
  } else if (lage.status === 'obetald' || lage.status === 'att_aterbetala') {
    utkast = forsaljningsutkast(post, { ...underlag, motkonto: uppgifter.betalkonto });
  } else if (lage.status === 'att_bokfora') {
    const original = await slaUpp(db, post.krediterar!, val.profil);
    utkast = forsaljningsutkast(post, {
      ...underlag,
      motkonto: fordringskonto,
      betalar: original.lage.fordran!.verifikat.id,
    });
  } else {
    throw new FelForsaljningError(
      `${fakturanummer(post)} har ingen betalning kvar att bokföra.`,
    );
  }

  const betald = post.slag === 'faktura' ? uppgifter.datum : undefined;
  const fil = await val.underlagsfil(post, betald);

  return db.transaction('rw', db.tables, async () => {
    const nu = await slaUpp(db, uppgifter.id, val.profil);
    if (nu.lage.status !== lage.status || nu.lage.fordran?.kvar !== lage.fordran?.kvar) {
      throw new FelForsaljningError(ANDRAD);
    }
    return bokfor(db, kontext, utkast, post, fil, val);
  });
}

async function slaUpp(
  db: BokfinkDatabase,
  id: Uuid,
  profil: Bokprofil,
): Promise<{ post: Forsaljning; lage: Lage }> {
  const tillstand = await lasTillstand(db);
  const post = tillstand.forsaljningar.get(id);
  const lage = lagen(
    [...tillstand.forsaljningar.values()],
    [...tillstand.verifikat.values()],
    profil,
  ).get(id);
  if (post === undefined || lage === undefined) {
    throw new FelForsaljningError('Dokumentet finns inte längre i boken.');
  }
  return { post, lage };
}

/** Books the draft, with the accounts it needs and the document as underlag. */
async function bokfor(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  utkast: Verifikatutkast,
  post: Forsaljning,
  fil: Underlagsfil,
  val: Forsaljningsval,
): Promise<BokfortVerifikat> {
  await skapaSaknadeKonton(db, kontext, utkast, post, val.profil);
  const verifikat = await bokforUtkast(
    db,
    kontext,
    utkast,
    val.serie,
    utkast.mall === undefined ? 'manuell' : 'mall',
  );
  const { underlag } = await sparaUnderlag(db, kontext, fil);
  await kopplaUnderlag(db, kontext, underlag.id, verifikat.id);
  return verifikat;
}

const MOMSKONTON: Readonly<Record<string, string>> = {
  '2611': 'Utgående moms på försäljning inom Sverige, 25 %',
  '2621': 'Utgående moms på försäljning inom Sverige, 12 %',
  '2631': 'Utgående moms på försäljning inom Sverige, 6 %',
};

/**
 * A book may lack an account the sale lands on, such as the moms accounts of
 * an association that registered for moms. One that is there is left as it is.
 */
async function skapaSaknadeKonton(
  db: BokfinkDatabase,
  kontext: Skrivkontext,
  utkast: Verifikatutkast,
  post: Forsaljning,
  profil: Bokprofil,
): Promise<void> {
  const lov = allaLov(beslutstradFor(profil));
  for (const { konto } of utkast.konteringar) {
    if ((await db.table<Konto, Kontonummer>(KONTO_TABLE).get(konto)) !== undefined) {
      continue;
    }
    const rad = post.rader.find((kandidat) => kandidat.konto === konto);
    const namn =
      MOMSKONTON[konto] ??
      (konto === kundfordringskonto(profil)
        ? 'Kundfordringar'
        : lov.find((svar) => svar.id === rad?.lov)?.namn);
    // The payment account was picked from the book's own, so it is there.
    if (namn !== undefined) {
      await skrivKonto(db, kontext, skapaKonto({ nummer: konto, namn }));
    }
  }
}
