import { useEffect, useState } from 'react';

import {
  fakturanummer,
  radnetto,
  SLAGNAMN,
  summor,
  type Forsaljning,
} from '../../domain/faktura/faktura';
import {
  fakturafilnamn,
  formatAntal,
  skrivFakturaPdf,
} from '../../domain/faktura/fakturaPdf';
import type { Lage } from '../../domain/faktura/status';
import type { Kontonummer } from '../../domain/konto/konto';
import type { Redovisningsmetod } from '../../domain/moms/redovisningsmetod';
import { datum, delar, type Datum } from '../../domain/tid/datum';
import { beteckning } from '../../domain/verifikat/verifikat';
import { delaEllerSpara } from '../../platform/fil';
import { Bekraftaknapp } from '../../ui/Bekraftaknapp';
import { visaBelopp } from '../bokfor/Beloppsfalt';
import { Uppgiftsstatus, useUppgift } from '../data/uppgift';
import type { Betalkonto } from './Dokumentform';
import { STATUSNAMN } from './status';

export interface Betalningsuppgifter {
  readonly datum: Datum;
  readonly betalkonto: Kontonummer;
  readonly togsUppSomFordran: boolean;
}

interface Props {
  readonly post: Forsaljning;
  readonly lage: Lage;
  readonly metod: Redovisningsmetod;
  readonly idag: Datum;
  readonly betalkonton: readonly Betalkonto[];
  readonly onBetala: (uppgifter: Betalningsuppgifter) => Promise<string>;
  readonly onKreditera: () => Promise<string>;
}

