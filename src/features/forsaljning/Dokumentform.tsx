import { useState } from 'react';

import { ZERO } from '../../domain/belopp/ore';
import { momsForLov, type Lov } from '../../domain/beslutstrad/beslutstrad';
import type { Bokprofil } from '../../domain/bok/bokprofil';
import {
  brister,
  summor,
  type Avsandare,
  type Forsaljningsrad,
  type Kund,
  type Momssats,
} from '../../domain/faktura/faktura';
import type { Kontonummer } from '../../domain/konto/konto';
import type { Redovisningsmetod } from '../../domain/moms/redovisningsmetod';
import { addDagar, datum, type Datum } from '../../domain/tid/datum';
import type { NyForsaljning } from '../../data/forsaljning';
import { tolkaBelopp, visaBelopp } from '../bokfor/Beloppsfalt';
import { Uppgiftsstatus, useUppgift } from '../data/uppgift';

export interface Betalkonto {
  readonly konto: Kontonummer;
  readonly namn: string;
}

interface Props {
  readonly slag: 'faktura' | 'kvitto';
  readonly nummer: string;
  readonly profil: Bokprofil;
  readonly momsregistrerad: boolean;
  readonly metod: Redovisningsmetod;
  readonly idag: Datum;
  readonly avsandare: Avsandare;
  /** The answers in the booking questions that are something sold. */
  readonly lov: readonly Lov[];
  readonly betalkonton: readonly Betalkonto[];
  readonly kunder: readonly Kund[];
  readonly onSkapa: (ny: NyForsaljning, betalkonto: Kontonummer) => Promise<string>;
}

interface Radtext {
  readonly nyckel: number;
  readonly lov: string;
  readonly text: string;
  readonly antal: string;
  readonly apris: string;
  readonly sats: Momssats | undefined;
}

const SATSER: readonly Momssats[] = [25, 12, 6, 0];

const tomRad = (nyckel: number): Radtext => ({
  nyckel,
  lov: '',
  text: '',
  antal: '1',
  apris: '',
  sats: undefined,
});

function lasDatum(text: string): Datum | undefined {
  try {
    return datum(text);
  } catch {
    return undefined;
  }
}

