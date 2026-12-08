import { useMemo } from 'react';

import { formatKronor } from '../../domain/belopp/ore';
import type { Uuid } from '../../domain/id/uuidv7';
import { matcharOrd } from '../../domain/sok/ordmatchning';
import { sokIBoken, type Sokunderlag } from '../../domain/sok/sok';
import { beteckning, omslutning } from '../../domain/verifikat/verifikat';
import { VYNAMN, type Vy } from '../../ui/vy';

/** How many verifikat are shown before the rest are left to a narrower search. */
const HOGST = 50;

/**
 * What each page under Mer is about, in the words someone looking for it
 * would type.
 *
 * The page names say what a page is; these say what is done there and what
 * it shows - "resultaträkning" is on Rapporter, "inventarier" under
 * Anläggningar, and nobody searches for "Filer, import och export" when they
 * want a SIE file for the revisor. Inflected forms need not be listed: the
 * matching forgives endings (src/domain/sok/ordmatchning.ts).
 */
const SOKORD: Record<Vy, readonly string[]> = {
  attgora: [],
  kvitton: [],
  bokfor: [],
  verifikat: [],
  mer: [],
  frikontering: [],
  forsaljning: [
    'faktura',
    'fakturera',
    'kvitto',
    'kreditnota',
    'kund',
    'sälja',
    'försäljning',
  ],
  moms: [
    'momsdeklaration',
    'momsrapport',
    'deklarera',
    'skattekonto',
    'skatteverket',
    'ingående',
    'utgående',
  ],
  fakturor: [
    'leverantörsfaktura',
    'kundfaktura',
    'obetald',
    'förfallodag',
    'betala',
    'reskontra',
  ],
  rapporter: [
    'rapport',
    'resultaträkning',
    'balansräkning',
    'resultat',
    'balans',
    'huvudbok',
    'nyckeltal',
    'diagram',
    'budget',
    'pdf',
    'skriva ut',
    'utskrift',
  ],
  bank: ['bank', 'kontoutdrag', 'avstämning', 'stämma av', 'csv'],
  utland: ['utlandet', 'eu', 'import', 'byggtjänst', 'underentreprenör'],
  representation: ['lunch', 'middag', 'fika', 'gåva', 'kundmöte'],
  periodisering: ['bokslut', 'upplupen', 'förutbetald', 'periodisera', 'årsskifte'],
  fordelning: ['projekt', 'fördela', 'kostnad'],
  egetkapital: ['uttag', 'insättning', 'årets resultat', 'bokslut'],
  arsbokslut: ['bokslut', 'årsbokslut', 'årsskifte', 'avsluta året', 'stänga året'],
  nebilaga: ['deklaration', 'deklarera', 'inkomstdeklaration', 'ink1', 'sru', 'skatt'],
  anlaggning: [
    'inventarier',
    'maskin',
    'avskrivning',
    'anläggningstillgång',
    'prisbasbelopp',
    'fastighet',
    'byggnad',
  ],
  lager: ['inventering', 'varulager', 'djur', 'lagervärde'],
  projekt: ['bidrag', 'projektredovisning'],
  foretag: [
    'organisationsnummer',
    'adress',
    'namn',
    'bransch',
    'momsregistrerad',
    'firma',
    'förening',
    'styrelse',
  ],
  rakenskapsar: ['år', 'nytt år', 'brutet', 'checklista', 'låsa', 'stänga'],
  konton: ['konto', 'kontonummer', 'bas'],
  sakerhetskopia: ['backup', 'säkerhetskopiering', 'kopia', 'återställa', 'icloud'],
  enhet: ['synk', 'synkning', 'server', 'lösenfras', 'logga in', 'telefon', 'dator'],
  filer: [
    'sie',
    'import',
    'export',
    'arkiv',
    'arkivpaket',
    'revisor',
    'zip',
    'excel',
    'csv',
  ],
  bocker: ['bok', 'byta bok', 'ny bok', 'förening'],
};

