import { useState } from 'react';

import { formatKronor } from '../../domain/belopp/ore';
import type { VantandeMomsdeklaration } from '../../domain/moms/deklarationsdag';
import type { VantandeFaktura } from '../../domain/underlag/forfallodag';
import { tolkaKvitto } from '../../domain/underlag/kvittotolkning';
import type { Datum } from '../../domain/tid/datum';
import {
  beteckning,
  omslutning,
  type BokfortVerifikat,
} from '../../domain/verifikat/verifikat';
import type { Verifikatpost } from '../../data/bokforing';
import type { Rakenskapsar } from '../../domain/rakenskapsar/rakenskapsar';
import type { PersistenceState } from '../../platform/storage';
import { Lagesbild } from './Lagesbild';

/**
 * How many days a backup may age before the warning shows.
 *
 * Not a legal rule, just a UX judgement call: the backup is manual (Etapp 5
 * has not built an automatic one yet), so the warning has to fire before the
 * gap gets so wide that a lost device would cost real bookkeeping, without
 * nagging after every single day that passes.
 */
const GAMMAL_BACKUP_GRANS = 30;

interface Props {
  readonly idag: Datum;
  /** The last few booked, by when they were booked rather than their number. */
  readonly senaste: readonly Verifikatpost[];
  /** The year's figures are worked out from these. */
  readonly verifikat: readonly BokfortVerifikat[];
  readonly rakenskapsar: readonly Rakenskapsar[];
  /** The example book: nothing in it is worth a backup or a promise to keep. */
  readonly exempel: boolean;
  readonly utkast: number;
  /** Receipts photographed but not booked yet. */
  readonly kvitton: number;
  /** Undefined when no backup has ever been taken on this device. */
  readonly dagarSedanBackup: number | undefined;
  /** Ended quarters not yet locked as declared, oldest first. */
  readonly momsdeklarationer: readonly VantandeMomsdeklaration[];
  /** False for a book with no moms, which then shows no moms figure. */
  readonly visaMoms: boolean;
  /** Waiting invoices with a due date, the one due first at the top. */
  readonly fakturor: readonly VantandeFaktura[];
  /** Purchases booked as assets this year that are not in the register. */
  readonly anlaggningskop: number;
  /** The book's own invoices that no payment has been booked for. */
  readonly kundfakturor: { readonly obetalda: number; readonly forfallna: number };
  readonly onKundfakturor: () => void;
  readonly onAnlaggningar: () => void;
  /**
   * Saves or shares a backup and records it - right where the warning is.
   * Encrypted with a passphrase, or in plain text without one: the owner
   * decides where the copy goes, and so whether it needs a lock.
   */
  readonly onSnabbBackup: (losenfras?: string) => Promise<string>;
  /**
   * Whether the browser has promised to keep the data on this device.
   * Undefined until it has been asked, so no warning flashes up on start.
   */
  readonly lagring: PersistenceState | undefined;
  /** Asks the browser to keep the data, and says what it answered. */
  readonly onBeLagring: () => Promise<PersistenceState>;
  readonly onMoms: () => void;
  readonly onKvitton: () => void;
  readonly onUtkast: () => void;
  readonly onVisaVerifikat: () => void;
  readonly onRapporter: () => void;
}

/**
 * The start view: what needs doing, and nothing else to choose between.
 *
 * Deliberately not the entry form. Opening straight into a list of templates
 * assumes the answer is always "book something", and most times the app is
 * opened the question is really "is there anything I have missed?". Booking
 * is a tab away. The registers, the year-end and the settings used to be
 * listed here too, under the to-do list; they live under Mer now, so this
 * view stays short enough to answer its question at a glance.
 */