export function Dokumentform({
  slag,
  nummer,
  profil,
  momsregistrerad,
  metod,
  idag,
  avsandare,
  lov,
  betalkonton,
  kunder,
  onSkapa,
}: Props) {
  const [kund, setKund] = useState<Kund>({
    namn: '',
    adress: '',
    orgnr: '',
    epost: '',
  });
  const [dag, setDag] = useState<string>(idag);
  const [forfallo, setForfallo] = useState<string | undefined>();
  const [leverans, setLeverans] = useState('');
  const [rader, setRader] = useState<readonly Radtext[]>([tomRad(0)]);
  const [meddelande, setMeddelande] = useState('');
  const [konto, setKonto] = useState<Kontonummer | undefined>();
  const [granskar, setGranskar] = useState(false);
  const { arbetar, besked, fel, kor } = useUppgift();

  const dokumentdag = lasDatum(dag);
  const forfallodag =
    forfallo ??
    (dokumentdag === undefined ? '' : addDagar(dokumentdag, avsandare.betalningsdagar));
  const valtKonto = konto ?? betalkonton[0]!.konto;

  function andraRad(nyckel: number, andring: Partial<Radtext>) {
    setGranskar(false);
    setRader(rader.map((rad) => (rad.nyckel === nyckel ? { ...rad, ...andring } : rad)));
  }

  /** The rate a row gets: fixed by what was sold, unless that leaves a choice. */
  function momsFor(rad: Radtext): { sats: Momssats; valbar: boolean } {
    const valt = lov.find((kandidat) => kandidat.id === rad.lov);
    if (!momsregistrerad || valt === undefined) {
      return { sats: 0, valbar: false };
    }
    const forslag = momsForLov(valt, dokumentdag ?? idag);
    // An association's answers carry no moms, as they are written for one that
    // is not registered; a registered one says the rate itself.
    const valbar = forslag.valbar || profil === 'forening';
    return { sats: valbar ? (rad.sats ?? forslag.sats) : forslag.sats, valbar };
  }

  const tolkade: (Forsaljningsrad | undefined)[] = rader.map((rad) => {
    const valt = lov.find((kandidat) => kandidat.id === rad.lov);
    const antal = tolkaBelopp(rad.antal);
    const apris = tolkaBelopp(rad.apris);
    if (valt === undefined || antal === undefined || apris === undefined) {
      return undefined;
    }
    return {
      text: rad.text.trim() === '' ? valt.namn : rad.text.trim(),
      // Hundredths, read the same way as an amount in kronor and öre.
      antal,
      apris,
      momssats: momsFor(rad).sats,
      lov: valt.id,
      konto: valt.konto,
    };
  });
  const kompletta = tolkade.every((rad) => rad !== undefined);
  const fardiga = tolkade.filter((rad) => rad !== undefined);

  const leveransdag = lasDatum(leverans);
  const forfallet = lasDatum(forfallodag);
  const ny: NyForsaljning | undefined =
    dokumentdag === undefined || !kompletta
      ? undefined
      : {
          slag,
          datum: dokumentdag,
          ...(leveransdag === undefined ? {} : { leveransdatum: leveransdag }),
          ...(slag === 'faktura' && forfallet !== undefined
            ? { forfallodag: forfallet }
            : {}),
          avsandare,
          momsregistrerad,
          kund,
          rader: fardiga,
          meddelande,
        };
  const funna = ny === undefined ? [] : brister(ny);
  const { netto, moms, attBetala } = summor(fardiga);

  const bokfors =
    slag === 'kvitto'
      ? 'Kvittot bokförs direkt, på kontot pengarna hamnade på.'
      : metod === 'faktureringsmetoden'
        ? 'Fakturan bokförs direkt som kundfordran.'
        : 'Fakturan bokförs inte nu utan när du registrerar betalningen (kontantmetoden).';

  function kundfalt(namn: keyof Kund, etikett: string, typ = 'text') {
    const id = `kund-${namn}`;
    return (
      <div className="faltgrupp">
        <label htmlFor={id}>{etikett}</label>
        <input
          id={id}
          className="falt"
          type={typ}
          autoComplete="off"
          list={namn === 'namn' ? 'tidigare-kunder' : undefined}
          value={kund[namn]}
          onChange={(handelse) => {
            setGranskar(false);
            const varde = handelse.target.value;
            // Picking an earlier customer's name brings the rest along.
            const tidigare =
              namn === 'namn'
                ? kunder.find((kandidat) => kandidat.namn === varde)
                : undefined;
            setKund(tidigare ?? { ...kund, [namn]: varde });
          }}
        />
      </div>
    );
  }

  return (
    <>
      <h2>
        {slag === 'faktura' ? 'Ny faktura' : 'Nytt kvitto'} {nummer}
      </h2>

      <h3>Kund</h3>
      {kundfalt('namn', slag === 'kvitto' ? 'Namn (valfritt upp till 4 000 kr)' : 'Namn')}
      <datalist id="tidigare-kunder">
        {kunder.map((kandidat) => (
          <option key={kandidat.namn} value={kandidat.namn} />
        ))}
      </datalist>
      <div className="faltgrupp">
        <label htmlFor="kund-adress">Adress</label>
        <textarea
          id="kund-adress"
          className="falt"
          rows={3}
          value={kund.adress}
          onChange={(handelse) => {
            setGranskar(false);
            setKund({ ...kund, adress: handelse.target.value });
          }}
        />
      </div>
      {kundfalt('epost', 'Mejladress', 'email')}
      {kundfalt('orgnr', 'Organisationsnummer (valfritt)')}

      <h3>Datum</h3>
      <div className="faltgrupp">
        <label htmlFor="dokumentdatum">
          {slag === 'faktura' ? 'Fakturadatum' : 'Betalningsdag'}
        </label>
        <input
          id="dokumentdatum"
          className="falt"
          type="date"
          max={idag}
          value={dag}
          onChange={(handelse) => {
            setGranskar(false);
            setDag(handelse.target.value);
          }}
        />
      </div>
      {slag === 'faktura' && (
        <div className="faltgrupp">
          <label htmlFor="forfallodag">Förfallodag</label>
          <input
            id="forfallodag"
            className="falt"
            type="date"
            min={dag}
            value={forfallodag}
            onChange={(handelse) => {
              setGranskar(false);
              setForfallo(handelse.target.value);
            }}
          />
        </div>
      )}
      <div className="faltgrupp">
        <label htmlFor="leveransdatum">Leveransdag, om den är en annan (valfritt)</label>
        <input
          id="leveransdatum"
          className="falt"
          type="date"
          value={leverans}
          onChange={(handelse) => {
            setGranskar(false);
            setLeverans(handelse.target.value);
          }}
        />
      </div>

      <h3>Rader</h3>
      {rader.map((rad, index) => {
        const { sats, valbar } = momsFor(rad);
        const id = `rad-${index}`;
        return (
          <div className="kort" key={rad.nyckel} data-testid={id}>
            <div className="faltgrupp">
              <label htmlFor={`${id}-lov`}>Vad har sålts?</label>
              <select
                id={`${id}-lov`}
                className="falt"
                value={rad.lov}
                onChange={(handelse) =>
                  andraRad(rad.nyckel, { lov: handelse.target.value, sats: undefined })
                }
              >
                <option value="">Välj …</option>
                {lov.map((kandidat) => (
                  <option key={kandidat.id} value={kandidat.id}>
                    {kandidat.namn}
                  </option>
                ))}
              </select>
            </div>
            <div className="faltgrupp">
              <label htmlFor={`${id}-text`}>Beskrivning på dokumentet</label>
              <input
                id={`${id}-text`}
                className="falt"
                value={rad.text}
                placeholder={lov.find((kandidat) => kandidat.id === rad.lov)?.namn}
                onChange={(handelse) =>
                  andraRad(rad.nyckel, { text: handelse.target.value })
                }
              />
            </div>
            <div className="faltgrupp">
              <label htmlFor={`${id}-antal`}>Antal</label>
              <input
                id={`${id}-antal`}
                className="falt"
                inputMode="decimal"
                value={rad.antal}
                onChange={(handelse) =>
                  andraRad(rad.nyckel, { antal: handelse.target.value })
                }
              />
            </div>
            <div className="faltgrupp">
              <label htmlFor={`${id}-apris`}>
                {momsregistrerad ? 'Pris per styck, utan moms' : 'Pris per styck'}
              </label>
              <input
                id={`${id}-apris`}
                className="falt falt--belopp"
                inputMode="decimal"
                placeholder="0,00"
                value={rad.apris}
                onChange={(handelse) =>
                  andraRad(rad.nyckel, { apris: handelse.target.value })
                }
              />
            </div>
            {momsregistrerad && (
              <div className="faltgrupp">
                <label htmlFor={`${id}-moms`}>Moms</label>
                <select
                  id={`${id}-moms`}
                  className="falt"
                  disabled={!valbar}
                  value={sats}
                  onChange={(handelse) =>
                    andraRad(rad.nyckel, {
                      sats: Number(handelse.target.value) as Momssats,
                    })
                  }
                >
                  {SATSER.map((kandidat) => (
                    <option key={kandidat} value={kandidat}>
                      {kandidat} %
                    </option>
                  ))}
                </select>
              </div>
            )}
            {rader.length > 1 && (
              <button
                type="button"
                className="knapp knapp--text"
                onClick={() => {
                  setGranskar(false);
                  setRader(rader.filter((kandidat) => kandidat.nyckel !== rad.nyckel));
                }}
              >
                Ta bort raden
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="knapp knapp--text"
        onClick={() => {
          setGranskar(false);
          setRader([...rader, tomRad(Math.max(...rader.map((rad) => rad.nyckel)) + 1)]);
        }}
      >
        Lägg till rad
      </button>

      <div className="faltgrupp">
        <label htmlFor="meddelande">Meddelande till kunden (valfritt)</label>
        <textarea
          id="meddelande"
          className="falt"
          rows={2}
          value={meddelande}
          onChange={(handelse) => {
            setGranskar(false);
            setMeddelande(handelse.target.value);
          }}
        />
      </div>

      {slag === 'kvitto' && (
        <div className="faltgrupp">
          <label htmlFor="hamnade">Pengarna hamnade på</label>
          <div className="segment" id="hamnade">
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

      {attBetala !== ZERO && (
        <p data-testid="dokumentsumma">
          {momsregistrerad && (
            <>
              {visaBelopp(netto)} utan moms, moms {visaBelopp(moms)}.{' '}
            </>
          )}
          <strong>Summa {visaBelopp(attBetala)}</strong>
        </p>
      )}
      <p className="hjalptext">{bokfors}</p>

      {funna.length > 0 && (
        <ul className="hjalptext" data-testid="brister">
          {funna.map((brist) => (
            <li key={brist}>{brist}</li>
          ))}
        </ul>
      )}

      {!granskar ? (
        <button
          type="button"
          className="knapp knapp--primar"
          data-testid="granska-dokument"
          disabled={ny === undefined || funna.length > 0}
          onClick={() => setGranskar(true)}
        >
          {slag === 'faktura' ? 'Skapa fakturan' : 'Skapa kvittot'}
        </button>
      ) : (
        <div className="kort" role="group" aria-label="Bekräfta">
          <p>
            <strong>
              Skapa {slag === 'faktura' ? 'fakturan' : 'kvittot'} {nummer} på{' '}
              {visaBelopp(attBetala)}
              {kund.namn.trim() === '' ? '' : ` till ${kund.namn.trim()}`}?
            </strong>{' '}
            Den kan inte ändras efteråt, bara krediteras.
          </p>
          <button
            type="button"
            className="knapp knapp--primar"
            data-testid="skapa-dokument"
            disabled={arbetar || ny === undefined || funna.length > 0}
            onClick={() => void kor(() => onSkapa(ny!, valtKonto))}
          >
            Ja, skapa
          </button>
          <button
            type="button"
            className="knapp knapp--text"
            onClick={() => setGranskar(false)}
          >
            Ändra
          </button>
        </div>
      )}
      <Uppgiftsstatus arbetar={arbetar} besked={besked} fel={fel} />
    </>
  );
}
