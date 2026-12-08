import { useMemo } from 'react';

import { formatKronor } from '../../domain/belopp/ore';
import type { Uuid } from '../../domain/id/uuidv7';
import { sokIBoken, type Sokunderlag } from '../../domain/sok/sok';
import { beteckning, omslutning } from '../../domain/verifikat/verifikat';
import { VYNAMN, type Vy } from '../../ui/vy';

/** How many verifikat are shown before the rest are left to a narrower search. */
const HOGST = 50;

/**
 * Words people use for a page that its name does not contain.
 *
 * Only for pages under Mer whose name is not what someone looking for it
 * would type: nobody searches for "Filer, import och export" when they
 * want to send a SIE file to the revisor.
 */
const SOKORD: Partial<Record<Vy, readonly string[]>> = {
  filer: ['sie', 'revisor', 'arkiv'],
  sakerhetskopia: ['backup', 'kopia'],
  enhet: ['synk', 'server', 'lösenfras'],
  konton: ['konto', 'bas'],
  rapporter: ['resultat', 'balans', 'huvudbok', 'nyckeltal'],
  moms: ['momsdeklaration', 'skattekonto'],
  arsbokslut: ['bokslut'],
  nebilaga: ['deklaration', 'ink1'],
  bank: ['kontoutdrag', 'avstämning'],
  forsaljning: ['faktura', 'kvitto', 'kund'],
  foretag: ['organisationsnummer', 'namn', 'adress'],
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
  const sidtraffar = useMemo(() => {
    const ord = folda(fraga)
      .split(/\s+/)
      .filter((del) => del.length > 0);
    if (ord.length === 0) {
      return [];
    }
    return sidor.filter((vy) => {
      const text = folda([VYNAMN[vy], ...(SOKORD[vy] ?? [])].join(' '));
      return ord.every((del) => text.includes(del));
    });
  }, [fraga, sidor]);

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

function folda(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
