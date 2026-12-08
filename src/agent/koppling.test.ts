import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it } from 'vitest';

import { ore } from '../domain/belopp/ore';
import { uuidv7, type Uuid } from '../domain/id/uuidv7';
import { kontonummer, skapaKonto } from '../domain/konto/konto';
import { skapaRakenskapsar } from '../domain/rakenskapsar/rakenskapsar';
import { datum } from '../domain/tid/datum';
import { verifikatserie } from '../domain/verifikat/serie';
import { skapaUtkast, type BokfortVerifikat } from '../domain/verifikat/verifikat';
import { lasLogg, lasTillstand } from '../data/bokforing';
import { BokfinkDatabase } from '../data/db';
import {
  annulleraVerifikat,
  bokforUtkast,
  skrivKonto,
  skrivRakenskapsar,
  sparaUtkast,
} from '../data/kommandon';
import { synka, type Fjarrpost, type Krypto, type Synktransport } from '../data/synk';
import { sparaUnderlag, sparaUnderlagstext } from '../data/underlag';
import { hashaFil } from '../platform/hash';
import { synkkrypto } from '../platform/synkkrypto';
import { korAgent, tolkaKommando, type Agentberoenden } from './agent';
import { hamtaUnderlag } from './koppling';

let raknare = 0;
let klockslag = 1_789_000_000_000;
const nyttId = () => uuidv7((klockslag += 1), new Uint8Array(10).fill(5));

const kontext = (enhet: string) => ({
  enhet,
  nu: () => '2026-09-12T18:00:00.000Z',
  nyttId,
});

/** What the re-encoder makes of a file on disk. */
const KODAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7]);
/** A receipt photographed in the app and waiting there. */
const FOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 1, 1]);

function fejkserver(): Synktransport {
  const poster: Fjarrpost[] = [];
  const filer = new Map<string, Uint8Array>();
  return {
    hamta: async (markor: { created: string; id: string } | undefined) => {
      const efter = markor === undefined ? '' : `${markor.created}|${markor.id}`;
      return poster.filter((post) => `${post.created}|${post.id}` > efter);
    },
    skicka: async (nya: readonly Fjarrpost[]) => {
      for (const post of nya) {
        if (!poster.some((redan) => redan.op_id === post.op_id)) {
          const lopnummer = String(poster.length + 1).padStart(6, '0');
          poster.push({ ...post, created: lopnummer, id: `rad${lopnummer}` });
        }
      }
    },
    bokbeskrivning: async () => undefined,
    beskrivBok: async () => undefined,
    filadresser: async () => [...filer.keys()],
    skickaFil: async (adress: string, chiffer: Uint8Array) => {
      filer.set(adress, chiffer);
    },
    hamtaFil: async (adress: string) => filer.get(adress),
  };
}

