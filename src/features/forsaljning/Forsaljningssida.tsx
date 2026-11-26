import { useEffect, useState } from 'react';

import type { Lov } from '../../domain/beslutstrad/beslutstrad';
import type { Bokprofil } from '../../domain/bok/bokprofil';
import {
  dubblaNummer,
  fakturanummer,
  nastaFakturanummer,
  SLAGNAMN,
  summor,
  tidigareKunder,
  TOM_AVSANDARE,
  type Avsandare,
  type Forsaljning,
} from '../../domain/faktura/faktura';
import type { Lage } from '../../domain/faktura/status';
import type { Uuid } from '../../domain/id/uuidv7';
import type { Kontonummer } from '../../domain/konto/konto';
import type { Redovisningsmetod } from '../../domain/moms/redovisningsmetod';
import type { Datum } from '../../domain/tid/datum';
import type { Verifikatserie } from '../../domain/verifikat/serie';
import type { NyForsaljning, Utfardande } from '../../data/forsaljning';
import { Tillbaka } from '../../ui/Tillbaka';
import { visaBelopp } from '../bokfor/Beloppsfalt';
import { Avsandarform } from './Avsandarform';
import { Dokumentform, type Betalkonto } from './Dokumentform';
import { Dokumentvy, type Betalningsuppgifter } from './Dokumentvy';
import { STATUSNAMN } from './status';

interface Props {
  readonly profil: Bokprofil;
  readonly momsregistrerad: boolean;
  readonly metod: Redovisningsmetod;
  readonly idag: Datum;
  readonly serie: Verifikatserie;
  /** Undefined until it has been saved once. */
  readonly avsandare: Avsandare | undefined;
  /** What the book already knows, to start the sender's form from. */
  readonly forslag: Pick<Avsandare, 'namn' | 'orgnr'>;
  readonly forsaljningar: readonly Forsaljning[];
  readonly lagen: ReadonlyMap<Uuid, Lage>;
  readonly lov: readonly Lov[];
  readonly betalkonton: readonly Betalkonto[];
  readonly onTillbaka: () => void;
  readonly onSparaAvsandare: (avsandare: Avsandare) => Promise<void>;
  readonly onUtfarda: (ny: NyForsaljning, betalkonto: Kontonummer) => Promise<Utfardande>;
  readonly onKreditera: (id: Uuid) => Promise<Utfardande>;
  /** Resolves with a sentence saying what was booked. */
  readonly onBetala: (id: Uuid, uppgifter: Betalningsuppgifter) => Promise<string>;
}

type Visar =
  | { readonly typ: 'lista' }
  | { readonly typ: 'avsandare'; readonly sedan?: 'faktura' | 'kvitto' }
  | { readonly typ: 'ny'; readonly slag: 'faktura' | 'kvitto' }
  | { readonly typ: 'dokument'; readonly id: Uuid };

/**
 * The invoices, receipts and credit notes the book hands to its customers.
 *
 * The PDF leaves the app only through the device's share sheet, on a tap
 * (hard rule 7: nothing is sent by the app itself).
 */
