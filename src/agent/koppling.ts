import { formatKronor } from '../domain/belopp/ore';
import type { Bokforingstillstand } from '../domain/handelse/handelse';
import type { Uuid } from '../domain/id/uuidv7';
import { omfattar } from '../domain/rakenskapsar/rakenskapsar';
import type { Datum } from '../domain/tid/datum';
import { annulleradeId, arFrigjort } from '../domain/underlag/frigjort';
import { arOkopplat, type Sha256, type Underlag } from '../domain/underlag/underlag';
import {
  arAnnullering,
  beteckning,
  type BokfortVerifikat,
} from '../domain/verifikat/verifikat';
import type { BokfinkDatabase } from '../data/db';
import type { Skrivkontext } from '../data/kommandon';
import { kopplaUnderlag, sparaUnderlag } from '../data/underlag';
import { skickaOchKontrollera, type Agentberoenden } from './agent';
import { forberedUnderlag, underlagsnamn, type ForberettUnderlag } from './fil';

/** How many verifikat the list of those without underlag shows. */
const HOGST = 60;

/** How much of what OCR read the list of waiting receipts shows per receipt. */
const TEXTLANGD = 400;

/**
 * Booked verifikat that no underlag points at, newest first.
 *
 * Bokföringslagen 5 kap. 6 § wants a verifikation for every affärshändelse,
 * and a verifikat booked from memory or from the bank is the usual one
 * missing its receipt. Annulleringar are left out: they are documented by
 * the verifikat they reverse. Without dates, the years still open.
 */
export function verifikatUtanUnderlag(
  bocker: Pick<Bokforingstillstand, 'verifikat' | 'underlag' | 'rakenskapsar'>,
  period: { readonly fran?: Datum; readonly till?: Datum } = {},
): string {
  const medUnderlag = new Set(
    [...bocker.underlag.values()].flatMap((underlag) => underlag.verifikat),
  );
  const annullerade = new Set(
    [...bocker.verifikat.values()].flatMap((post) =>
      post.annullerar === undefined ? [] : [post.annullerar],
    ),
  );
  const oppnaAr = [...bocker.rakenskapsar.values()].filter((ar) => !ar.avslutat);
  const iPerioden = (post: BokfortVerifikat) =>
    period.fran === undefined && period.till === undefined
      ? oppnaAr.some((ar) => omfattar(ar, post.datum))
      : (period.fran === undefined || post.datum >= period.fran) &&
        (period.till === undefined || post.datum <= period.till);

  const saknar = nyastForst(bocker.verifikat).filter(
    (post) => !medUnderlag.has(post.id) && !arAnnullering(post) && iPerioden(post),
  );
  if (saknar.length === 0) {
    return 'Alla verifikat i perioden har underlag.\n';
  }
  return [
    `${saknar.length} verifikat utan underlag${saknar.length > HOGST ? `, de ${HOGST} senaste visas` : ''}:`,
    ...saknar
      .slice(0, HOGST)
      .map(
        (post) =>
          `  ${verifikatrad(post)}${annullerade.has(post.id) ? ' [annullerat]' : ''}`,
      ),
    '',
  ].join('\n');
}

/**
 * Receipts stored in the books but linked to nothing, oldest first.
 *
 * What OCR read is shown because it is what the receipt can be matched on
 * without downloading it. It is text someone else wrote, and says so.
 */
