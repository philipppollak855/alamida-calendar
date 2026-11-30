import { cloneElement, isValidElement, useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { standText } from './offlineCache';
import { useHubMenue } from './hubMenue';
import TelefonplanAnsicht from './TelefonplanAnsicht';
import { Calendar, dateFnsLocalizer, Views, type EventWrapperProps, type View } from 'react-big-calendar';
import { endOfMonth, format, getDay, parse, startOfMonth, startOfWeek } from 'date-fns';
import { de } from 'date-fns/locale';
import { geblaettert, useWischen } from './wischen';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import { abwesenheitLaden, bereitschaftAustragen, bereitschaftEintragen, bereitschaftLaden, zusatztagAnsetzen, zusatztagEntfernen, type BereitschaftDaten } from './api';
import { ARTEN, type Abwesenheit } from '../shared/abwesenheit';
import { abwesendFuer, useAbwesenheiten } from './abwesend';
import {
  MAX_GLEICHZEITIG,
  ausText,
  datumText,
  dienste,
  einsaetzeIn,
  besetzung,
  uebersichtZeitraum,
  plusTage,
  spanneText,
  zeitText,
  type Dienst,
  type Einsatz,
  type PersonStatistik,
} from '../shared/bereitschaft';

const localizer = dateFnsLocalizer({ format, parse, startOfWeek: (d: Date) => startOfWeek(d, { weekStartsOn: 1 }), getDay, locales: { de } });

const WOCHEN = 12;
/** Ziel nach der Google-Anmeldung (die immer auf „/“ zurückkehrt). */
export const NACH_ANMELDUNG = 'alamida.nachAnmeldung';

/** Lädt die Bereitschaftsliste (nur mit Freigabe). */
export function useBereitschaft(aktiv: boolean, ab?: string) {
  const [daten, setDaten] = useState<BereitschaftDaten | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const laden = useCallback(() => {
    if (!aktiv) return;
    bereitschaftLaden(ab)
      .then((d) => {
        setDaten(d);
        setFehler(d.offlineStand ? standText(d.offlineStand) : null);
      })
      .catch((e: Error) => setFehler(e.message));
  }, [aktiv, ab]);
  useEffect(() => {
    laden();
    if (!aktiv) return;
    const t = setInterval(laden, 120_000);
    return () => clearInterval(t);
  }, [aktiv, laden]);
  return { daten, setDaten, fehler, setFehler, laden };
}

/** Wer an einem Tag Bereitschaft hat (für Tagesplan). */
export function bereitschaftAm(eintraege: Einsatz[], tag: Date): Einsatz[] {
  return einsaetzeIn(eintraege, { von: `${datumText(tag)}T00:00`, bis: `${datumText(plusTage(tag, 1))}T00:00` });
}

const deDatum = (t: string) => t.split('-').reverse().join('.');
const anzeigeName = (e: { email: string; name?: string }) => e.name || e.email.split('@')[0];

function zeitraum(von: string, bis: string): string {
  const a = ausText(von);
  const b = ausText(bis);
  const bisText = bis.endsWith('T00:00') ? `${format(plusTage(b, -1), 'EEE d.M.', { locale: de })} 24:00` : format(b, 'EEE d.M. HH:mm', { locale: de });
  return `${format(a, 'EEE d.M. HH:mm', { locale: de })} – ${bisText}`;
}

export function BereitschaftZeile({ eintraege }: { eintraege: Einsatz[] }) {
  if (!eintraege.length) return null;
  return (
    <div className="bereitschaft-hinweis">
      <span>🛡 Bereitschaft:</span>
      {eintraege.map((e) => (
        <span key={e.id} className="pille an">
          {anzeigeName(e)}
          {!(e.von.endsWith('T00:00') && e.bis.endsWith('T00:00')) && <small> {e.von.slice(11)}–{e.bis.slice(11)}</small>}
        </span>
      ))}
    </div>
  );
}

interface KartenProps {
  d: Dienst;
  daten: BereitschaftDaten;
  onDaten: (d: BereitschaftDaten) => void;
  ab?: string;
}

function DienstKarte({ d, daten, onDaten, ab }: KartenProps) {
  const liste = einsaetzeIn(daten.eintraege, d);
  const [offen, setOffen] = useState(false);
  const [email, setEmail] = useState(daten.ich.email);
  const [ganz, setGanz] = useState(true);
  const [von, setVon] = useState(d.von);
  const [bis, setBis] = useState(d.bis);
  const [fehler, setFehler] = useState<string | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  const jetzt = zeitText(new Date());
  const aktuell = d.von <= jetzt && jetzt < d.bis;
  const vorbei = d.bis <= jetzt;
  const ichDabei = liste.some((e) => e.email === daten.ich.email);
  const darfIch = daten.darfEintragen !== false;
  const b = besetzung(daten.eintraege, d, new Set(daten.dritter ?? []));
  const personen = useMemo(() => {
    const m = new Map(daten.personen.map((p) => [p.email, p]));
    if (daten.darfEintragen !== false) m.set(daten.ich.email, daten.ich);
    return [...m.values()].sort((a, b) => anzeigeName(a).localeCompare(anzeigeName(b)));
  }, [daten]);
  const abwListe = useAbwesenheiten(!vorbei && (darfIch || !!daten.darfPlanen));
  const abwesend = (e: string, v = d.von, b = d.bis) => abwesendFuer(abwListe, e, v, b);
  const abwesendOk = (e: string, v?: string, b?: string) => {
    const a = abwesend(e, v, b);
    const p = personen.find((x) => x.email === e);
    return !a || confirm(`${p ? anzeigeName(p) : e}: ${a}.\n\nTrotzdem eintragen?`);
  };

  const tun = async (f: () => Promise<BereitschaftDaten>) => {
    setLaeuft(true);
    setFehler(null);
    try {
      onDaten(await f());
      setOffen(false);
    } catch (e) {
      setFehler((e as Error).message);
    } finally {
      setLaeuft(false);
    }
  };
  const ende = ausText(d.bis);
  const titel =
    d.art === 'wochenende'
      ? `Wochenende ${format(ausText(d.von), 'd.M.')} – ${format(plusTage(ende, -1), 'd.M.yyyy')}`
      : `${d.art === 'zusatz' ? 'Zusatztag · ' : ''}${format(ausText(d.von), 'EEEE d.M.yyyy', { locale: de })}`;
  const offeneLuecken = b.luecken.filter((l) => l.bis > jetzt);

  return (
    <article className={`glas dienst ${aktuell ? 'aktuell' : ''} ${vorbei ? 'vorbei' : ''}`}>
      <header className="dienst-kopf">
        <div>
          <strong>{titel}</strong>
          {d.feiertage.length > 0 && <div className="dienst-feiertag">🎌 {d.feiertage.join(', ')}</div>}
          {d.anlass && <div className="dienst-feiertag">📌 {d.anlass}</div>}
          {!daten.nurEigene && liste.length > 0 && offeneLuecken.length > 0 && (
            <ul className="dienst-luecken">
              {offeneLuecken.map((l) => (
                <li key={l.von}>
                  {l.fehlt} fehlt: {spanneText(l.von, l.bis)}
                </li>
              ))}
            </ul>
          )}
        </div>
        {!daten.nurEigene && <span className={`dienst-status ${b.vollstaendig ? 'besetzt' : liste.length ? 'teil' : 'offen'}`} title={`Vollständig ab ${b.noetig} Personen`}>
          {aktuell ? 'jetzt · ' : ''}
          {!liste.length ? 'offen' : b.vollstaendig ? `${b.personen} eingeteilt ✓` : `unvollständig ${b.personen}/${b.noetig}`}
        </span>}
      </header>
      {liste.length > 0 && (
        <ul className="dienst-liste">
          {liste.map((e) => (
            <li key={e.id}>
              <span className="dienst-name">{anzeigeName(e)}</span>
              <span className="klein">{e.von === d.von && e.bis === d.bis ? (d.art === 'wochenende' ? 'ganzes Wochenende' : 'ganzer Tag') : zeitraum(e.von, e.bis)}</span>
              {(daten.darfPlanen || e.email === daten.ich.email) && !vorbei && (
                <button className="knopf klein-knopf" disabled={laeuft} onClick={() => void tun(() => bereitschaftAustragen(e.id, ab))}>
                  Austragen
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!vorbei && !offen && (
        <div className="dienst-aktionen">
          {!ichDabei && darfIch && (
            <button className="knopf primaer" disabled={laeuft} onClick={() => abwesendOk(daten.ich.email) && void tun(() => bereitschaftEintragen({ von: d.von, bis: d.bis }, ab))}>
              Mich eintragen
            </button>
          )}
          {(daten.darfPlanen || darfIch) && <button className="knopf" onClick={() => { setOffen(true); setGanz(!ichDabei); setEmail((ichDabei || !darfIch) && daten.darfPlanen ? '' : daten.ich.email); }}>
            {daten.darfPlanen ? '+ Einteilen …' : ichDabei ? '+ Weitere Zeit …' : 'Nur bestimmte Zeit …'}
          </button>}
          {!darfIch && !daten.darfPlanen && <span className="klein">Eintragen nur mit der Rolle „Bereitschaft“ (Hub).</span>}
          {d.art === 'zusatz' && daten.darfPlanen && !liste.length && (
            <button className="knopf" disabled={laeuft} onClick={() => void tun(() => zusatztagEntfernen(d.von.slice(0, 10), ab))}>
              Zusatztag entfernen
            </button>
          )}
        </div>
      )}
      {offen && (
        <form
          className="dienst-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            const wer = email || daten.ich.email;
            const [v, b] = ganz ? [d.von, d.bis] : [von, bis];
            if (!abwesendOk(wer, v, b)) return;
            void tun(() => bereitschaftEintragen({ email: wer, von: v, bis: b }, ab));
          }}
        >
          {daten.darfPlanen && (
            <select className="feld" value={email} required onChange={(ev) => setEmail(ev.target.value)}>
              <option value="" disabled>Mitarbeiter wählen</option>
              {personen.map((p) => (
                <option key={p.email} value={p.email}>
                  {anzeigeName(p)}{p.email === daten.ich.email ? ' (ich)' : ''}{abwesend(p.email) ? ` – ${abwesend(p.email)}` : ''}
                </option>
              ))}
            </select>
          )}
          <label className="pille-wahl">
            <input type="checkbox" checked={ganz} onChange={() => setGanz(!ganz)} /> {d.art === 'wochenende' ? 'Ganzes Wochenende' : 'Ganzer Tag'}
          </label>
          {!ganz && (
            <div className="dienst-zeiten">
              <label>
                von <input className="feld" type="datetime-local" required min={d.von} max={d.bis} value={von} onChange={(ev) => setVon(ev.target.value)} />
              </label>
              <label>
                bis <input className="feld" type="datetime-local" required min={d.von} max={d.bis} value={bis} onChange={(ev) => setBis(ev.target.value)} />
              </label>
            </div>
          )}
          <div className="dienst-aktionen">
            <button className="knopf primaer" disabled={laeuft} type="submit">Eintragen</button>
            <button className="knopf" type="button" onClick={() => setOffen(false)}>Abbrechen</button>
          </div>
        </form>
      )}
      {fehler && <p className="dienst-fehler">{fehler}</p>}
    </article>
  );
}

type Modus = 'planung' | 'liste' | 'uebersicht' | 'telefon';
const FARBEN = ['#d4b06a', '#60a5fa', '#34d399', '#f472b6', '#a78bfa', '#f97316', '#22d3ee', '#facc15'];
const farbeFuer = (email: string) => FARBEN[[...email].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % FARBEN.length];
const tagAnfang = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const tagAnteil = (d: Date) => (d.getHours() * 60 + d.getMinutes()) / 1440;

const MIN_BALKEN = '1.6rem';

/** Monatsansicht: Balken mit Uhrzeit beginnen/enden anteilig im Tag statt am ganzen Tag. */
function ZeitBalken(p: EventWrapperProps<KalEintrag> & { type?: string; continuesPrior?: boolean; continuesAfter?: boolean; slotStart?: Date; slotEnd?: Date; children?: ReactNode }) {
  const e = p.event;
  if (p.type !== 'date' || !p.slotStart || !p.slotEnd || !isValidElement(p.children)) return <>{p.children}</>;
  const links = p.continuesPrior ? 0 : tagAnteil(e.start);
  const rechts = p.continuesAfter || !tagAnteil(e.ende) ? 0 : 1 - tagAnteil(e.ende);
  if (!links && !rechts) return p.children;
  const von = p.continuesPrior ? tagAnfang(p.slotStart) : tagAnfang(e.start);
  const bis = p.continuesAfter ? tagAnfang(new Date(p.slotEnd.getTime() - 1)) : tagAnfang(new Date(e.ende.getTime() - 1));
  const tage = Math.max(1, Math.round((bis.getTime() - von.getTime()) / 864e5) + 1);
  const kind = p.children as ReactElement<{ style?: CSSProperties }>;
  // Balken bleibt im eigenen Segment, auch mit Mindestbreite.
  const l = `min(${(links / tage) * 100}%, calc(100% - ${MIN_BALKEN}))`;
  return cloneElement(kind, { style: { ...kind.props.style, width: 'auto', minWidth: MIN_BALKEN, marginLeft: l, marginRight: `max(0px, min(${(rechts / tage) * 100}%, calc(100% - ${MIN_BALKEN} - ${l})))` } });
}

const ganzerTag = (e: { von: string; bis: string }) => e.von.endsWith('T00:00') && e.bis.endsWith('T00:00');
const kuerzel = (e: { email: string; name?: string }) =>
  anzeigeName(e)
    .split(/[\s.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
function useSchmal(px = 760) {
  const [schmal, setSchmal] = useState(() => window.matchMedia(`(max-width: ${px}px)`).matches);
  useEffect(() => {
    const m = window.matchMedia(`(max-width: ${px}px)`);
    const f = () => setSchmal(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [px]);
  return schmal;
}
const minText = (a: string, b: string) => (a < b ? a : b);

interface KalEintrag {
  id: string;
  titel: string;
  start: Date;
  ende: Date;
  ganz: boolean;
  dienst?: Dienst;
  farbe: string;
  offen?: boolean;
  /** Eingeblendete Abwesenheit (nur zur Info, nicht anklickbar). */
  abw?: boolean;
  /** Abwesenheit noch nicht genehmigt. */
  beantragt?: boolean;
  /** Ausgeschriebene Namen (Tooltip), wenn der Titel nur Kürzel zeigt. */
  lang?: string;
}

function DienstModal({ d, onSchliessen, ...props }: Omit<KartenProps, 'd'> & { d: Dienst; onSchliessen: () => void }) {
  useEffect(() => {
    const t = (e: KeyboardEvent) => e.key === 'Escape' && onSchliessen();
    window.addEventListener('keydown', t);
    return () => window.removeEventListener('keydown', t);
  }, [onSchliessen]);
  return (
    <div className="modal-hintergrund" onClick={onSchliessen}>
      <div className="modal bs-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <button className="bs-schliessen" onClick={onSchliessen} aria-label="Schließen">✕</button>
        <DienstKarte d={d} {...props} />
      </div>
    </div>
  );
}

function ZusatzModal({ tag, ab, onDaten, onFertig, onSchliessen }: { tag: Date; ab?: string; onDaten: (d: BereitschaftDaten) => void; onFertig: (d: Dienst) => void; onSchliessen: () => void }) {
  const [anlass, setAnlass] = useState('');
  const [fehler, setFehler] = useState<string | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  const [datum, setDatum] = useState(datumText(tag));
  const heute = datumText(new Date());
  const gewaehlt = new Date(`${datum}T12:00`);
  return (
    <div className="modal-hintergrund" onClick={onSchliessen}>
      <div className="modal bs-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <button className="bs-schliessen" onClick={onSchliessen} aria-label="Schließen">✕</button>
        <form
          className="glas dienst bs-zusatz-form"
          onSubmit={async (ev) => {
            ev.preventDefault();
            setLaeuft(true);
            setFehler(null);
            try {
              const neu = await zusatztagAnsetzen({ datum, ...(anlass.trim() ? { anlass: anlass.trim() } : {}) }, ab);
              onDaten(neu);
              const d = dienste(gewaehlt, gewaehlt, neu.zusatz).find((x) => x.id === `zt-${datum}`);
              if (d) onFertig(d);
              else onSchliessen();
            } catch (e) {
              setFehler((e as Error).message);
            } finally {
              setLaeuft(false);
            }
          }}
        >
          <h3>Bereitschaft ansetzen</h3>
          <label className="ab-feld">
            Tag
            <input className="feld" type="date" required min={heute} value={datum} onChange={(e) => e.target.value && setDatum(e.target.value)} />
          </label>
          <p className="klein">{isNaN(gewaehlt.getTime()) ? '' : format(gewaehlt, 'EEEE, d. MMMM yyyy', { locale: de })} wird ein zusätzlicher Bereitschaftstag (0–24 Uhr). Wochenenden und Feiertage sind schon Bereitschaft.</p>
          <input className="feld" autoFocus maxLength={80} placeholder="Anlass (optional), z. B. Firmenfeier, Zwickeltag" value={anlass} onChange={(e) => setAnlass(e.target.value)} />
          <div className="dienst-aktionen">
            <button className="knopf primaer" type="submit" disabled={laeuft}>Ansetzen</button>
            <button className="knopf" type="button" onClick={onSchliessen}>Abbrechen</button>
          </div>
          {fehler && <p className="dienst-fehler">{fehler}</p>}
        </form>
      </div>
    </div>
  );
}

function PlanungKalender({ daten, datum, setDatum, onWahl, onDaten, ab }: { daten: BereitschaftDaten; datum: Date; setDatum: (d: Date) => void; onWahl: (d: Dienst) => void; onDaten: (d: BereitschaftDaten) => void; ab?: string }) {
  const [ansicht, setAnsicht] = useState<View>(Views.MONTH);
  const [neuerTag, setNeuerTag] = useState<Date | null>(null);
  const [mitAbw, setMitAbw] = useState(() => localStorage.getItem('bs-abwesenheiten') === '1');
  const [abw, setAbw] = useState<(Abwesenheit & { name?: string; verdeckt?: boolean })[] | null>(null);
  const [abwFehler, setAbwFehler] = useState<string | null>(null);
  useEffect(() => {
    localStorage.setItem('bs-abwesenheiten', mitAbw ? '1' : '0');
    if (!mitAbw || abw) return;
    abwesenheitLaden()
      .then((d) => setAbw(d.eintraege))
      .catch((err: Error) => setAbwFehler(`Abwesenheiten nicht geladen: ${err.message}`));
  }, [mitAbw, abw]);
  const schmal = useSchmal();
  const kurz = schmal && ansicht === Views.MONTH;
  const dritter = useMemo(() => new Set(daten.dritter ?? []), [daten.dritter]);
  const { liste, eintraege, tage } = useMemo(() => {
    const liste = dienste(plusTage(startOfMonth(datum), -14), plusTage(endOfMonth(datum), 14), daten.zusatz);
    const eintraege: KalEintrag[] = [];
    const jetzt = zeitText(new Date());
    const tage = new Map<string, Dienst>();
    for (const d of liste) {
      for (let t = ausText(d.von); t < ausText(d.bis); t = plusTage(t, 1)) tage.set(datumText(t), d);
      const belegt = einsaetzeIn(daten.eintraege, d);
      if (!belegt.length && d.bis > jetzt && !daten.nurEigene) eintraege.push({ id: `offen-${d.id}`, titel: kurz ? '+' : '+ offen', start: ausText(d.von), ende: ausText(d.bis), ganz: true, dienst: d, farbe: 'var(--warn)', offen: true });
      const b = besetzung(daten.eintraege, d, dritter);
      const offeneLuecken = belegt.length && d.bis > jetzt && !daten.nurEigene ? b.luecken.filter((l) => l.bis > jetzt) : [];
      // Handy-Monat: ein Eintrag je Tag mit allen Kürzeln (auch bei 3 Personen, kein „+2 weitere“); gleiche Folgetage zusammengefasst.
      if (kurz && belegt.length) {
        let vorher: KalEintrag | null = null;
        for (let t = ausText(d.von); t < ausText(d.bis); t = plusTage(t, 1)) {
          const tagVon = minText(`${datumText(t)}T00:00`, d.von) === d.von ? `${datumText(t)}T00:00` : d.von;
          const tagBis = minText(`${datumText(plusTage(t, 1))}T00:00`, d.bis);
          const da = belegt.filter((e) => e.von < tagBis && e.bis > tagVon);
          const tagLuecken = offeneLuecken.filter((l) => l.von < tagBis && l.bis > tagVon);
          const fehlt = Math.max(0, ...tagLuecken.map((l) => l.fehlt));
          if (!da.length && !fehlt) {
            vorher = null;
            continue;
          }
          const ganz = (e: { von: string; bis: string }) => e.von <= tagVon && e.bis >= tagBis;
          const titel = [...da.map((e) => `${e.email === daten.ich.email ? '★' : ''}${kuerzel(e)}${ganz(e) ? '' : '◔'}`), ...(fehlt ? [`+${fehlt}`] : [])].join(' ');
          const lang =
            da.map((e) => `${anzeigeName(e)}${ganz(e) ? '' : ` ${e.von.slice(11)}–${e.bis.slice(11)}`}`).join(', ') +
            (fehlt ? ` · fehlt: ${tagLuecken.map((l) => `${l.fehlt} ${spanneText(l.von < tagVon ? tagVon : l.von, l.bis > tagBis ? tagBis : l.bis)}`).join(', ')}` : '');
          if (vorher && vorher.titel === titel && vorher.lang === lang) {
            vorher.ende = plusTage(t, 1);
            continue;
          }
          vorher = {
            id: `tag-${d.id}-${datumText(t)}`,
            titel,
            lang,
            start: t,
            ende: plusTage(t, 1),
            ganz: true,
            dienst: d,
            farbe: da.some((e) => e.email === daten.ich.email) ? farbeFuer(daten.ich.email) : 'var(--akzent)',
            offen: fehlt > 0,
          };
          eintraege.push(vorher);
        }
        continue;
      }
      for (const l of offeneLuecken)
        eintraege.push({
          id: `teil-${d.id}-${l.von}`,
          titel: `+ ${l.fehlt} fehlt${ganzerTag(l) ? '' : ` ${l.von.slice(11)}–${l.bis.slice(11) === '00:00' ? '24:00' : l.bis.slice(11)}`}`,
          lang: `Unbesetzt ${spanneText(l.von, l.bis)} – ${l.fehlt} fehlt · klicken zum Einteilen`,
          start: ausText(l.von),
          ende: ausText(l.bis),
          ganz: ganzerTag(l),
          dienst: d,
          farbe: 'var(--warn)',
          offen: true,
        });
      for (const e of belegt)
        eintraege.push({
          id: `${d.id}-${e.id}`,
          titel: kurz
            ? `${e.email === daten.ich.email ? '★' : ''}${kuerzel(e)}${ganzerTag(e) ? '' : '◔'}`
            : `${e.email === daten.ich.email ? '★ ' : ''}${anzeigeName(e)}${ganzerTag(e) ? '' : ` ${e.von.slice(11)}–${e.bis.slice(11)}`}`,
          start: ausText(e.von < d.von ? d.von : e.von),
          ende: ausText(e.bis > d.bis ? d.bis : e.bis),
          ganz: ganzerTag(e),
          dienst: d,
          farbe: farbeFuer(e.email),
        });
    }
    if (mitAbw && abw) {
      const vonT = datumText(plusTage(startOfMonth(datum), -14));
      const bisT = datumText(plusTage(endOfMonth(datum), 14));
      for (const a of abw) {
        if (a.status === 'abgelehnt' || a.bis < vonT || a.von > bisT) continue;
        const art = a.verdeckt ? { symbol: '⛔', label: 'abwesend', farbe: '#7f8c8d' } : ARTEN[a.art];
        const wer = a.email === daten.ich.email ? 'ich' : anzeigeName(a);
        eintraege.push({
          id: `abw-${a.id}`,
          titel: `${a.status === 'beantragt' ? '⏳ ' : ''}${art.symbol} ${kurz ? kuerzel(a) : wer}${a.status === 'beantragt' ? ' · beantragt' : ''}`,
          lang: `${wer}: ${art.label}${a.status === 'beantragt' ? ' (beantragt)' : ''} ${a.von === a.bis ? deDatum(a.von) : `${deDatum(a.von)} – ${deDatum(a.bis)}`}`,
          start: ausText(`${a.von}T00:00`),
          ende: plusTage(ausText(`${a.bis}T00:00`), 1),
          ganz: true,
          farbe: art.farbe,
          abw: true,
          beantragt: a.status === 'beantragt',
        });
      }
    }
    return { liste, eintraege, tage };
  }, [daten, datum, kurz, dritter, mitAbw, abw]);
  const feiertagsTage = useMemo(() => new Set(liste.flatMap((d) => (d.art === 'feiertag' ? [d.von.slice(0, 10)] : []))), [liste]);
  const wischen = useWischen((r) => setDatum(geblaettert(datum, ansicht, r)));

  return (
    <section className="ansicht kalender-ansicht glas bs-kalender" {...wischen}>
      <div className="bs-kalender-kopf">
        <label className="pille-wahl bs-abw-wahl">
          <input type="checkbox" checked={mitAbw} onChange={() => setMitAbw(!mitAbw)} /> 🌴 Urlaube und Fehltage einblenden
        </label>
        {daten.darfPlanen && (
          <button className="knopf primaer" onClick={() => setNeuerTag(new Date())}>
            ＋ Bereitschaft an einem Tag ansetzen
          </button>
        )}
      </div>
      {mitAbw && abwFehler && <div className="banner fehler">{abwFehler}</div>}
      <Calendar
        localizer={localizer}
        culture="de"
        events={eintraege}
        titleAccessor={(t: KalEintrag) => t.titel}
        tooltipAccessor={(t: KalEintrag) => t.lang ?? (t.offen ? 'Noch niemand eingeteilt – klicken zum Einteilen' : t.titel)}
        className={kurz ? 'bs-kurz' : ''}
        startAccessor="start"
        endAccessor="ende"
        allDayAccessor="ganz"
        components={{ eventWrapper: ZeitBalken }}
        view={ansicht}
        onView={setAnsicht}
        date={datum}
        onNavigate={setDatum}
        views={[Views.MONTH, Views.WEEK, Views.AGENDA]}
        selectable
        longPressThreshold={20}
        popup
        onSelectEvent={(t: KalEintrag) => t.dienst && onWahl(t.dienst)}
        onSelectSlot={({ start }: { start: Date }) => {
          const d = tage.get(datumText(start));
          if (d) onWahl(d);
          else if (daten.darfPlanen && datumText(start) >= datumText(new Date())) setNeuerTag(start);
        }}
        dayPropGetter={(tag: Date) => {
          const t = datumText(tag);
          return { className: feiertagsTage.has(t) ? 'bs-feiertag' : tage.has(t) ? 'bs-dienst-tag' : '' };
        }}
        eventPropGetter={(t: KalEintrag) => ({ className: t.offen ? 'bs-offen' : t.abw ? (t.beantragt ? 'bs-abw bs-beantragt' : 'bs-abw') : '', style: { ['--kat' as string]: t.farbe } as React.CSSProperties })}
        formats={{
          dayRangeHeaderFormat: ({ start, end }: { start: Date; end: Date }) =>
            `${format(start, 'd. MMM', { locale: de })} – ${format(end, 'd. MMM yyyy', { locale: de })}`,
          monthHeaderFormat: (d: Date) => format(d, 'MMMM yyyy', { locale: de }),
          dayHeaderFormat: (d: Date) => format(d, 'EEEE, d. MMMM yyyy', { locale: de }),
          dayFormat: (d: Date) => format(d, 'EEE d.', { locale: de }),
          timeGutterFormat: (d: Date) => format(d, 'HH:mm'),
        }}
        messages={{
          today: 'Heute',
          previous: '‹',
          next: '›',
          month: 'Monat',
          week: 'Woche',
          agenda: 'Liste',
          date: 'Datum',
          time: 'Zeit',
          event: 'Bereitschaft',
          allDay: 'ganz',
          noEventsInRange: 'Keine Dienste',
          showMore: (n: number) => `+${n} weitere`,
        }}
        style={{ height: schmal ? 'calc(100dvh - 210px)' : 'max(640px, calc(100dvh - 220px))', minHeight: schmal ? 460 : 640 }}
      />
      <div className="bs-legende klein">
        <span><i className="bs-punkt bs-p-dienst" /> Wochenende / Feiertag</span>
        <span><i className="bs-punkt bs-p-feiertag" /> Feiertag</span>
        <span><i className="bs-punkt bs-p-offen" /> noch offen / unbesetzte Zeit</span>
        {kurz && <span>Kürzel = Initialen · ◔ = Teilzeit</span>}
        {mitAbw && <span>🌴 Urlaub · 🤒 Krank · 🤝 Pflege · ⏱ ZA · <span className="bs-beantragt-muster">⏳ beantragt</span> = noch nicht genehmigt</span>}
        <span>★ ich · Klick auf einen Tag oder Eintrag zum {daten.darfPlanen ? 'Einteilen' : 'Eintragen'}</span>
        {daten.darfPlanen && <span>Klick auf einen anderen Tag: zusätzliche Bereitschaft ansetzen</span>}
      </div>
      {neuerTag && (
        <ZusatzModal
          tag={neuerTag}
          ab={ab}
          onDaten={onDaten}
          onSchliessen={() => setNeuerTag(null)}
          onFertig={(d) => {
            setNeuerTag(null);
            onWahl(d);
          }}
        />
      )}
    </section>
  );
}

function Uebersicht({ daten, jahr, setJahr, onWahl }: { daten: BereitschaftDaten; jahr: number; setJahr: (j: number) => void; onWahl: (d: Dienst) => void }) {
  const jetzt = zeitText(new Date());
  const heute = new Date();
  const [monat, setMonat] = useState<number | null>(null);
  const dritter = useMemo(() => new Set(daten.dritter ?? []), [daten.dritter]);
  const kommend = useMemo(() => dienste(heute, plusTage(heute, 56), daten.zusatz).filter((d) => d.bis > jetzt), [jetzt.slice(0, 10), daten.zusatz]); // eslint-disable-line react-hooks/exhaustive-deps
  const offen = kommend.filter((d) => !besetzung(daten.eintraege, d, dritter).vollstaendig);
  const zrAb = monat === null ? new Date(jahr, 0, 1) : new Date(jahr, monat, 1);
  const zrBis = monat === null ? new Date(jahr + 1, 0, 1) : new Date(jahr, monat + 1, 1);
  const zrText = monat === null ? String(jahr) : format(zrAb, 'MMMM yyyy', { locale: de });
  const [kachelZr, setKachelZr] = useState<'monat' | 'quartal' | 'jahr'>(() => (localStorage.getItem('bs-kachel-zr') as 'monat' | 'quartal' | 'jahr' | null) ?? 'jahr');
  const kachel = useMemo(() => {
    const m = monat ?? (jahr === heute.getFullYear() ? heute.getMonth() : 0);
    const [vonM, anzahl] = kachelZr === 'jahr' ? [0, 12] : kachelZr === 'quartal' ? [m - (m % 3), 3] : [m, 1];
    const a = new Date(jahr, vonM, 1);
    const b = new Date(jahr, vonM + anzahl, 1);
    const ds = dienste(a, plusTage(b, -1), daten.zusatz).filter((d) => d.von >= zeitText(a) && d.von < zeitText(b));
    const text = kachelZr === 'jahr' ? String(jahr) : kachelZr === 'quartal' ? `Q${vonM / 3 + 1} ${jahr}` : format(a, 'MMMM yyyy', { locale: de });
    return { text, gesamt: ds.length, besetzt: ds.filter((d) => besetzung(daten.eintraege, d, dritter).vollstaendig).length };
  }, [kachelZr, jahr, monat, daten, dritter]); // eslint-disable-line react-hooks/exhaustive-deps
  const personen = useMemo(() => {
    const stat = uebersichtZeitraum(daten.eintraege, zrAb, zrBis, jetzt, daten.zusatz);
    const bekannt = new Set(stat.map((p) => p.email));
    const ohne = [...daten.personen, daten.ich]
      .filter((p) => !bekannt.has(p.email) && (bekannt.add(p.email), true))
      .map((p): PersonStatistik => ({ email: p.email, name: p.name, einsaetze: 0, ganzeWochenenden: 0, tage: 0, feiertage: 0 }));
    return [...stat, ...ohne];
  }, [daten, jahr, monat, jetzt]); // eslint-disable-line react-hooks/exhaustive-deps
  const max = Math.max(1, ...personen.map((p) => p.tage));
  const meinNaechster = daten.eintraege.filter((e) => e.email === daten.ich.email && e.bis > jetzt).sort((a, b) => a.von.localeCompare(b.von))[0];

  return (
    <section className="ansicht bs-uebersicht">
      <div className="bs-kacheln">
        <div className="kachel glas">
          <div className="kachel-label">Offen · nächste 8 Wochen</div>
          <div className={`kachel-wert ${offen.length ? 'bs-warn' : 'bs-ok'}`}>{offen.length}</div>
          <div className="kachel-sub">von {kommend.length} Diensten</div>
        </div>
        <div className="kachel glas">
          <div className="kachel-label">Vollständig besetzt {kachel.text}</div>
          <div className="kachel-wert">{kachel.besetzt}<small> / {kachel.gesamt}</small></div>
          <div className="bs-kachel-zr" role="tablist" aria-label="Zeitraum">
            {([['monat', 'Monat'], ['quartal', 'Quartal'], ['jahr', 'Jahr']] as const).map(([z, l]) => (
              <button key={z} role="tab" aria-selected={kachelZr === z} className={kachelZr === z ? 'aktiv' : ''} onClick={() => { setKachelZr(z); localStorage.setItem('bs-kachel-zr', z); }}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="kachel glas">
          <div className="kachel-label">Mein nächster Dienst</div>
          <div className="kachel-wert bs-klein">{meinNaechster ? format(ausText(meinNaechster.von), 'EEE d. MMM', { locale: de }) : '–'}</div>
          <div className="kachel-sub">{meinNaechster ? zeitraum(meinNaechster.von, meinNaechster.bis) : 'nicht eingetragen'}</div>
        </div>
      </div>

      <div className="bs-spalten">
        <div className="glas bs-block">
          <div className="bs-block-kopf">
            <h3>Verteilung {zrText}</h3>
            <div className="tag-nav-knoepfe">
              <button
                onClick={() => (monat === null ? setJahr(jahr - 1) : monat === 0 ? (setJahr(jahr - 1), setMonat(11)) : setMonat(monat - 1))}
                aria-label={monat === null ? 'Vorheriges Jahr' : 'Vorheriger Monat'}
              >
                ‹
              </button>
              <button
                className={jahr === heute.getFullYear() && (monat === null || monat === heute.getMonth()) ? 'aktiv' : ''}
                onClick={() => {
                  setJahr(heute.getFullYear());
                  if (monat !== null) setMonat(heute.getMonth());
                }}
              >
                {monat === null ? jahr : format(zrAb, 'MMM yy', { locale: de })}
              </button>
              <button
                onClick={() => (monat === null ? setJahr(jahr + 1) : monat === 11 ? (setJahr(jahr + 1), setMonat(0)) : setMonat(monat + 1))}
                aria-label={monat === null ? 'Nächstes Jahr' : 'Nächster Monat'}
              >
                ›
              </button>
            </div>
            <div className="tag-nav-knoepfe" role="tablist" aria-label="Zeitraum">
              <button className={monat !== null ? 'aktiv' : ''} onClick={() => setMonat(jahr === heute.getFullYear() ? heute.getMonth() : 0)}>Monat</button>
              <button className={monat === null ? 'aktiv' : ''} onClick={() => setMonat(null)}>Jahr</button>
            </div>
          </div>
          <table className="bs-tabelle">
            <thead>
              <tr>
                <th>Mitarbeiter</th>
                <th title="Ganze Wochenenden Fr–So">Ganze WE</th>
                <th>Bereitschaftstage</th>
                <th>Feiertage</th>
                <th>Nächster</th>
              </tr>
            </thead>
            <tbody>
              {personen.map((p) => (
                <tr key={p.email} className={p.email === daten.ich.email ? 'ich' : ''}>
                  <td>
                    <span className="bs-punkt" style={{ background: farbeFuer(p.email) }} /> {anzeigeName(p)}
                  </td>
                  <td>{p.ganzeWochenenden}</td>
                  <td className="bs-balken-zelle">
                    <span className="bs-balken" style={{ width: `${(p.tage / max) * 100}%`, background: farbeFuer(p.email) }} />
                    <span>{p.tage}</span>
                  </td>
                  <td>{p.feiertage}</td>
                  <td className="klein">{p.naechster ? format(ausText(p.naechster.von), 'd.M.yyyy') : '–'}</td>
                </tr>
              ))}
              {personen.length === 0 && (
                <tr>
                  <td colSpan={5} className="leer">Noch keine Einträge</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="glas bs-block">
          <h3>Noch offen</h3>
          <p className="klein">Vollständig ab 2 Personen, mit „braucht Dritten“ ab 3 · nächste 8 Wochen</p>
          {offen.length === 0 && <p className="leer gross">Alles besetzt ✓</p>}
          <ul className="bs-offen-liste">
            {offen.map((d) => (
              <li key={d.id}>
                <button className="warnung" onClick={() => onWahl(d)}>
                  <strong>{d.art === 'wochenende' ? `Wochenende ${format(ausText(d.von), 'd.M.')}` : format(ausText(d.von), 'EEEE d.M.', { locale: de })}</strong>
                  <span className="klein">
                    {(() => {
                      const b = besetzung(daten.eintraege, d, dritter);
                      const l = b.luecken.filter((x) => x.bis > jetzt);
                      return b.personen ? `fehlt: ${l.map((x) => `${x.fehlt} ${spanneText(x.von, x.bis)}`).join(', ')}` : 'niemand';
                    })()}{' '}
                    · {d.feiertage.length ? `🎌 ${d.feiertage.join(', ')}` : d.art === 'zusatz' ? `📌 ${d.anlass ?? 'Zusatztag'}` : 'Fr – So'} · {daten.darfPlanen ? 'einteilen' : 'eintragen'} →
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

export default function BereitschaftAnsicht({ aktiv }: { aktiv: boolean }) {
  // Beim Öffnen immer zuerst die Übersicht.
  const [modus, setModus] = useState<Modus>('uebersicht');
  const [datum, setDatum] = useState(() => new Date());
  const [jahr, setJahr] = useState(() => new Date().getFullYear());
  const ab = minText(datumText(plusTage(startOfMonth(datum), -14)), `${jahr}-01-01`);
  const { daten, setDaten, fehler } = useBereitschaft(aktiv, ab);
  const [gewaehlt, setGewaehlt] = useState<Dienst | null>(null);
  const [wochen, setWochen] = useState(WOCHEN);
  const [nurMeine, setNurMeine] = useState(false);
  const liste = useMemo(() => {
    const heute = new Date();
    return dienste(heute, plusTage(heute, wochen * 7), daten?.zusatz);
  }, [wochen, daten?.zusatz]);
  const schliessen = useCallback(() => setGewaehlt(null), []);
  useEffect(() => {
    if (!daten) return;
    if (daten.nurEigene && modus === 'uebersicht') setModus('planung');
    if (modus === 'telefon' && daten.darfTelefonplan === false) setModus(daten.nurEigene ? 'planung' : 'uebersicht');
  }, [daten, modus]);

  const reiter = ([
    ...(daten?.nurEigene ? [] : [['uebersicht', '◔', 'Übersicht']]),
    ['planung', '▦', 'Planung'],
    ['liste', '☰', 'Liste'],
    ...(daten?.darfTelefonplan === false ? [] : [['telefon', '📞', 'Telefon']]),
  ] as [Modus, string, string][]);
  const menueImHub = useHubMenue(
    aktiv ? reiter.map(([id, icon, label]) => ({ id, icon, label })) : [],
    modus,
    (id) => setModus(id as Modus),
  );

  if (!aktiv) return <p className="leer">Für die Bereitschaft bitte anmelden – oder du hast noch keine Freigabe.</p>;
  if (!daten && modus !== 'telefon') return <p className="leer">{fehler ?? 'Lädt …'}</p>;
  const gezeigt = !daten ? [] : nurMeine ? liste.filter((d) => einsaetzeIn(daten.eintraege, d).some((e) => e.email === daten.ich.email)) : liste;

  return (
    <div className={`bereitschaft bs-modus-${modus}`}>
      <div className="bereitschaft-kopf">
        <div>
          <h2>{modus === 'telefon' ? 'Telefonbereitschaft' : 'Bereitschaft'}</h2>
          <p className="klein">
            {modus === 'telefon'
              ? 'Genau eine Person gleichzeitig · Muster und freie Einträge'
              : `Wochenenden (Fr–So), Feiertage und Zusatztage · 2 bis ${MAX_GLEICHZEITIG} Personen · ${daten?.darfPlanen ? 'du darfst alle einteilen' : 'trag dich selbst ein oder aus'}`}
          </p>
        </div>
        {!menueImHub && (
          <div className="tag-nav-knoepfe bs-umschalter" role="tablist">
            {reiter.map(([m, icon, label]) => (
              <button key={m} role="tab" aria-selected={modus === m} className={modus === m ? 'aktiv' : ''} onClick={() => setModus(m)}>
                {icon} {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {fehler && <div className="banner fehler">{fehler}</div>}

      {modus === 'telefon' && <TelefonplanAnsicht />}
      {modus === 'planung' && daten && <PlanungKalender daten={daten} datum={datum} setDatum={setDatum} onWahl={setGewaehlt} onDaten={setDaten} ab={ab} />}
      {modus === 'uebersicht' && daten && <Uebersicht daten={daten} jahr={jahr} setJahr={setJahr} onWahl={setGewaehlt} />}
      {modus === 'liste' && daten && (
        <section className="ansicht liste bs-liste">
          <label className="pille-wahl">
            <input type="checkbox" checked={nurMeine} onChange={() => setNurMeine(!nurMeine)} /> Nur meine
          </label>
          {gezeigt.map((d) => (
            <DienstKarte key={d.id} d={d} daten={daten} onDaten={setDaten} ab={ab} />
          ))}
          {gezeigt.length === 0 && <p className="leer">Keine Einträge</p>}
          <button className="knopf" onClick={() => setWochen(wochen + WOCHEN)}>Weitere Wochen anzeigen</button>
        </section>
      )}
      {gewaehlt && daten && <DienstModal d={gewaehlt} daten={daten} onDaten={setDaten} ab={ab} onSchliessen={schliessen} />}
    </div>
  );
}
