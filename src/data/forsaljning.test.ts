import 'fake-indexeddb/auto';

import { describe, expect, it } from 'vitest';

import { oreFromKronor } from '../domain/belopp/ore';
import type { Bokprofil } from '../domain/bok/bokprofil';
import { TOM_AVSANDARE, type Forsaljning } from '../domain/faktura/faktura';
import { lagen } from '../domain/faktura/status';
import { bygg } from '../domain/handelse/handelse';
import { uuidv7, type Uuid } from '../domain/id/uuidv7';
import { kontonummer, skapaKonto } from '../domain/konto/konto';
import type { Redovisningsmetod } from '../domain/moms/redovisningsmetod';
import { skapaRakenskapsar } from '../domain/rakenskapsar/rakenskapsar';
import { datum } from '../domain/tid/datum';
import { fakturor } from '../domain/verifikat/reskontra';
import { verifikatserie } from '../domain/verifikat/serie';
import { hashaFil } from '../platform/hash';
import { exportera, importera } from './backup';
import { lasLogg, lasTillstand, skyddaBokfordaVerifikat } from './bokforing';
import { BokfinkDatabase } from './db';
import { registreraBetalning } from './fakturor';
import {
  bokforBetalning,
  krediteraForsaljning,
  sparaAvsandare,
  utfardaForsaljning,
  type Forsaljningsval,
  type NyForsaljning,
} from './forsaljning';
import {
  annulleraVerifikat,
  momslas,
  skrivKonto,
  skrivRakenskapsar,
  type Skrivkontext,
} from './kommandon';

let raknare = 0;
let klockslag = 1_795_000_000_000;
const kontext: Skrivkontext = {
  enhet: 'enhet-a',
  nu: () => '2026-11-26T08:00:00.000Z',
  idag: () => datum('2026-11-26'),
  nyttId: () => uuidv7((klockslag += 1), new Uint8Array(10).fill(3)),
};
const kr = oreFromKronor;

const val = (profil: Bokprofil = 'enskild_firma'): Forsaljningsval => ({
  serie: verifikatserie('A'),
  profil,
  underlagsfil: async (post, betald) => {
    const data = new TextEncoder().encode(`%PDF ${post.id} ${betald ?? ''}`);
    return {
      sha256: await hashaFil(data),
      mime: 'application/pdf',
      filnamn: `${post.serie}-${post.nummer}.pdf`,
      data,
    };
  },
});

async function bok() {
  const db = new BokfinkDatabase(`kontera-forsaljning-${(raknare += 1)}`);
  skyddaBokfordaVerifikat(db);
  await db.open();
  await skrivKonto(db, kontext, skapaKonto({ nummer: '1930', namn: 'Bank' }));
  await skrivRakenskapsar(
    db,
    kontext,
    skapaRakenskapsar({
      id: kontext.nyttId!(),
      start: datum('2026-01-01'),
      slut: datum('2026-12-31'),
    }),
  );
  return db;
}

const ny = (andring: Partial<NyForsaljning> = {}): NyForsaljning => ({
  slag: 'faktura',
  datum: datum('2026-11-20'),
  forfallodag: datum('2026-12-20'),
  avsandare: {
    ...TOM_AVSANDARE,
    namn: 'Firman',
    adress: 'Byvägen 1',
    orgnr: '800101-0000',
    momsnummer: 'SE800101000001',
  },
  momsregistrerad: true,
  kund: { namn: 'Kund', adress: 'Gatan 2', orgnr: '', epost: 'kund@example.com' },
  rader: [
    {
      text: 'Arbete',
      antal: 100,
      apris: kr('1000'),
      momssats: 25,
      lov: 'salt-tjanst',
      konto: kontonummer('3000'),
    },
  ],
  meddelande: '',
  ...andring,
});

async function utfarda(
  db: BokfinkDatabase,
  metod: Redovisningsmetod,
  andring: Partial<NyForsaljning> = {},
) {
  return utfardaForsaljning(db, kontext, ny(andring), {
    ...val(),
    metod,
    betalkonto: kontonummer('1930'),
  });
}