export function Forsaljningssida(props: Props) {
  const { avsandare, forsaljningar, lagen, serie, idag } = props;
  const [visar, setVisar] = useState<Visar>({ typ: 'lista' });
  const tillListan = () => setVisar({ typ: 'lista' });

  // A new screen starts at its top, not where the button on the last one was.
  useEffect(() => {
    globalThis.scrollTo?.(0, 0);
  }, [visar]);

  const ordnade = [...forsaljningar].sort((a, b) => (a.id < b.id ? 1 : -1));
  const dubbla = dubblaNummer(forsaljningar);
  const harSerien = forsaljningar.some((post) => post.serie === serie);
  const nasta = fakturanummer({
    serie,
    nummer: nastaFakturanummer(forsaljningar, serie, avsandare?.forstaNummer),
  });

  const ny = (slag: 'faktura' | 'kvitto') =>
    setVisar(
      avsandare === undefined ? { typ: 'avsandare', sedan: slag } : { typ: 'ny', slag },
    );

  const post =
    visar.typ === 'dokument'
      ? forsaljningar.find((kandidat) => kandidat.id === visar.id)
      : undefined;

  return (
    <section aria-label="Fakturor och kvitton">
      <Tillbaka onTillbaka={visar.typ === 'lista' ? props.onTillbaka : tillListan} />

      {visar.typ === 'lista' && (
        <>
          <h2>Fakturor och kvitton</h2>
          <p>
            <button
              type="button"
              className="knapp knapp--primar"
              data-testid="ny-faktura"
              onClick={() => ny('faktura')}
            >
              Ny faktura
            </button>
          </p>
          <p>
            <button
              type="button"
              className="knapp"
              data-testid="nytt-kvitto"
              onClick={() => ny('kvitto')}
            >
              Nytt kvitto
            </button>
          </p>

          {dubbla.length > 0 && (
            <p role="alert">
              Flera dokument har samma nummer: {dubbla.join(', ')}. Ge varje enhet en egen
              serie under Synk och den här enheten.
            </p>
          )}

          {ordnade.length === 0 ? (
            <p className="tomt">Inga fakturor eller kvitton ännu.</p>
          ) : (
            <ul className="lista" data-testid="dokumentlista">
              {ordnade.map((dokument) => {
                const lage = lagen.get(dokument.id)!;
                const forfallen =
                  lage.status === 'obetald' &&
                  dokument.forfallodag !== undefined &&
                  dokument.forfallodag < idag;
                return (
                  <li key={dokument.id}>
                    <button
                      type="button"
                      className="listrad"
                      data-testid={`dokument-${fakturanummer(dokument)}`}
                      onClick={() => setVisar({ typ: 'dokument', id: dokument.id })}
                    >
                      <span className="listrad__text">
                        <span>
                          {SLAGNAMN[dokument.slag]} {fakturanummer(dokument)}
                          {dokument.kund.namn === '' ? '' : ` · ${dokument.kund.namn}`}
                        </span>
                        <span className="listrad__sekundar">
                          {dokument.datum} ·{' '}
                          {visaBelopp(summor(dokument.rader).attBetala)} ·{' '}
                          {forfallen ? 'Förfallen' : STATUSNAMN[lage.status]}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <button
            type="button"
            className="knapp knapp--text"
            data-testid="andra-avsandare"
            onClick={() => setVisar({ typ: 'avsandare' })}
          >
            Avsändare och betaluppgifter
          </button>
        </>
      )}

      {visar.typ === 'avsandare' && (
        <Avsandarform
          start={avsandare ?? { ...TOM_AVSANDARE, ...props.forslag }}
          momsregistrerad={props.momsregistrerad}
          valjForstaNummer={!harSerien}
          onSpara={async (varden) => {
            await props.onSparaAvsandare(varden);
            if (visar.sedan !== undefined) {
              setVisar({ typ: 'ny', slag: visar.sedan });
            }
            return 'Sparat.';
          }}
        />
      )}

      {visar.typ === 'ny' && avsandare !== undefined && (
        <Dokumentform
          key={visar.slag}
          slag={visar.slag}
          nummer={nasta}
          profil={props.profil}
          momsregistrerad={props.momsregistrerad}
          metod={props.metod}
          idag={idag}
          avsandare={avsandare}
          lov={props.lov}
          betalkonton={props.betalkonton}
          kunder={tidigareKunder(forsaljningar)}
          onSkapa={async (dokument, betalkonto) => {
            const { post: skapad } = await props.onUtfarda(dokument, betalkonto);
            setVisar({ typ: 'dokument', id: skapad.id });
            return `${SLAGNAMN[skapad.slag]} ${fakturanummer(skapad)} skapades.`;
          }}
        />
      )}

      {post !== undefined && (
        <Dokumentvy
          key={post.id}
          post={post}
          lage={lagen.get(post.id)!}
          metod={props.metod}
          idag={idag}
          betalkonton={props.betalkonton}
          onBetala={(uppgifter) => props.onBetala(post.id, uppgifter)}
          onKreditera={async () => {
            const { post: kredit } = await props.onKreditera(post.id);
            setVisar({ typ: 'dokument', id: kredit.id });
            return `Kreditfaktura ${fakturanummer(kredit)} skapades.`;
          }}
        />
      )}
    </section>
  );
}