describe('linking underlag to booked verifikat from the assistant', () => {
  let server: Synktransport;
  let krypto: Krypto;
  let telefonen: BokfinkDatabase;
  let foder: BokfortVerifikat;
  let vantande: Uuid;

  const nyDb = async (namn: string) => {
    const db = new BokfinkDatabase(`koppling-${namn}-${(raknare += 1)}`);
    await db.open();
    return db;
  };

  const beroenden = (): Agentberoenden => ({
    transport: server,
    krypto,
    enhet: 'claude-pi',
    nu: () => '2026-09-12T18:05:00.000Z',
    idag: () => datum('2026-09-12'),
    nyttId,
    hasha: hashaFil,
    lasFil: async () => KODAD,
    lasText: async () => '',
    kodaBild: async () => KODAD,
  });

  const kor = async (argv: string[]) => {
    const kommando = tolkaKommando(argv);
    if (kommando.typ === 'las-nya' || kommando.typ === 'bocker') {
      throw new Error('not a command for one book');
    }
    return korAgent(await nyDb('pi'), kommando, beroenden());
  };

  const synkaTelefonen = () =>
    synka(telefonen, server, krypto, 'telefonen', { hasha: hashaFil });

  const bokfor = (dag: string, beskrivning: string, kronor: number) =>
    bokforUtkast(
      telefonen,
      kontext('telefonen'),
      skapaUtkast({
        id: nyttId(),
        datum: datum(dag),
        beskrivning,
        konteringar: [
          { konto: kontonummer('4010'), belopp: ore(kronor * 100) },
          { konto: kontonummer('1930'), belopp: ore(-kronor * 100) },
        ],
      }),
      verifikatserie('A'),
    );

  beforeEach(async () => {
    server = fejkserver();
    krypto = await synkkrypto('korrekt häst batteri', 1000);
    telefonen = await nyDb('telefonen');
    for (const [id, ar] of [
      ['01990000-0000-7000-8000-000000002025', '2025'],
      ['01990000-0000-7000-8000-000000002026', '2026'],
    ] as const) {
      await skrivRakenskapsar(
        telefonen,
        kontext('telefonen'),
        skapaRakenskapsar({
          id: id as Uuid,
          start: datum(`${ar}-01-01`),
          slut: datum(`${ar}-12-31`),
        }),
      );
    }
    for (const [nummer, namn] of [
      ['4010', 'Inköp av material och varor'],
      ['1930', 'Företagskonto'],
    ] as const) {
      await skrivKonto(telefonen, kontext('telefonen'), skapaKonto({ nummer, namn }));
    }
    foder = await bokfor('2026-09-04', 'Foder, Lantmännen', 500);
    const { underlag } = await sparaUnderlag(telefonen, kontext('telefonen'), {
      sha256: await hashaFil(FOTO),
      mime: 'image/jpeg',
      filnamn: 'kvitto.jpg',
      data: FOTO,
    });
    vantande = underlag.id;
    await synkaTelefonen();
  });

  it('links a waiting receipt to a booked verifikat, as its own device', async () => {
    const svar = await kor(['koppla', foder.id, vantande]);
    expect(svar).toContain('Underlaget är kopplat till A1');

    await synkaTelefonen();
    const tillstand = await lasTillstand(telefonen);
    expect(tillstand.underlag.get(vantande)?.verifikat).toEqual([foder.id]);
    // The booked posting is untouched (hard rule 5).
    expect(tillstand.verifikat.get(foder.id)).toEqual(foder);

    const lankar = (await lasLogg(telefonen)).filter(
      (post) => post.typ === 'underlag.kopplat',
    );
    expect(lankar.map((post) => post.enhet)).toEqual(['claude-pi']);
  });

  it('changes nothing when only asked to check, and says the link is for good', async () => {
    const svar = await kor(['koppla', '--prova', 'A1', vantande]);
    expect(svar).toContain('Inget har ändrats');
    expect(svar).toContain('går inte att ta bort');
    expect(svar).toContain('debet  4010 Inköp av material och varor: 500,00');

    await synkaTelefonen();
    expect((await lasTillstand(telefonen)).underlag.get(vantande)?.verifikat).toEqual([]);
  });

  it('stores and links a file from this machine, named after the verifikat', async () => {
    const svar = await kor(['koppla', 'A1', '/uploads/photo.jpeg']);
    expect(svar).toContain('2026-09-04-foder-lantmannen.jpg');

    await synkaTelefonen();
    const nytt = [...(await lasTillstand(telefonen)).underlag.values()].find(
      (post) => post.id !== vantande,
    );
    expect(nytt?.verifikat).toEqual([foder.id]);
    expect(await server.filadresser()).toContain(await hashaFil(KODAD));
  });

  it('refuses a receipt that is already evidence for a verifikat', async () => {
    await kor(['koppla', 'A1', vantande]);
    await synkaTelefonen();
    const annat = await bokfor('2026-09-05', 'Spik', 80);
    await synkaTelefonen();

    await expect(kor(['koppla', annat.id, vantande])).rejects.toThrow(
      'hör redan till A1',
    );
    await expect(kor(['koppla', foder.id, vantande])).rejects.toThrow(
      'är redan underlag till A1',
    );
  });

  it('asks for the id when a beteckning is in more than one year', async () => {
    await bokfor('2025-06-01', 'Gammalt foder', 100);
    await synkaTelefonen();

    await expect(kor(['koppla', 'A1', vantande])).rejects.toThrow('Välj med id');
  });

  it('refuses a draft, which gets its receipt another way', async () => {
    const utkast = skapaUtkast({
      id: nyttId(),
      datum: datum('2026-09-06'),
      beskrivning: 'Väntar',
      konteringar: [
        { konto: kontonummer('4010'), belopp: ore(100) },
        { konto: kontonummer('1930'), belopp: ore(-100) },
      ],
    });
    await sparaUtkast(telefonen, kontext('telefonen'), utkast);
    await synkaTelefonen();

    await expect(kor(['koppla', utkast.id, vantande])).rejects.toThrow('är ett utkast');
  });

  it('lists booked verifikat without underlag, leaving annulleringar out', async () => {
    const spik = await bokfor('2026-09-05', 'Spik', 80);
    await annulleraVerifikat(telefonen, kontext('telefonen'), spik, datum('2026-09-06'));
    await bokfor('2025-03-01', 'Förra året', 10);
    await synkaTelefonen();
    await kor(['koppla', foder.id, vantande]);

    const svar = await kor(['utan-underlag']);
    expect(svar).toContain('Spik');
    expect(svar).toContain('[annullerat]');
    expect(svar).not.toContain('Foder');
    expect(svar).not.toContain('Annullering');
    // Without dates only the open years, which here are both.
    expect(svar).toContain('Förra året');
    expect(await kor(['utan-underlag', '2026-01-01', '2026-12-31'])).not.toContain(
      'Förra året',
    );
  });

  it('lists waiting receipts with what OCR read, marked as someone else’s text', async () => {
    await sparaUnderlagstext(
      telefonen,
      kontext('telefonen'),
      vantande,
      'LANTMÄNNEN\nTotalt 500,00',
      88,
    );
    await synkaTelefonen();

    const svar = await kor(['okopplade']);
    expect(svar).toContain(vantande);
    expect(svar).toContain('skriven av någon annan');
    expect(svar).toContain('LANTMÄNNEN Totalt 500,00');
  });

  it('fetches one receipt and checks it against its address', async () => {
    const db = await nyDb('pi');
    await synka(db, server, krypto, 'claude-pi', { hasha: hashaFil });
    const { underlag, data } = await hamtaUnderlag(await lasTillstand(db), vantande, {
      transport: server,
      krypto,
      hasha: hashaFil,
    });
    expect(underlag.filnamn).toBe('kvitto.jpg');
    expect(data).toEqual(FOTO);
  });
});

describe('tolkaKommando for linking', () => {
  it('reads the new forms', () => {
    expect(tolkaKommando(['okopplade', '--bok', 'kontera'])).toEqual({
      typ: 'okopplade',
      bok: 'kontera',
    });
    expect(tolkaKommando(['utan-underlag'])).toEqual({ typ: 'utan-underlag' });
    expect(tolkaKommando(['utan-underlag', '2026-01-01', '2026-06-30'])).toEqual({
      typ: 'utan-underlag',
      fran: '2026-01-01',
      till: '2026-06-30',
    });
    expect(tolkaKommando(['koppla', '--prova', 'A12', '/f.pdf'])).toEqual({
      typ: 'koppla',
      verifikat: 'A12',
      underlag: '/f.pdf',
      prova: true,
    });
  });

  it('answers anything else with how it is used', () => {
    expect(() => tolkaKommando(['utan-underlag', 'igår'])).toThrow('Användning');
    expect(() => tolkaKommando(['koppla', 'A12'])).toThrow('Användning');
    expect(() => tolkaKommando(['okopplade', 'extra'])).toThrow('Användning');
  });
});