async function lage(db: BokfinkDatabase, post: Forsaljning, profil?: Bokprofil) {
  const t = await lasTillstand(db);
  return lagen(
    [...t.forsaljningar.values()],
    [...t.verifikat.values()],
    profil ?? 'enskild_firma',
  ).get(post.id)!;
}

const konteringar = (v: { konteringar: readonly { konto: string; belopp: number }[] }) =>
  v.konteringar.map((r) => [r.konto, r.belopp]);

const betala = (db: BokfinkDatabase, id: Uuid, extra = {}) =>
  bokforBetalning(
    db,
    kontext,
    { id, datum: datum('2026-11-25'), betalkonto: kontonummer('1930'), ...extra },
    val(),
  );

describe('kontantmetoden', () => {
  it('books nothing until the invoice is paid, then income and moms', async () => {
    const db = await bok();
    const { post, verifikat } = await utfarda(db, 'kontantmetoden');
    expect(verifikat).toBeUndefined();
    expect((await lage(db, post)).status).toBe('obetald');

    const betalning = await betala(db, post.id);
    expect(konteringar(betalning)).toEqual([
      ['1930', kr('1250')],
      ['3000', kr('-1000')],
      ['2611', kr('-250')],
    ]);
    expect((await lage(db, post)).status).toBe('betald');
    // The accounts it needed were added, and the document is the underlag.
    const t = await lasTillstand(db);
    expect(t.konton.has(kontonummer('3000'))).toBe(true);
    expect([...t.underlag.values()][0]!.verifikat).toEqual([betalning.id]);
    await expect(betala(db, post.id)).rejects.toThrow('ingen betalning kvar');
  });

  it('makes an invoice unpaid again when its payment is reversed', async () => {
    const db = await bok();
    const { post } = await utfarda(db, 'kontantmetoden');
    const betalning = await betala(db, post.id);
    await annulleraVerifikat(db, kontext, betalning, datum('2026-11-26'));
    expect((await lage(db, post)).status).toBe('obetald');
  });

  it('settles a receivable taken up in the bokslut without income twice', async () => {
    const db = await bok();
    const { post } = await utfarda(db, 'kontantmetoden');
    const betalning = await betala(db, post.id, { togsUppSomFordran: true });
    expect(konteringar(betalning)).toEqual([
      ['1930', kr('1250')],
      ['1500', kr('-1250')],
    ]);
    expect((await lage(db, post)).status).toBe('betald');
  });

  it('needs no booking to credit an invoice that was never paid', async () => {
    const db = await bok();
    const { post } = await utfarda(db, 'kontantmetoden');
    const kredit = await krediteraForsaljning(
      db,
      kontext,
      { id: post.id, datum: datum('2026-11-26'), meddelande: '' },
      val(),
    );
    expect(kredit.verifikat).toBeUndefined();
    expect(kredit.post.krediterarNummer).toBe('A-1');
    expect((await lage(db, post)).status).toBe('krediterad');
    expect((await lage(db, kredit.post)).status).toBe('klar');
    await expect(betala(db, post.id)).rejects.toThrow('ingen betalning kvar');
  });

  it('books the money back when a paid receipt is credited and repaid', async () => {
    const db = await bok();
    const { post, verifikat } = await utfarda(db, 'kontantmetoden', { slag: 'kvitto' });
    expect(verifikat).toBeDefined();
    expect((await lage(db, post)).status).toBe('betald');
    const { post: kredit } = await krediteraForsaljning(
      db,
      kontext,
      { id: post.id, datum: datum('2026-11-26'), meddelande: '' },
      val(),
    );
    expect((await lage(db, kredit)).status).toBe('att_aterbetala');
    const aterbetalning = await betala(db, kredit.id);
    expect(konteringar(aterbetalning)).toEqual([
      ['1930', kr('-1250')],
      ['3000', kr('1000')],
      ['2611', kr('250')],
    ]);
    expect((await lage(db, kredit)).status).toBe('aterbetald');
    expect((await lage(db, post)).status).toBe('betald');
  });
});