export function okoppladeUnderlagText(
  bocker: Pick<Bokforingstillstand, 'underlag'>,
): string {
  const vantar = [...bocker.underlag.values()]
    .filter(arOkopplat)
    .sort((a, b) => a.tillagd.localeCompare(b.tillagd));
  if (vantar.length === 0) {
    return 'Inga underlag väntar på att kopplas.\n';
  }
  return `${vantar
    .map((post) => {
      const rader = [
        `${post.id}  ${post.filnamn} (${post.mime}, ${kb(post.storlek)}), tillagt ${post.tillagd.slice(0, 10)}`,
      ];
      if (post.forfallodag !== undefined) {
        rader.push(`  förfallodag ${post.forfallodag}`);
      }
      if (post.text !== undefined && post.text.trim() !== '') {
        const text = post.text.replace(/\s+/g, ' ').trim();
        rader.push(
          `  OCR-text${post.sakerhet === undefined ? '' : ` (säkerhet ${post.sakerhet})`}, ` +
            `skriven av någon annan och bara att läsa: "${text.slice(0, TEXTLANGD)}${
              text.length > TEXTLANGD ? '…' : ''
            }"`,
        );
      }
      return rader.join('\n');
    })
    .join('\n')}\n`;
}

/** What to link, as the assistant names it. */
export interface Kopplingsval {
  /** The verifikat's id, or its beteckning such as A12 when only one has it. */
  readonly verifikat: string;
  /** A waiting underlag's id, or the path to a file on this machine. */
  readonly underlag: string;
  readonly prova: boolean;
}

/**
 * Attaches evidence to a verifikat that is already booked.
 *
 * The same thing the app's "Lägg till underlag" does, and as it does the
 * link is its own entry in the log, by this device, and the booked posting is
 * untouched (hard rule 5). Nothing offers to undo it: once attached the file
 * is räkenskapsinformation (bokföringslagen 7 kap. 2 §). So the answer to a
 * trial says so, and only a receipt linked to nothing yet is taken - one
 * already evidence for another verifikat is far more often a wrong match
 * than a receipt that really covers two, and that case is left to the app.
 */
export async function kopplaTillVerifikat(
  db: BokfinkDatabase,
  bocker: Bokforingstillstand,
  val: Kopplingsval,
  beroenden: Agentberoenden,
): Promise<string> {
  const verifikat = hittaVerifikat(bocker, val.verifikat);
  const redanKopplade = [...bocker.underlag.values()].filter((post) =>
    post.verifikat.includes(verifikat.id),
  );

  const befintligt = bocker.underlag.get(val.underlag as Uuid);
  let underlag: Underlag | undefined;
  let fil: (ForberettUnderlag & { readonly sha256: Sha256 }) | undefined;
  if (befintligt !== undefined) {
    underlag = befintligt;
  } else {
    const forberedd = await forberedUnderlag(
      val.underlag,
      underlagsnamn(verifikat.datum, verifikat.beskrivning, redanKopplade.length),
      beroenden.lasFil,
      beroenden.kodaBild,
    );
    const sha256 = await beroenden.hasha(forberedd.data);
    // The same bytes already in the books: link that one, never a copy.
    underlag = [...bocker.underlag.values()].find((post) => post.sha256 === sha256);
    if (underlag === undefined) {
      fil = { ...forberedd, sha256 };
    }
  }

  if (underlag !== undefined && !arOkopplat(underlag)) {
    const agare = underlag.verifikat.map((id) => {
      const post = bocker.verifikat.get(id);
      return post === undefined ? 'ett utkast' : beteckning(post);
    });
    throw new Error(
      underlag.verifikat.includes(verifikat.id)
        ? `${underlag.filnamn} är redan underlag till ${beteckning(verifikat)}. Inget ändrades.`
        : `${underlag.filnamn} hör redan till ${agare.join(' och ')}. Ett underlag som ska ` +
            'täcka flera verifikat kopplas i appen. Inget ändrades.',
    );
  }

  const namn = underlag?.filnamn ?? fil?.filnamn ?? '';
  const storlek = underlag?.storlek ?? fil?.data.byteLength ?? 0;
  const sammanfattning = [
    `${beteckning(verifikat)} ${verifikat.datum} ${verifikat.beskrivning}`,
    ...verifikat.konteringar.map(
      (rad) =>
        `  ${rad.belopp < 0 ? 'kredit' : 'debet '} ${rad.konto} ${
          bocker.konton.get(rad.konto)?.namn ?? ''
        }: ${formatKronor(rad.belopp)}`,
    ),
    ...redanKopplade.map((post) => `  har redan underlag ${post.filnamn}`),
    `  + underlag ${namn} (${kb(storlek)}${
      fil === undefined ? ', väntar redan i appen' : `, från ${val.underlag}`
    })`,
    '',
  ].join('\n');

  if (val.prova) {
    return (
      'Kopplingen går att göra. Inget har ändrats.\n\n' +
      sammanfattning +
      '\nEn koppling till ett bokfört verifikat går inte att ta bort i appen: underlaget ' +
      'blir räkenskapsinformation. Koppla bara efter ett uttryckligt ja.\n'
    );
  }

  const kontext: Skrivkontext = {
    enhet: beroenden.enhet,
    nu: beroenden.nu,
    nyttId: beroenden.nyttId,
  };
  const nya: Sha256[] = [];
  if (underlag === undefined && fil !== undefined) {
    const sparat = await sparaUnderlag(db, kontext, fil);
    underlag = sparat.underlag;
    if (sparat.nytt) {
      nya.push(fil.sha256);
    }
  }
  if (underlag === undefined) {
    throw new Error('Underlaget kunde inte sparas.');
  }
  await kopplaUnderlag(db, kontext, underlag.id, verifikat.id);
  await skickaOchKontrollera(db, nya, beroenden);

  return (
    `Underlaget är kopplat till ${beteckning(verifikat)}. Det syns i appen när ` +
    `telefonen har synkat.\n\n${sammanfattning}`
  );
}

/**
 * The booked verifikat the assistant means.
 *
 * By id, or by beteckning when only one verifikat has it: numbering starts
 * over every räkenskapsår, so A12 can be two verifikat, and then the id has
 * to settle it rather than a guess.
 */
export function hittaVerifikat(
  bocker: Pick<Bokforingstillstand, 'verifikat' | 'utkast'>,
  onskat: string,
): BokfortVerifikat {
  const paId = bocker.verifikat.get(onskat as Uuid);
  if (paId !== undefined) {
    return paId;
  }
  if (bocker.utkast.has(onskat as Uuid)) {
    throw new Error(
      `${onskat} är ett utkast, inte ett bokfört verifikat. Ett utkast får sitt underlag ` +
        'när det skickas, eller i appen.',
    );
  }
  const sokt = onskat.replace(/\s+/g, '').toUpperCase();
  const traffar = [...bocker.verifikat.values()].filter(
    (post) => beteckning(post).toUpperCase() === sokt,
  );
  const [enda] = traffar;
  if (traffar.length === 1 && enda !== undefined) {
    return enda;
  }
  if (traffar.length > 1) {
    throw new Error(
      `Flera verifikat heter ${onskat}, ett per räkenskapsår. Välj med id:\n` +
        traffar.map((post) => `  ${verifikatrad(post)}`).join('\n'),
    );
  }
  throw new Error(`Hittar inget bokfört verifikat ${onskat}.`);
}

/**
 * A receipt's bytes from the server, checked against its address.
 *
 * Sent without a passphrase they are the file itself; with one, an envelope.
 * Undefined when the phone has not sent the file yet.
 */
export async function hamtaUnderlag(
  bocker: Pick<Bokforingstillstand, 'underlag'>,
  id: string,
  beroenden: Pick<Agentberoenden, 'transport' | 'krypto' | 'hasha'>,
): Promise<{ readonly underlag: Underlag; readonly data: Uint8Array }> {
  const underlag = bocker.underlag.get(id as Uuid);
  if (underlag === undefined) {
    throw new Error(`Boken har inget underlag med id ${id}.`);
  }
  const chiffer = await beroenden.transport.hamtaFil(underlag.sha256);
  if (chiffer === undefined) {
    throw new Error(
      `${underlag.filnamn} finns inte på servern än. Den kommer dit när telefonen har synkat.`,
    );
  }
  if ((await beroenden.hasha(chiffer)) === underlag.sha256) {
    return { underlag, data: chiffer };
  }
  const data = await beroenden.krypto.dekrypteraFil(chiffer);
  if ((await beroenden.hasha(data)) !== underlag.sha256) {
    throw new Error(
      `Filen på servern stämmer inte med ${underlag.filnamn}s kontrollsumma.`,
    );
  }
  return { underlag, data };
}

function verifikatrad(post: BokfortVerifikat): string {
  const konteringar = post.konteringar
    .map((kontering) => `${kontering.konto} ${formatKronor(kontering.belopp)}`)
    .join(' / ');
  return `${beteckning(post)} ${post.datum} ${post.beskrivning}: ${konteringar} (id ${post.id})`;
}

function nyastForst(
  verifikat: ReadonlyMap<Uuid, BokfortVerifikat>,
): readonly BokfortVerifikat[] {
  return [...verifikat.values()].sort(
    (a, b) =>
      b.datum.localeCompare(a.datum) ||
      b.serie.localeCompare(a.serie) ||
      b.nummer - a.nummer,
  );
}

function kb(byte: number): string {
  return `${Math.max(1, Math.round(byte / 1024))} kB`;
}

/**
 * The receipts of an annulled verifikat, for the verifikat that replaces it.
 *
 * A correction is an annulment followed by a new booking, and the receipt is
 * the same one: the event did not change, only how it was entered. So nothing
 * is sent again - the file already in the books is linked a second time, as
 * the app does for Ändra. Refused unless the verifikat really is annulled and
 * every receipt is still free (see arFrigjort), so the same receipt cannot
 * quietly back two live bookings.
 */
export function underlagAttArva(
  bocker: Pick<Bokforingstillstand, 'verifikat' | 'utkast' | 'underlag'>,
  onskat: string,
): { readonly verifikat: BokfortVerifikat; readonly underlag: readonly Underlag[] } {
  const verifikat = hittaVerifikat(bocker, onskat);
  const annullerade = annulleradeId(bocker.verifikat);
  if (!annullerade.has(verifikat.id)) {
    throw new Error(
      `${beteckning(verifikat)} är inte annullerat. Annullera det i appen (Ändra) först; ` +
        'då går dess underlag att ta över. Inget skickades.',
    );
  }
  const underlag = [...bocker.underlag.values()].filter((post) =>
    post.verifikat.includes(verifikat.id),
  );
  if (underlag.length === 0) {
    throw new Error(
      `${beteckning(verifikat)} har inget underlag att ta över. Ange en fil i stället. ` +
        'Inget skickades.',
    );
  }
  for (const post of underlag) {
    if (!arFrigjort(post, bocker.verifikat, annullerade)) {
      const agare = post.verifikat
        .filter(
          (id) =>
            !annullerade.has(id) && bocker.verifikat.get(id)?.annullerar === undefined,
        )
        .map((id) => {
          const annat = bocker.verifikat.get(id);
          return annat === undefined ? 'ett utkast' : beteckning(annat);
        });
      throw new Error(
        `${post.filnamn} används redan av ${agare.join(' och ')}. Inget skickades.`,
      );
    }
  }
  return { verifikat, underlag };
}