interface Props {
  readonly fraga: string;
  readonly onFraga: (fraga: string) => void;
  readonly underlag: Sokunderlag;
  /** The pages under Mer that this book has, which the search can open. */
  readonly sidor: readonly Vy[];
  readonly onValj: (vy: Vy) => void;
  readonly onVisaVerifikat: (id: Uuid) => void;
}

/**
 * One search over the whole book, at the top of Mer.
 *
 * Mer is where people go when what they want is not on the bottom bar, so
 * it is where they look for a search too. It finds pages as well as
 * bookings: "moms" should open Moms, not list every verifikat on 2650.
 */
export function Boksok({
  fraga,
  onFraga,
  underlag,
  sidor,
  onValj,
  onVisaVerifikat,
}: Props) {
  const resultat = useMemo(() => sokIBoken(fraga, underlag), [fraga, underlag]);
  const sidtraffar = useMemo(
    () =>
      fraga.trim().length === 0
        ? []
        : sidor.filter((vy) => matcharOrd(fraga, [VYNAMN[vy], ...SOKORD[vy]].join(' '))),
    [fraga, sidor],
  );

  const soker = fraga.trim().length > 0;
  const inget =
    sidtraffar.length === 0 &&
    resultat.verifikat.length === 0 &&
    resultat.utkast.length === 0 &&
    resultat.kvitton.length === 0;

  return (
    <div>
      <div className="faltgrupp">
        <label htmlFor="boksok">Sök i boken</label>
        <input
          id="boksok"
          className="falt"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Leverantör, belopp, konto eller A12"
          value={fraga}
          onChange={(handelse) => onFraga(handelse.target.value)}
        />
      </div>

      {soker && (
        <div data-testid="boksok-resultat" aria-live="polite">
          {inget && <p className="tomt">Inget i boken matchar ”{fraga.trim()}”.</p>}

          {sidtraffar.length > 0 && (
            <>
              <h3>Sidor</h3>
              <ul className="lista">
                {sidtraffar.map((vy) => (
                  <li key={vy}>
                    <button type="button" className="listrad" onClick={() => onValj(vy)}>
                      {VYNAMN[vy]}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {resultat.verifikat.length > 0 && (
            <>
              <h3>
                Verifikat
                {resultat.verifikat.length > HOGST &&
                  ` (de ${HOGST} senaste av ${resultat.verifikat.length})`}
              </h3>
              <ul className="lista">
                {resultat.verifikat.slice(0, HOGST).map((post) => (
                  <li key={post.id}>
                    <button
                      type="button"
                      className="listrad"
                      onClick={() => onVisaVerifikat(post.id)}
                    >
                      <span className="listrad__text">
                        <span>{beteckning(post)}</span>
                        <span className="listrad__sekundar">
                          {post.datum}
                          {post.beskrivning.length > 0 && ` · ${post.beskrivning}`}
                        </span>
                      </span>
                      <span className="belopp">{formatKronor(omslutning(post))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {resultat.utkast.length > 0 && (
            <>
              <h3>Utkast som väntar</h3>
              <ul className="lista">
                {resultat.utkast.map((post) => (
                  <li key={post.id}>
                    <button
                      type="button"
                      className="listrad"
                      onClick={() => onValj('kvitton')}
                    >
                      <span className="listrad__text">
                        <span>{post.beskrivning || 'Utkast'}</span>
                        <span className="listrad__sekundar">{post.datum}</span>
                      </span>
                      <span className="belopp">{formatKronor(omslutning(post))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {resultat.kvitton.length > 0 && (
            <>
              <h3>Kvitton som väntar</h3>
              <ul className="lista">
                {resultat.kvitton.map((post) => (
                  <li key={post.id}>
                    <button
                      type="button"
                      className="listrad"
                      onClick={() => onValj('kvitton')}
                    >
                      <span className="listrad__text">
                        <span>{post.filnamn}</span>
                        <span className="listrad__sekundar">
                          Sparat {post.tillagd.slice(0, 10)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