/** One document: sending it, saying it is paid, and taking it back. */
export function Dokumentvy({
  post,
  lage,
  metod,
  idag,
  betalkonton,
  onBetala,
  onKreditera,
}: Props) {
  const { arbetar, besked, fel, kor } = useUppgift();
  const [dag, setDag] = useState<string>(idag);
  const [konto, setKonto] = useState<Kontonummer | undefined>();
  const [fordran, setFordran] = useState(false);

  // The day it was paid, which makes the copy the customer's receipt.
  const betald = post.slag === 'faktura' ? lage.betaldag : undefined;

  /*
   * The file is written before it is asked for. A phone only opens the share
   * sheet straight from a tap, and writing the PDF in between loses that.
   */
  const [pdf, setPdf] = useState<{ data: Uint8Array; betald: Datum | undefined }>();
  const [pdffel, setPdffel] = useState<string | undefined>();
  useEffect(() => {
    let avbruten = false;
    skrivFakturaPdf(post, betald).then(
      (data) => {
        if (!avbruten) setPdf({ data, betald });
      },
      (orsak: unknown) => {
        if (!avbruten) setPdffel(orsak instanceof Error ? orsak.message : String(orsak));
      },
    );
    return () => {
      avbruten = true;
    };
  }, [post, betald]);
  const klar = pdf !== undefined && pdf.betald === betald;

  const { grupper, attBetala } = summor(post.rader);
  const valtKonto = konto ?? betalkonton[0]!.konto;
  const aterbetalning = lage.status === 'att_aterbetala';
  const kanBetalas =
    lage.status === 'obetald' || aterbetalning || lage.status === 'att_bokfora';
  // Over a year end with kontantmetoden the bokslut may have taken it up.
  const overArsskiftet =
    lage.status === 'obetald' &&
    lage.fordran === undefined &&
    metod === 'kontantmetoden' &&
    dag.slice(0, 4) > String(delar(post.datum).ar);
  const kanKrediteras = post.slag !== 'kreditfaktura' && lage.kreditnota === undefined;

  return (
    <>
      <h2>
        {SLAGNAMN[post.slag]} {fakturanummer(post)}
      </h2>
      <p data-testid="dokumentstatus">
        {STATUSNAMN[lage.status]}
        {lage.kreditnota === undefined
          ? ''
          : ` · krediterad med ${fakturanummer(lage.kreditnota)}`}
        {post.krediterarNummer === undefined
          ? ''
          : ` · krediterar ${post.krediterarNummer}`}
      </p>
      <div className="kort">
        <p>
          {post.datum}
          {post.forfallodag === undefined ? '' : ` · förfaller ${post.forfallodag}`}
        </p>
        {post.kund.namn !== '' && <p>{post.kund.namn}</p>}
        <ul>
          {post.rader.map((rad, index) => (
            <li key={index}>
              {rad.text}: {formatAntal(rad.antal)} × {visaBelopp(rad.apris)} ={' '}
              {visaBelopp(radnetto(rad))}
            </li>
          ))}
        </ul>
        {post.momsregistrerad &&
          grupper.map((grupp) => (
            <p key={grupp.sats}>
              Moms {grupp.sats} %: {visaBelopp(grupp.moms)}
            </p>
          ))}
        <p>
          <strong>Summa {visaBelopp(attBetala)}</strong>
        </p>
        {lage.verifikat.length > 0 && (
          <p className="hjalptext">
            Bokförd som {lage.verifikat.map(beteckning).join(', ')}.
          </p>
        )}
      </div>

      <button
        type="button"
        className="knapp knapp--primar"
        data-testid="skicka-dokument"
        disabled={!klar}
        onClick={() => {
          const namn = fakturafilnamn(post);
          void delaEllerSpara(namn, pdf!.data, 'application/pdf').then((utfall) =>
            kor(async () =>
              utfall === 'delad'
                ? 'PDF:en lämnades till delningsmenyn.'
                : `PDF:en sparades som ${namn}. Bifoga den i ett mejl.`,
            ),
          );
        }}
      >
        {betald === undefined ? 'Skicka som PDF' : 'Skicka kvitto på betalningen'}
      </button>
      {post.kund.epost !== '' && (
        <button
          type="button"
          className="knapp knapp--text"
          data-testid="kopiera-epost"
          onClick={() =>
            void kor(async () => {
              await navigator.clipboard.writeText(post.kund.epost);
              return `${post.kund.epost} kopierades. Klistra in den som mottagare.`;
            })
          }
        >
          Kopiera {post.kund.epost}
        </button>
      )}
      <p className="hjalptext">
        Välj Mail i delningsmenyn, så ligger PDF:en bifogad. Mottagaren fyller du i där.
      </p>
      {pdffel !== undefined && <p role="alert">PDF:en kunde inte skrivas: {pdffel}</p>}

      {kanBetalas && (
        <div className="kort">
          <h3>
            {aterbetalning
              ? 'Registrera återbetalningen'
              : lage.status === 'att_bokfora'
                ? 'Bokför kreditfakturan'
                : 'Registrera betalningen'}
          </h3>
          <div className="faltgrupp">
            <label htmlFor="betaldag">Datum</label>
            <input
              id="betaldag"
              className="falt"
              type="date"
              max={idag}
              value={dag}
              onChange={(handelse) => setDag(handelse.target.value)}
            />
          </div>
          {lage.status !== 'att_bokfora' && (
            <div className="faltgrupp">
              <label htmlFor="betalkonto">
                {aterbetalning ? 'Betalat från' : 'Insatt på'}
              </label>
              <div className="segment" id="betalkonto">
                {betalkonton.map((kandidat) => (
                  <button
                    key={kandidat.konto}
                    type="button"
                    aria-pressed={valtKonto === kandidat.konto}
                    onClick={() => setKonto(kandidat.konto)}
                  >
                    {kandidat.namn}
                  </button>
                ))}
              </div>
            </div>
          )}
          {overArsskiftet && (
            <label className="kryssruta">
              <input
                type="checkbox"
                checked={fordran}
                onChange={(handelse) => setFordran(handelse.target.checked)}
              />{' '}
              Fakturan togs upp som kundfordran i bokslutet
            </label>
          )}
          <p className="hjalptext">
            Har du redan bokfört pengarna under Bokför ska du inte göra det en gång till
            här.
          </p>
          <button
            type="button"
            className="knapp knapp--primar"
            data-testid="bokfor-dokumentbetalning"
            disabled={arbetar || dag === ''}
            onClick={() =>
              void kor(() =>
                onBetala({
                  datum: datum(dag),
                  betalkonto: valtKonto,
                  togsUppSomFordran: overArsskiftet && fordran,
                }),
              )
            }
          >
            Bokför
          </button>
        </div>
      )}

      {kanKrediteras && (
        <Bekraftaknapp
          testId="kreditera"
          fraga={`Skapa en kreditfaktura på hela ${fakturanummer(post)}, daterad idag? Det går inte att ångra.`}
          jaText="Ja, kreditera"
          disabled={arbetar}
          onBekrafta={() => void kor(onKreditera)}
        >
          Kreditera
        </Bekraftaknapp>
      )}
      <Uppgiftsstatus arbetar={arbetar} besked={besked} fel={fel} />
    </>
  );
}
