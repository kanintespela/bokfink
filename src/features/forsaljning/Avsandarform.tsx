import { useState } from 'react';

import type { Avsandare } from '../../domain/faktura/faktura';
import { Uppgiftsstatus, useUppgift } from '../data/uppgift';

interface Props {
  readonly start: Avsandare;
  readonly momsregistrerad: boolean;
  /** Only before the series has a document does its first number matter. */
  readonly valjForstaNummer: boolean;
  readonly onSpara: (avsandare: Avsandare) => Promise<string>;
}

type Textfalt = {
  [N in keyof Avsandare]: Avsandare[N] extends string ? N : never;
}[keyof Avsandare];

/** What the seller prints about itself, filled in once. */
export function Avsandarform({
  start,
  momsregistrerad,
  valjForstaNummer,
  onSpara,
}: Props) {
  const [varden, setVarden] = useState(start);
  const [dagar, setDagar] = useState(String(start.betalningsdagar));
  const [forsta, setForsta] = useState(String(start.forstaNummer));
  const { arbetar, besked, fel, kor } = useUppgift();

  const dagtal = /^\d{1,3}$/.test(dagar) ? Number(dagar) : undefined;
  const forstatal = /^[1-9]\d{0,8}$/.test(forsta) ? Number(forsta) : undefined;

  function falt(
    namn: Textfalt,
    etikett: string,
    extra: { typ?: string; placeholder?: string; rader?: number } = {},
  ) {
    const id = `avsandare-${namn}`;
    const gemensamt = {
      id,
      className: 'falt',
      value: varden[namn],
      placeholder: extra.placeholder,
      onChange: (handelse: { target: { value: string } }) =>
        setVarden({ ...varden, [namn]: handelse.target.value }),
    };
    return (
      <div className="faltgrupp">
        <label htmlFor={id}>{etikett}</label>
        {extra.rader === undefined ? (
          <input {...gemensamt} type={extra.typ ?? 'text'} />
        ) : (
          <textarea {...gemensamt} rows={extra.rader} />
        )}
      </div>
    );
  }

  return (
    <>
      <h2>Avsändare och betaluppgifter</h2>
      <p className="hjalptext">
        Står på varje faktura och kvitto du skapar härifrån. Ändrar du något gäller det
        nya dokument; de som redan finns ändras inte.
      </p>

      {falt('namn', 'Namn')}
      {falt('adress', 'Adress', { rader: 3 })}
      {falt('orgnr', 'Organisations- eller personnummer')}
      {momsregistrerad &&
        falt('momsnummer', 'Momsregistreringsnummer', { placeholder: 'SE…01' })}
      {falt('epost', 'Mejladress', { typ: 'email' })}
      {falt('telefon', 'Telefon', { typ: 'tel' })}

      <label className="kryssruta">
        <input
          type="checkbox"
          checked={varden.fskatt}
          onChange={(handelse) =>
            setVarden({ ...varden, fskatt: handelse.target.checked })
          }
        />{' '}
        Skriv ”Godkänd för F-skatt”
      </label>

      <h3>Betalning</h3>
      <p className="hjalptext">Fyll i de sätt kunden kan betala på.</p>
      {falt('bankgiro', 'Bankgiro')}
      {falt('plusgiro', 'Plusgiro')}
      {falt('bankkonto', 'Bankkonto med clearingnummer')}
      {falt('swish', 'Swishnummer')}

      <div className="faltgrupp">
        <label htmlFor="avsandare-dagar">Betalningstid i dagar</label>
        <input
          id="avsandare-dagar"
          className="falt"
          inputMode="numeric"
          value={dagar}
          onChange={(handelse) => setDagar(handelse.target.value)}
        />
      </div>

      {falt(
        'undantagstext',
        momsregistrerad ? 'Text på rader utan moms' : 'Text om varför ingen moms tas ut',
        { rader: 2 },
      )}
      <p className="hjalptext">
        Fakturan ska säga att försäljningen är undantagen från moms. Är du momsbefriad för
        att omsättningen är liten hänvisar Skatteverket till 18 kap. 4 §
        mervärdesskattelagen.
      </p>

      {valjForstaNummer && (
        <div className="faltgrupp">
          <label htmlFor="avsandare-forsta">Första löpnumret</label>
          <input
            id="avsandare-forsta"
            className="falt"
            inputMode="numeric"
            value={forsta}
            onChange={(handelse) => setForsta(handelse.target.value)}
          />
          <p className="hjalptext">
            Har du skickat fakturor tidigare kan du fortsätta där du slutade.
          </p>
        </div>
      )}

      <button
        type="button"
        className="knapp knapp--primar"
        data-testid="spara-avsandare"
        disabled={arbetar || dagtal === undefined || forstatal === undefined}
        onClick={() =>
          void kor(() =>
            onSpara({
              ...varden,
              betalningsdagar: dagtal!,
              forstaNummer: forstatal!,
            }),
          )
        }
      >
        Spara
      </button>
      <Uppgiftsstatus arbetar={arbetar} besked={besked} fel={fel} />
    </>
  );
}