export function AttGoraSida({
  idag,
  senaste,
  verifikat,
  rakenskapsar,
  exempel,
  utkast,
  kvitton,
  dagarSedanBackup,
  momsdeklarationer,
  visaMoms,
  fakturor,
  anlaggningskop,
  kundfakturor,
  onKundfakturor,
  onAnlaggningar,
  onSnabbBackup,
  lagring,
  onBeLagring,
  onMoms,
  onKvitton,
  onUtkast,
  onVisaVerifikat,
  onRapporter,
}: Props) {
  /*
   * Not for a book nobody has booked in: a lost device costs it nothing, and a
   * first screen that opens on a form for a passphrase says "this is hard"
   * before the app has shown what it does.
   */
  const backupGammal =
    !exempel &&
    verifikat.length > 0 &&
    (dagarSedanBackup === undefined || dagarSedanBackup > GAMMAL_BACKUP_GRANS);

  const [backupLosenfras, setBackupLosenfras] = useState('');
  // Typed twice: a passphrase that cannot be recovered must not hide a typo.
  const [backupUpprepad, setBackupUpprepad] = useState('');
  const [backupArbetar, setBackupArbetar] = useState(false);
  const [backupBesked, setBackupBesked] = useState<string | undefined>();
  const [backupFel, setBackupFel] = useState<string | undefined>();

  async function taSnabbBackup(krypterad: boolean) {
    setBackupArbetar(true);
    setBackupBesked(undefined);
    setBackupFel(undefined);
    try {
      setBackupBesked(await onSnabbBackup(krypterad ? backupLosenfras : undefined));
      setBackupLosenfras('');
      setBackupUpprepad('');
    } catch (orsak) {
      // Hard rule 11: shown, not swallowed.
      setBackupFel(orsak instanceof Error ? orsak.message : String(orsak));
    } finally {
      setBackupArbetar(false);
    }
  }

  return (
    <section aria-label="Att göra">
      <p>{idag}</p>

      <h2>Att göra</h2>

      {/*
       * One card for everything waiting in the Kvitton tab. Drafts first in
       * the wording, since they are the ones already worked out and only
       * waiting for a look.
       */}
      {utkast + kvitton > 0 && (
        <button
          type="button"
          className="kort listrad"
          data-testid="att-bokfora-vantar"
          onClick={utkast > 0 ? onUtkast : onKvitton}
        >
          <span className="listrad__text">
            <strong>
              {[
                utkast === 0
                  ? undefined
                  : utkast === 1
                    ? 'Ett utkast'
                    : `${utkast} utkast`,
                kvitton === 0
                  ? undefined
                  : kvitton === 1
                    ? 'ett kvitto'
                    : `${kvitton} kvitton`,
              ]
                .filter((del) => del !== undefined)
                .join(' och ')
                .replace(/^./, (forsta) => forsta.toUpperCase())}{' '}
              väntar på att bokföras.
            </strong>
          </span>
        </button>
      )}

      {/*
       * Stays mounted through a successful save even after backupGammal has
       * flipped to false, so the confirmation has somewhere to appear - a
       * card that vanished the instant the backup succeeded would hide the
       * one message that proves the tap worked.
       */}
      {momsdeklarationer[0] !== undefined && (
        <Momskort vantande={momsdeklarationer} onMoms={onMoms} />
      )}

      {fakturor[0] !== undefined && (
        <Fakturakort idag={idag} vantande={fakturor} onKvitton={onKvitton} />
      )}

      {kundfakturor.obetalda > 0 && (
        <button
          type="button"
          className="kort listrad"
          data-testid="kundfakturor-vantar"
          onClick={onKundfakturor}
        >
          <span className="listrad__text">
            <strong>
              {kundfakturor.obetalda === 1
                ? 'En faktura till en kund är obetald'
                : `${kundfakturor.obetalda} fakturor till kunder är obetalda`}
            </strong>
            {kundfakturor.forfallna > 0 && (
              <span className="listrad__sekundar">
                {kundfakturor.forfallna === 1
                  ? 'En har förfallit.'
                  : `${kundfakturor.forfallna} har förfallit.`}
              </span>
            )}
          </span>
        </button>
      )}

      {anlaggningskop > 0 && (
        <button
          type="button"
          className="kort listrad"
          data-testid="anlaggningskop-vantar"
          onClick={onAnlaggningar}
        >
          <span className="listrad__text">
            <strong>
              {anlaggningskop === 1
                ? 'Ett köp ska in i anläggningsregistret'
                : `${anlaggningskop} köp ska in i anläggningsregistret`}
            </strong>
            <span className="listrad__sekundar">
              Bokfört som anläggningstillgång, men saknas i registret som avskrivningarna
              räknas på.
            </span>
          </span>
        </button>
      )}

      {/*
       * Only once there is something to lose: a book nobody has booked in has
       * nothing a lost device would cost.
       */}
      {!exempel &&
        senaste.length > 0 &&
        lagring !== undefined &&
        lagring !== 'persisted' && (
          <Lagringskort lagring={lagring} onBeLagring={onBeLagring} />
        )}

      {(backupGammal || backupBesked !== undefined) && (
        <div className="kort" data-testid="backup-gammal">
          {backupBesked === undefined ? (
            <>
              <strong>
                {dagarSedanBackup === undefined
                  ? 'Ingen säkerhetskopia är tagen än.'
                  : `Senaste säkerhetskopian är ${dagarSedanBackup} dagar gammal.`}
              </strong>

              <p className="hjalptext">
                Bokföringen finns bara på den här enheten. Går telefonen sönder, tappas
                bort eller rensas webbläsarens data är den borta. En säkerhetskopia är en
                fil som du själv sparar, till exempel i molnet eller mejlad till dig
                själv. Välj en lösenfras du kommer ihåg: utan den går kopian inte att
                öppna.
              </p>

              <div className="faltgrupp">
                <label htmlFor="attgora-backup-losenfras">
                  Lösenfras för säkerhetskopian
                </label>
                <input
                  id="attgora-backup-losenfras"
                  className="falt"
                  type="password"
                  autoComplete="off"
                  value={backupLosenfras}
                  onChange={(handelse) => setBackupLosenfras(handelse.target.value)}
                />
              </div>

              <div className="faltgrupp">
                <label htmlFor="attgora-backup-upprepad">Upprepa lösenfrasen</label>
                <input
                  id="attgora-backup-upprepad"
                  className="falt"
                  type="password"
                  autoComplete="off"
                  value={backupUpprepad}
                  aria-invalid={
                    backupUpprepad !== '' && backupUpprepad !== backupLosenfras
                  }
                  onChange={(handelse) => setBackupUpprepad(handelse.target.value)}
                />
                {backupUpprepad !== '' && backupUpprepad !== backupLosenfras && (
                  <p role="alert" data-testid="losenfras-olika">
                    De två lösenfraserna är inte likadana.
                  </p>
                )}
              </div>

              <p>
                <button
                  type="button"
                  className="knapp"
                  disabled={
                    backupArbetar ||
                    backupLosenfras.trim().length === 0 ||
                    backupUpprepad !== backupLosenfras
                  }
                  data-testid="snabb-backup"
                  onClick={() => void taSnabbBackup(true)}
                >
                  Säkerhetskopiera nu
                </button>
              </p>

              <p className="hjalptext">
                Utan lösenfras är hela bokföringen och alla kvittobilder läsbara för den
                som kommer åt filen.
              </p>

              <p>
                <button
                  type="button"
                  className="knapp knapp--text"
                  disabled={backupArbetar}
                  data-testid="snabb-backup-oskyddad"
                  onClick={() => void taSnabbBackup(false)}
                >
                  Spara oskyddad kopia
                </button>
              </p>
            </>
          ) : (
            <p
              className="listrad__sekundar"
              role="status"
              data-testid="snabb-backup-besked"
            >
              {backupBesked}
            </p>
          )}

          {backupFel !== undefined && (
            <p role="alert" data-testid="snabb-backup-fel">
              {backupFel}
            </p>
          )}
        </div>
      )}

      {utkast === 0 &&
        kvitton === 0 &&
        momsdeklarationer.length === 0 &&
        fakturor.length === 0 &&
        kundfakturor.obetalda === 0 &&
        !backupGammal && (
          <p className="tomt" data-testid="inget-att-gora">
            Ingenting väntar just nu.
          </p>
        )}

      <Lagesbild
        verifikat={verifikat}
        rakenskapsar={rakenskapsar}
        idag={idag}
        visaMoms={visaMoms}
        onRapporter={onRapporter}
      />

      <h2>Senast bokfört</h2>

      {senaste.length === 0 ? (
        <p className="tomt" data-testid="inget-bokfort">
          Inget är bokfört i det här räkenskapsåret ännu.
        </p>
      ) : (
        <ul className="lista" data-testid="senaste-verifikat">
          {senaste.map((post) => (
            <li key={post.verifikat.id}>
              <button type="button" className="listrad" onClick={onVisaVerifikat}>
                <span className="listrad__text">
                  <span>{beteckning(post.verifikat)}</span>
                  <span className="listrad__sekundar">
                    {post.verifikat.datum}
                    {post.verifikat.beskrivning.length > 0 &&
                      ` · ${post.verifikat.beskrivning}`}
                  </span>
                </span>
                <span className="belopp">{formatKronor(omslutning(post.verifikat))}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Tells the user the browser has not promised to keep the bookkeeping.
 *
 * The data lives in the browser, and a browser that has not promised may clear
 * it when the disk fills up. Nothing here can make it promise: asking is all
 * that can be done, and the answer is said either way, because a button that
 * did nothing visible would read as a broken one.
 */
function Lagringskort({
  lagring,
  onBeLagring,
}: {
  readonly lagring: PersistenceState;
  readonly onBeLagring: () => Promise<PersistenceState>;
}) {
  const [arbetar, setArbetar] = useState(false);
  const [nej, setNej] = useState(false);

  async function be() {
    setArbetar(true);
    try {
      setNej((await onBeLagring()) !== 'persisted');
    } finally {
      setArbetar(false);
    }
  }

  return (
    <div className="kort" data-testid="lagring-ej-sparad">
      <strong>Webbläsaren har inte lovat att behålla bokföringen.</strong>
      <p className="hjalptext">
        Bokföringen finns bara i webbläsaren på den här enheten, och en webbläsare som
        inte har lovat kan rensa den när lagringsutrymmet tar slut. Lägg appen på
        hemskärmen och ta säkerhetskopior med jämna mellanrum.
      </p>
      {lagring === 'denied' && (
        <p>
          <button
            type="button"
            className="knapp"
            disabled={arbetar}
            data-testid="be-om-lagring"
            onClick={() => void be()}
          >
            Be webbläsaren spara bokföringen
          </button>
        </p>
      )}
      {nej && (
        <p role="status" className="hjalptext" data-testid="lagring-nej">
          Webbläsaren sa nej. Det är vanligt om appen inte ligger på hemskärmen. Då är
          säkerhetskopian det som skyddar bokföringen.
        </p>
      )}
    </div>
  );
}

/**
 * The oldest undeclared quarter, with the rest counted rather than listed.
 *
 * Locking the period on the Moms page is what clears it, so the card says
 * that: without it, a deklaration already filed elsewhere would keep the
 * reminder up with no hint of how to make it go away.
 */
function Momskort({
  vantande,
  onMoms,
}: {
  readonly vantande: readonly VantandeMomsdeklaration[];
  readonly onMoms: () => void;
}) {
  const [forsta, ...ovriga] = vantande;
  if (forsta === undefined) {
    return null;
  }
  const { period, sistaDag, dagarKvar } = forsta;

  return (
    <button
      type="button"
      className="kort listrad"
      data-testid="momsdeklaration-vantar"
      onClick={onMoms}
    >
      <span className="listrad__text">
        <strong>
          {dagarKvar < 0 ? (
            <>
              Momsen för {period.namn} skulle ha deklarerats och betalats senast{' '}
              <span style={{ whiteSpace: 'nowrap' }}>{sistaDag}</span>.
            </>
          ) : dagarKvar === 0 ? (
            <>Momsen för {period.namn} ska deklareras och betalas i dag.</>
          ) : (
            <>
              Momsen för {period.namn} ska deklareras och betalas senast{' '}
              <span style={{ whiteSpace: 'nowrap' }}>{sistaDag}</span>, om{' '}
              {dagarKvar === 1 ? 'en dag' : `${dagarKvar} dagar`}.
            </>
          )}
        </strong>
        <span className="hjalptext">
          {ovriga.length > 0 &&
            `${ovriga.length === 1 ? 'En period till' : `${ovriga.length} perioder till`} väntar. `}
          När deklarationen är inlämnad: lås perioden på Moms-sidan, så försvinner
          påminnelsen.
        </span>
      </span>
    </button>
  );
}

/**
 * The invoice due first, named by its supplier when the text says who.
 *
 * Paying it and booking the payment links the underlag, which is what takes
 * the card away - so the card points to the receipts, where that starts.
 */
function Fakturakort({
  idag,
  vantande,
  onKvitton,
}: {
  readonly idag: Datum;
  readonly vantande: readonly VantandeFaktura[];
  readonly onKvitton: () => void;
}) {
  const [forsta, ...ovriga] = vantande;
  if (forsta === undefined) {
    return null;
  }
  const { underlag, forfallodag, dagarKvar } = forsta;
  const leverantor =
    underlag.text === undefined ? undefined : tolkaKvitto(underlag.text, idag).leverantor;
  const vilken = leverantor === undefined ? 'En faktura' : `Fakturan från ${leverantor}`;

  return (
    <button
      type="button"
      className="kort listrad"
      data-testid="faktura-forfaller"
      onClick={onKvitton}
    >
      <span className="listrad__text">
        <strong>
          {dagarKvar < 0 ? (
            <>
              {vilken} skulle ha betalats senast{' '}
              <span style={{ whiteSpace: 'nowrap' }}>{forfallodag}</span>.
            </>
          ) : dagarKvar === 0 ? (
            <>{vilken} ska betalas i dag.</>
          ) : (
            <>
              {vilken} ska betalas senast{' '}
              <span style={{ whiteSpace: 'nowrap' }}>{forfallodag}</span>, om{' '}
              {dagarKvar === 1 ? 'en dag' : `${dagarKvar} dagar`}.
            </>
          )}
        </strong>
        <span className="hjalptext">
          {ovriga.length > 0 &&
            `${ovriga.length === 1 ? 'En faktura till' : `${ovriga.length} fakturor till`} väntar. `}
          När den är betald: bokför den, så försvinner påminnelsen.
        </span>
      </span>
    </button>
  );
}
