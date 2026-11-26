import { describe, expect, it } from 'vitest';

import { ore, oreFromKronor } from '../belopp/ore';
import { uuidv7 } from '../id/uuidv7';
import { kontonummer } from '../konto/konto';
import { datum } from '../tid/datum';
import { verifikatserie } from '../verifikat/serie';
import { balans } from '../verifikat/verifikat';
import { forsaljningskonteringar } from './bokforing';
import {
  brister,
  dubblaNummer,
  krediteradeRader,
  nastaFakturanummer,
  summor,
  TOM_AVSANDARE,
  type Forsaljning,
  type Forsaljningsrad,
} from './faktura';
import { fakturafilnamn, formatAntal, skrivFakturaPdf } from './fakturaPdf';

const kr = oreFromKronor;
const rad = (
  apris: string,
  momssats: Forsaljningsrad['momssats'] = 25,
  antal = 100,
  konto = '3010',
): Forsaljningsrad => ({
  text: 'Hyra av stora salen',
  antal,
  apris: kr(apris),
  momssats,
  lov: 'salt-tjanst',
  konto: kontonummer(konto),
});

const dokument = (andring: Partial<Forsaljning> = {}): Forsaljning => ({
  id: uuidv7(1_790_000_000_000, new Uint8Array(10)),
  slag: 'faktura',
  serie: verifikatserie('A'),
  nummer: 1,
  datum: datum('2026-11-26'),
  forfallodag: datum('2026-12-26'),
  avsandare: {
    ...TOM_AVSANDARE,
    namn: 'Exempelföreningen',
    adress: 'Byvägen 1\n123 45 Byn',
    orgnr: '802000-0000',
    momsnummer: 'SE802000000001',
    bankgiro: '123-4567',
  },
  momsregistrerad: true,
  kund: { namn: 'Kund AB', adress: 'Gatan 2\n543 21 Stan', orgnr: '', epost: '' },
  rader: [rad('1000')],
  meddelande: '',
  ...andring,
});

describe('summor', () => {
  it('rounds the moms once per rate, not once per row', () => {
    // 3 × 0,10 kr: 25 % of 30 öre is 7,5 öre, rounded away from zero to 8.
    // Row by row it would be 3 × 3 = 9 öre.
    const { netto, moms, attBetala } = summor([rad('0,10'), rad('0,10'), rad('0,10')]);
    expect([netto, moms, attBetala]).toEqual([30, 8, 38]);
  });

  it('keeps the rates apart', () => {
    const { grupper } = summor([rad('100', 6), rad('200', 25), rad('50', 0)]);
    expect(grupper).toEqual([
      { sats: 25, netto: kr('200'), moms: kr('50') },
      { sats: 6, netto: kr('100'), moms: kr('6') },
      { sats: 0, netto: kr('50'), moms: ore(0) },
    ]);
  });

  it('counts parts of a quantity, rounded to the öre', () => {
    // 1,5 × 333,33 = 499,995, which is 500,00.
    expect(summor([rad('333,33', 0, 150)]).attBetala).toBe(kr('500'));
  });

  it('mirrors an invoice exactly in its credit note', () => {
    const original = dokument({ rader: [rad('333,33', 25, 150), rad('0,10', 6)] });
    const kredit = summor(krediteradeRader(original));
    const fore = summor(original.rader);
    expect(kredit.attBetala).toBe(-fore.attBetala);
    expect(kredit.moms).toBe(-fore.moms);
  });
});