describe('faktureringsmetoden', () => {
  it('books the receivable at once and the payment against it', async () => {
    const db = await bok();
    const { post, verifikat } = await utfarda(db, 'faktureringsmetoden');
    expect(konteringar(verifikat!)[0]).toEqual(['1500', kr('1250')]);
    expect((await lage(db, post)).status).toBe('obetald');
    const betalning = await betala(db, post.id);
    expect(konteringar(betalning)).toEqual([
      ['1930', kr('1250')],
      ['1500', kr('-1250')],
    ]);
    expect((await lage(db, post)).status).toBe('betald');
  });

  it('follows a payment registered under Mer, Fakturor', async () => {
    const db = await bok();
    const { post } = await utfarda(db, 'faktureringsmetoden');
    const t = await lasTillstand(db);
    const [oppen] = fakturor([...t.verifikat.values()]);
    await registreraBetalning(db, kontext, oppen!.verifikat.id, {
      datum: datum('2026-11-25'),
      belopp: kr('1250'),
      betalkonto: kontonummer('1930'),
    });
    expect((await lage(db, post)).status).toBe('betald');
    // The day the money came, not the day of the invoice.
    expect((await lage(db, post)).betaldag).toBe('2026-11-25');
  });

  it('clears the receivable when an unpaid invoice is credited', async () => {
    const db = await bok();
    const { post } = await utfarda(db, 'faktureringsmetoden');
    const { post: kredit, verifikat } = await krediteraForsaljning(
      db,
      kontext,
      { id: post.id, datum: datum('2026-11-26'), meddelande: '' },
      val(),
    );
    expect(konteringar(verifikat!)[0]).toEqual(['1500', kr('-1250')]);
    expect((await lage(db, post)).status).toBe('krediterad');
    expect((await lage(db, kredit)).status).toBe('klar');
    const t = await lasTillstand(db);
    expect(fakturor([...t.verifikat.values()]).every((f) => f.kvar === 0)).toBe(true);
  });

  it('uses 1510 for an association', async () => {
    const db = await bok();
    const { verifikat } = await utfardaForsaljning(db, kontext, ny(), {
      ...val('forening'),
      metod: 'faktureringsmetoden',
    });
    expect(konteringar(verifikat!)[0]).toEqual(['1510', kr('1250')]);
  });
});

describe('boken', () => {
  it('saves nothing when the booking is refused', async () => {
    const db = await bok();
    const t = await lasTillstand(db);
    const ar = [...t.rakenskapsar.values()][0]!;
    await momslas(db, kontext, ar.id, datum('2026-11-22'));
    await expect(utfarda(db, 'faktureringsmetoden')).rejects.toThrow();
    const efter = await lasTillstand(db);
    expect(efter.forsaljningar.size).toBe(0);
    expect(efter.verifikat.size).toBe(0);
  });

  it('numbers in one run for invoices and receipts', async () => {
    const db = await bok();
    const ett = await utfarda(db, 'kontantmetoden');
    const tva = await utfarda(db, 'kontantmetoden', { slag: 'kvitto' });
    expect([ett.post.nummer, tva.post.nummer]).toEqual([1, 2]);
  });

  it('is rebuilt from the log, and moves with a backup', async () => {
    const db = await bok();
    await sparaAvsandare(db, kontext, ny().avsandare);
    const { post } = await utfarda(db, 'faktureringsmetoden');
    await betala(db, post.id);
    const fore = await lasTillstand(db);
    const byggt = bygg(await lasLogg(db));
    expect(byggt.forsaljningar).toEqual(fore.forsaljningar);
    expect(byggt.avsandare).toEqual(fore.avsandare);

    const annan = new BokfinkDatabase(`kontera-forsaljning-${(raknare += 1)}`);
    await annan.open();
    await importera(annan, await exportera(db));
    const efter = await lasTillstand(annan);
    expect(efter.forsaljningar).toEqual(fore.forsaljningar);
    expect(efter.avsandare).toEqual(fore.avsandare);
    expect(efter.verifikat).toEqual(fore.verifikat);
  });
});
