import type { PDFFont } from 'pdf-lib';

import { formatKronor, negate, type Ore } from '../belopp/ore';
import type { Datum } from '../tid/datum';
import { fakturanummer, radnetto, SLAGNAMN, summor, type Forsaljning } from './faktura';

/**
 * An invoice, receipt or credit note as the PDF the customer gets.
 *
 * What has to be on it is decided in faktura.ts (see brister there, with its
 * sources); this file only puts it on the sheet. Helvetica's built-in WinAnsi
 * encoding covers å, ä and ö, so no font is embedded.
 */

const SIDBREDD = 595.28; // A4, in points.
const SIDHOJD = 841.89;
const MARGINAL = 50;
const HOGER = SIDBREDD - MARGINAL;
const RADHOJD = 14;
const TEXT = 10;
const LITEN = 8;

/** "1,5" from 150 hundredths. */
export function formatAntal(hundradelar: number): string {
  const tecken = hundradelar < 0 ? '-' : '';
  const siffror = String(Math.abs(hundradelar)).padStart(3, '0');
  const hela = siffror.slice(0, -2);
  const delar = siffror.slice(-2).replace(/0+$/, '');
  return `${tecken}${hela}${delar === '' ? '' : `,${delar}`}`;
}

/** The name the file is shared under, which Mail also uses as the subject. */
export function fakturafilnamn(post: Forsaljning): string {
  const avsandare = post.avsandare.namn.replace(/[\\/:*?"<>|]+/g, ' ').trim();
  return `${SLAGNAMN[post.slag]} ${fakturanummer(post)} ${avsandare}.pdf`;
}

export async function skrivFakturaPdf(
  post: Forsaljning,
  /** The day it was paid, for the copy that serves as the receipt. */
  betald?: Datum,
): Promise<Uint8Array> {
  // Imported when asked for, as for the reports.
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const dokument = await PDFDocument.create();
  const rubrik = SLAGNAMN[post.slag];
  dokument.setTitle(`${rubrik} ${fakturanummer(post)} – ${post.avsandare.namn}`);
  const font = await dokument.embedFont(StandardFonts.Helvetica);
  const fet = await dokument.embedFont(StandardFonts.HelveticaBold);

  let sida = dokument.addPage([SIDBREDD, SIDHOJD]);
  let y = SIDHOJD - MARGINAL;

  const kanSkrivas = new Set(font.getCharacterSet());
  const rensa = (text: string): string =>
    [...text]
      .map((tecken) => (kanSkrivas.has(tecken.codePointAt(0)!) ? tecken : '?'))
      .join('');

  interface Val {
    readonly fet?: boolean;
    readonly storlek?: number;
  }
  const valj = (val: Val): PDFFont => (val.fet === true ? fet : font);

  function skriv(text: string, x: number, val: Val = {}): void {
    sida.drawText(rensa(text), { x, y, size: val.storlek ?? TEXT, font: valj(val) });
  }
  function hoger(text: string, x: number, val: Val = {}): void {
    const rent = rensa(text);
    const bredd = valj(val).widthOfTextAtSize(rent, val.storlek ?? TEXT);
    sida.drawText(rent, {
      x: x - bredd,
      y,
      size: val.storlek ?? TEXT,
      font: valj(val),
    });
  }
  function ner(rader = 1): void {
    y -= RADHOJD * rader;
  }
  function plats(rader: number): boolean {
    if (y - RADHOJD * rader >= MARGINAL + 50) return false;
    sida = dokument.addPage([SIDBREDD, SIDHOJD]);
    y = SIDHOJD - MARGINAL;
    return true;
  }
  /** Breaks a text into lines no wider than `bredd`, keeping its own breaks. */
  function brytning(text: string, bredd: number, val: Val = {}): string[] {
    const f = valj(val);
    const storlek = val.storlek ?? TEXT;
    const ryms = (s: string) => f.widthOfTextAtSize(s, storlek) <= bredd;
    return text.split(/\r?\n/).flatMap((stycke) => {
      const rader: string[] = [];
      let rad = '';
      for (let ord of rensa(stycke).split(/\s+/).filter(Boolean)) {
        const prov = rad === '' ? ord : `${rad} ${ord}`;
        if (ryms(prov)) {
          rad = prov;
          continue;
        }
        if (rad !== '') rader.push(rad);
        // A word wider than the column, such as a long address, is cut.
        while (!ryms(ord) && ord.length > 1) {
          let langd = ord.length - 1;
          while (langd > 1 && !ryms(ord.slice(0, langd))) langd -= 1;
          rader.push(ord.slice(0, langd));
          ord = ord.slice(langd);
        }
        rad = ord;
      }
      if (rad !== '') rader.push(rad);
      return rader;
    });
  }
  function stycke(text: string, x: number, bredd: number, val: Val = {}): void {
    for (const rad of brytning(text, bredd, val)) {
      plats(1);
      skriv(rad, x, val);
      ner();
    }
  }

  const { avsandare, kund } = post;

  // Seller to the left, what the paper is to the right.
  const topp = y;
  stycke(avsandare.namn, MARGINAL, 260, { fet: true, storlek: 14 });
  stycke(avsandare.adress, MARGINAL, 260);
  const efterAvsandare = y;

  y = topp;
  hoger(rubrik.toUpperCase(), HOGER, { fet: true, storlek: 16 });
  ner(1.5);
  const uppgifter: [string, string | undefined][] = [
    ['Nummer', fakturanummer(post)],
    ['Datum', post.datum],
    ['Leveransdatum', post.leveransdatum],
    ['Förfallodag', betald === undefined ? post.forfallodag : undefined],
    ['Krediterar', post.krediterarNummer],
  ];
  for (const [namn, varde] of uppgifter) {
    if (varde === undefined) continue;
    skriv(namn, 340);
    hoger(varde, HOGER);
    ner();
  }

  y = Math.min(y, efterAvsandare) - RADHOJD;

  if (kund.namn.trim() !== '' || kund.adress.trim() !== '') {
    skriv('Kund', MARGINAL, { fet: true });
    ner();
    stycke(kund.namn, MARGINAL, 300);
    stycke(kund.adress, MARGINAL, 300);
    if (kund.orgnr.trim() !== '') stycke(kund.orgnr, MARGINAL, 300);
    ner();
  }

  // The rows. Without moms there is no rate column and nothing to be "exkl.".
  const medMoms = post.momsregistrerad;
  const kolumn = medMoms
    ? { antal: 320, apris: 405, sats: 450, belopp: HOGER, text: 225 }
    : { antal: 365, apris: 455, sats: 0, belopp: HOGER, text: 265 };
  function huvud(): void {
    skriv('Beskrivning', MARGINAL, { fet: true, storlek: LITEN });
    hoger('Antal', kolumn.antal, { fet: true, storlek: LITEN });
    hoger(medMoms ? 'À-pris exkl.' : 'À-pris', kolumn.apris, {
      fet: true,
      storlek: LITEN,
    });
    if (medMoms) hoger('Moms', kolumn.sats, { fet: true, storlek: LITEN });
    hoger(medMoms ? 'Belopp exkl.' : 'Belopp', kolumn.belopp, {
      fet: true,
      storlek: LITEN,
    });
    ner(0.4);
    sida.drawLine({
      start: { x: MARGINAL, y },
      end: { x: HOGER, y },
      thickness: 0.5,
    });
    ner();
  }
  plats(3);
  huvud();
  for (const rad of post.rader) {
    const textrader = brytning(rad.text, kolumn.text);
    if (plats(Math.max(textrader.length, 1))) huvud();
    hoger(formatAntal(rad.antal), kolumn.antal);
    hoger(formatKronor(rad.apris), kolumn.apris);
    if (medMoms) hoger(`${rad.momssats} %`, kolumn.sats);
    hoger(formatKronor(radnetto(rad)), kolumn.belopp);
    for (const textrad of textrader) {
      skriv(textrad, MARGINAL);
      ner();
    }
  }

  const { grupper, netto, moms, attBetala } = summor(post.rader);
  ner(0.5);
  function summarad(namn: string, belopp: Ore, val: Val = {}, valuta = ''): void {
    plats(1);
    skriv(namn, 320, val);
    hoger(`${formatKronor(belopp)}${valuta}`, HOGER, val);
    ner();
  }
  if (medMoms) {
    for (const grupp of grupper) {
      summarad(`Underlag ${grupp.sats} % moms`, grupp.netto);
      summarad(`Moms ${grupp.sats} %`, grupp.moms);
    }
    summarad('Summa exkl. moms', netto);
    summarad('Summa moms', moms);
  }
  const kredit = post.slag === 'kreditfaktura';
  const slutrad = kredit
    ? 'Att få tillbaka'
    : betald !== undefined || post.slag === 'kvitto'
      ? 'Betalt'
      : 'Att betala';
  ner(0.3);
  summarad(
    slutrad,
    kredit ? negate(attBetala) : attBetala,
    { fet: true, storlek: 12 },
    ' kr',
  );
  ner();

  if (post.rader.some((rad) => rad.momssats === 0)) {
    stycke(avsandare.undantagstext, MARGINAL, HOGER - MARGINAL);
    ner();
  }

  if (betald !== undefined || post.slag === 'kvitto') {
    plats(2);
    skriv(`Betald ${betald ?? post.datum}. Tack!`, MARGINAL, { fet: true });
    ner(2);
  } else if (post.slag === 'faktura') {
    const satt = [
      ['Bankgiro', avsandare.bankgiro],
      ['Plusgiro', avsandare.plusgiro],
      ['Bankkonto', avsandare.bankkonto],
      ['Swish', avsandare.swish],
    ].filter(([, varde]) => varde!.trim() !== '');
    if (satt.length > 0) {
      plats(satt.length + 3);
      skriv('Betalning', MARGINAL, { fet: true });
      ner();
      for (const [namn, varde] of satt) {
        skriv(namn!, MARGINAL);
        skriv(varde!, MARGINAL + 80);
        ner();
      }
      skriv(`Ange ${fakturanummer(post)} vid betalning.`, MARGINAL);
      ner(2);
    }
  }

  if (post.meddelande.trim() !== '') {
    stycke(post.meddelande, MARGINAL, HOGER - MARGINAL);
  }

  const fot = [
    avsandare.namn,
    `Org.nr ${avsandare.orgnr}`,
    post.momsregistrerad ? `Momsreg.nr ${avsandare.momsnummer}` : '',
    avsandare.fskatt ? 'Godkänd för F-skatt' : '',
    avsandare.epost,
    avsandare.telefon,
  ]
    .filter((del) => del.trim() !== '')
    .join(' · ');
  const fotrader = brytning(fot, HOGER - MARGINAL, { storlek: LITEN });
  const sidor = dokument.getPages();
  sidor.forEach((blad, index) => {
    sida = blad;
    y = 28 + (fotrader.length - 1) * 10;
    for (const rad of fotrader) {
      skriv(rad, MARGINAL, { storlek: LITEN });
      y -= 10;
    }
    if (sidor.length > 1) {
      y = 48 + (fotrader.length - 1) * 10;
      hoger(`Sida ${index + 1} av ${sidor.length}`, HOGER, { storlek: LITEN });
    }
  });

  return dokument.save();
}