describe('brister', () => {
  it('accepts a complete invoice', () => {
    expect(brister(dokument())).toEqual([]);
  });

  it('asks for the buyer on an invoice', () => {
    const utan = dokument({ kund: { namn: '', adress: '', orgnr: '', epost: '' } });
    expect(brister(utan)).toEqual(['Fyll i kundens namn.', 'Fyll i kundens adress.']);
  });

  it('lets a receipt up to 4 000 kr leave the buyer out, and not above', () => {
    const kund = { namn: '', adress: '', orgnr: '', epost: '' };
    const litet = dokument({ slag: 'kvitto', kund, rader: [rad('3200')] });
    expect(brister(litet)).toEqual([]);
    const stort = dokument({ slag: 'kvitto', kund, rader: [rad('3200,01')] });
    expect(brister(stort)).toContain('Fyll i kundens namn.');
  });

  it('refuses moms from a seller that is not registered', () => {
    expect(brister(dokument({ momsregistrerad: false }))).toEqual([
      'Rad 1: en bok som inte är momsregistrerad får inte ta ut eller ange moms.',
    ]);
  });

  it('wants a reason where no moms is charged', () => {
    const post = dokument({ momsregistrerad: false, rader: [rad('100', 0)] });
    expect(brister(post)).toEqual([]);
    expect(
      brister({ ...post, avsandare: { ...post.avsandare, undantagstext: ' ' } }),
    ).toEqual(['Skriv varför ingen moms tas ut.']);
  });

  it('wants a momsregistreringsnummer from a registered seller', () => {
    const post = dokument();
    expect(
      brister({ ...post, avsandare: { ...post.avsandare, momsnummer: '' } })[0],
    ).toContain('momsregistreringsnumret');
  });

  it('refuses a due date before the invoice date', () => {
    expect(brister(dokument({ forfallodag: datum('2026-11-25') }))).toHaveLength(1);
  });
});

describe('löpnummer', () => {
  const A = verifikatserie('A');
  const B = verifikatserie('B');

  it('starts where the sender says and goes on from the highest used', () => {
    expect(nastaFakturanummer([], A, 101)).toBe(101);
    expect(
      nastaFakturanummer(
        [
          { serie: A, nummer: 7 },
          { serie: B, nummer: 40 },
        ],
        A,
        1,
      ),
    ).toBe(8);
  });

  it('notices two documents with one number', () => {
    const tva = [
      { serie: A, nummer: 1 },
      { serie: A, nummer: 1 },
    ];
    expect(dubblaNummer(tva)).toEqual(['A-1']);
  });
});

describe('forsaljningskonteringar', () => {
  it('puts the total on the counter account and splits income and moms', () => {
    const post = dokument({
      rader: [rad('1000'), rad('500', 25, 100, '3001'), rad('100', 6)],
    });
    const rader = forsaljningskonteringar(post, kontonummer('1930'));
    expect(rader).toEqual([
      { konto: '1930', belopp: kr('1981') },
      { konto: '3010', belopp: kr('-1100') },
      { konto: '3001', belopp: kr('-500') },
      { konto: '2611', belopp: kr('-375') },
      { konto: '2631', belopp: kr('-6') },
    ]);
    expect(balans(rader)).toBe(0);
  });

  it('turns every row round for a credit note', () => {
    const original = dokument();
    const rader = forsaljningskonteringar(
      { ...original, slag: 'kreditfaktura', rader: krediteradeRader(original) },
      kontonummer('1500'),
    );
    expect(rader[0]).toEqual({ konto: '1500', belopp: kr('-1250') });
    expect(balans(rader)).toBe(0);
  });
});

describe('PDF', () => {
  it('writes quantities the Swedish way', () => {
    expect([100, 150, 5, -225].map(formatAntal)).toEqual(['1', '1,5', '0,05', '-2,25']);
  });

  it('names the file after what it is, its number and the sender', () => {
    expect(fakturafilnamn(dokument())).toBe('Faktura A-1 Exempelföreningen.pdf');
  });

  it('writes a document, over several pages when it is long', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const kort = await PDFDocument.load(await skrivFakturaPdf(dokument()));
    expect(kort.getPageCount()).toBe(1);

    const lang = dokument({
      rader: Array.from({ length: 80 }, () => rad('10')),
      meddelande: `Tack! ${'x'.repeat(300)} 🎉`,
    });
    const flera = await PDFDocument.load(
      await skrivFakturaPdf(lang, datum('2026-12-01')),
    );
    expect(flera.getPageCount()).toBeGreaterThan(1);
  });
});
