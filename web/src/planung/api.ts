import type { Benutzer, Konfiguration, KalenderEintrag, Rechte } from '../shared/rechte';
import type { Einsatz, Zusatztag } from '../shared/bereitschaft';
import type { EinteilungPerson } from '../shared/einteilung';
import type { NeuerTermin } from '../shared/neuerTermin';
import type { AbwArt, Abwesenheit, Personal } from '../shared/abwesenheit';
import type { BerichtArchiv, MonatsEintrag, MonatsEntwurf, ZeitkontoDaten, ZeitkontoEinstellungen } from '../shared/zeitkonto';
import type { Arzt, Mitschrift } from '../shared/telefon';
import type { Kernzeiten, TelEinsatz, TelMuster, TelSegment } from '../shared/telefonplan';
import { ausGoogleEvent, personalZuordnen, type GoogleEvent, type Termin } from './planungLogic';
import { cacheLeeren, cacheLesen, cacheSchreiben, istOffline, OfflineFehler } from './offlineCache';

export interface Ich {
  angemeldet: boolean;
  benutzer?: { email: string; name?: string; bild?: string };
  rechte?: Rechte;
  gruppenNamen?: string[];
  anlegen?: { darf: boolean; dauer: Record<string, number>; gruppen?: { id: string; name: string }[]; personen?: { email: string; name: string }[] };
  kiosk?: boolean;
  /** Admin/Büro: Sterbefälle manuell abschließen. */
  faelleAbschliessen?: boolean;
  /** Gesetzt, wenn ohne Verbindung der zuletzt gespeicherte Stand verwendet wird. */
  offline?: boolean;
}

export interface AdminDaten {
  konfig: Konfiguration;
  kalenderGefunden: KalenderEintrag[];
  serviceAccountEmail: string;
  agentStatus?: AgentStatusInfo[];
}

export interface AgentStatusInfo {
  station: string;
  version: string;
  zeit: number;
  status: string;
  fehler?: string;
  vorsorge?: string;
  maske?: string;
  standardKalender?: string;
  termine?: number;
  zentral?: boolean;
}

const LS_CACHE_ALT = 'alamida.termineCache';
const LS_ICH = 'alamida.ich';
/** Benutzer, für den offline zwischengespeichert wird (leer = nichts speichern, z. B. Kiosk). */
let benutzer = '';

function ls(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function gespeichertesIch(): Ich | null {
  try {
    return JSON.parse(ls()?.getItem(LS_ICH) ?? 'null') as Ich | null;
  } catch {
    return null;
  }
}

function alleCachesLeeren() {
  const s = ls();
  if (!s) return;
  cacheLeeren(s);
  s.removeItem(LS_CACHE_ALT);
  s.removeItem(LS_ICH);
}

/** Lädt vom Server und merkt sich das Ergebnis; ohne Verbindung kommt der letzte Stand (mit offlineStand). */
async function mitCache<T extends object>(schluessel: string, laden: () => Promise<T>): Promise<T & { offlineStand?: number }> {
  const s = ls();
  try {
    const d = await laden();
    if (s) cacheSchreiben(s, benutzer, schluessel, d);
    return d;
  } catch (e) {
    const c = istOffline(e) && s ? cacheLesen<T>(s, benutzer, schluessel) : null;
    if (c) return { ...c.daten, offlineStand: c.zeit };
    throw e;
  }
}
/** Sitzung aus der Hub-Anmeldung (eingebettet im Hub werden Cookies blockiert, daher Bearer). */
const SS_HUB = 'alamida.hubSitzung';

function hubSitzung(): string | null {
  try {
    return sessionStorage.getItem(SS_HUB);
  } catch {
    return null;
  }
}

async function holen<T>(pfad: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const hub = hubSitzung();
  if (hub) headers.set('authorization', `Bearer ${hub}`);
  let res: Response;
  try {
    res = await fetch(pfad, { credentials: 'same-origin', ...init, headers });
  } catch {
    throw new OfflineFehler();
  }
  const daten = (await res.json().catch(() => ({}))) as T & { fehler?: string };
  if (!res.ok) throw new Error(daten.fehler ?? `Fehler ${res.status}`);
  return daten;
}

export async function ichLaden(): Promise<Ich> {
  try {
    const i = await holen<Ich>('/api/me');
    benutzer = i.angemeldet && !i.kiosk ? (i.benutzer?.email ?? '').toLowerCase() : '';
    if (typeof document !== 'undefined') document.documentElement.classList.toggle('kiosk-geraet', !!i.kiosk);
    if (benutzer) ls()?.setItem(LS_ICH, JSON.stringify(i));
    else alleCachesLeeren();
    return i;
  } catch (e) {
    const c = istOffline(e) ? gespeichertesIch() : null;
    if (!c?.angemeldet) throw e;
    benutzer = (c.benutzer?.email ?? '').toLowerCase();
    return { ...c, offline: true };
  }
}

/** Rückkehr von Google auf die Startseite (?code=…&state=…): Code an den Server weiterreichen. */
export async function anmeldungAbschliessen(code: string, state: string): Promise<void> {
  await holen<{ ok: boolean }>('/api/auth/callback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, state }),
  });
}

/** Anmeldung mit dem Ticket, das der Bestattung Stranz HUB beim Öffnen mitgibt (#hub_ticket=…). */
export async function hubAnmelden(ticket: string): Promise<void> {
  const r = await holen<{ sitzung: string }>('/api/auth/hub', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ticket }),
  });
  try {
    sessionStorage.setItem(SS_HUB, r.sitzung);
  } catch {
    /* ohne sessionStorage bleibt nur das Cookie */
  }
}

export interface EinteilungDaten {
  einteilungen: { termin: string; personen: EinteilungPerson[] }[];
  darfEinteilen: boolean;
  personen: EinteilungPerson[];
}

export interface EinteilungRecht {
  darf: boolean;
  personen: EinteilungPerson[];
}

export async function termineLaden(): Promise<{ termine: Termin[]; fehler: string[]; einteilung: EinteilungRecht | null }> {
  const [r, e] = await Promise.all([
    holen<{ kalender: { kalender: KalenderEintrag; events: GoogleEvent[] }[]; fehler: string[] }>('/api/termine'),
    holen<EinteilungDaten>('/api/einteilung').catch(() => null),
  ]);
  const personal = new Map(e?.einteilungen.map((x) => [x.termin, x.personen]) ?? []);
  const termine = r.kalender.flatMap((k) =>
    k.events
      .map((ev) => ausGoogleEvent(ev, k.kalender.id, k.kalender.name))
      .filter((t): t is Termin => t !== null)
      .map((t) => personalZuordnen(t, personal)),
  );
  const s = ls();
  if (s) cacheSchreiben(s, benutzer, 'termine', termine);
  return { termine, fehler: r.fehler, einteilung: e ? { darf: e.darfEinteilen, personen: e.personen } : null };
}

/** Zuletzt geladene Termine (für Offline-Betrieb der App). */
export function termineAusCache(): { zeit: Date; termine: Termin[] } | null {
  const s = ls();
  const wer = benutzer || (gespeichertesIch()?.benutzer?.email ?? '').toLowerCase();
  const c = s ? cacheLesen<(Termin & { start: string; ende: string })[]>(s, wer, 'termine') : null;
  if (!c || !Array.isArray(c.daten)) return null;
  return { zeit: new Date(c.zeit), termine: c.daten.map((t) => ({ ...t, start: new Date(t.start), ende: new Date(t.ende) })) };
}

export async function abmelden(): Promise<void> {
  alleCachesLeeren();
  benutzer = '';
  try {
    sessionStorage.removeItem(SS_HUB);
  } catch {
    /* egal */
  }
  await fetch('/api/auth/logout', { method: 'POST' });
}

export const adminLaden = () => holen<AdminDaten>('/api/admin');
export const adminSpeichern = (konfig: Konfiguration) =>
  holen<{ konfig: Konfiguration }>('/api/admin', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(konfig) });

export interface BereitschaftDaten {
  eintraege: Einsatz[];
  darfPlanen: boolean;
  ich: { email: string; name?: string };
  personen: { email: string; name?: string }[];
  /** E-Mails der Personen, mit denen es eine dritte Person braucht. */
  dritter?: string[];
  /** Ich habe die Rolle „Bereitschaft“ (oder die Rolle ist noch niemandem zugewiesen). */
  darfEintragen?: boolean;
  /** Im Hub eingestellt: ich sehe nur meine eigenen Einträge. */
  nurEigene?: boolean;
  darfTelefonplan?: boolean;
  /** Von Planern zusätzlich angesetzte Bereitschaftstage. */
  zusatz?: Zusatztag[];
}

const mitVon = (pfad: string, von?: string) => (von ? `${pfad}${pfad.includes('?') ? '&' : '?'}von=${von}` : pfad);
export const bereitschaftLaden = (von?: string) => mitCache(`bereitschaft:${von ?? ''}`, () => holen<BereitschaftDaten>(mitVon('/api/bereitschaft', von)));
export const bereitschaftEintragen = (e: { email?: string; von: string; bis: string }, ab?: string) =>
  holen<BereitschaftDaten>(mitVon('/api/bereitschaft', ab), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) });
export const bereitschaftAustragen = (id: string, ab?: string) =>
  holen<BereitschaftDaten>(mitVon(`/api/bereitschaft?id=${encodeURIComponent(id)}`, ab), { method: 'DELETE' });
export const zusatztagAnsetzen = (z: Zusatztag, ab?: string) =>
  holen<BereitschaftDaten>(mitVon('/api/bereitschaft', ab), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ zusatztag: z }) });
export const zusatztagEntfernen = (datum: string, ab?: string) =>
  holen<BereitschaftDaten>(mitVon(`/api/bereitschaft?zusatztag=${encodeURIComponent(datum)}`, ab), { method: 'DELETE' });

export interface AbwesenheitDaten {
  ich: { email: string; name?: string };
  darfVerwalten: boolean;
  /** Admin: darf in der Akte Zugang & Rechte (Hub) bearbeiten. */
  admin?: boolean;
  personal: Personal[];
  eintraege: Abwesenheit[];
  personen: { email: string; name?: string }[];
  /** Externe Kräfte (im Hub markiert): kein Urlaubskonto, keine Krankenstatistik. */
  externe?: string[];
}

const jsonInit = (method: string, daten: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(daten) });
export const abwesenheitLaden = () => mitCache('abwesenheit', () => holen<AbwesenheitDaten>('/api/abwesenheit'));
export const abwesenheitEintragen = (e: { email?: string; art: AbwArt; von: string; bis: string; stunden?: number; notiz?: string; genehmigen?: boolean; offen?: boolean }) =>
  holen<AbwesenheitDaten>('/api/abwesenheit', jsonInit('POST', e));
export const abwesenheitEntscheiden = (id: string, status: 'genehmigt' | 'abgelehnt', grund?: string) =>
  holen<AbwesenheitDaten>('/api/abwesenheit?aktion=entscheiden', jsonInit('POST', { id, status, grund }));
export const abwesenheitAendern = (
  id: string,
  x: { art?: AbwArt; von?: string; bis?: string; stunden?: number | null; notiz?: string; status?: Abwesenheit['status']; grund?: string },
) => holen<AbwesenheitDaten>('/api/abwesenheit?aktion=aendern', jsonInit('PUT', { id, ...x }));
export const abwesenheitVerlaengern = (id: string, x: { bis?: string; offen?: boolean }) =>
  holen<AbwesenheitDaten>('/api/abwesenheit?aktion=verlaengern', jsonInit('PUT', { id, ...x }));
export const abwesenheitLoeschen = (id: string) => holen<AbwesenheitDaten>(`/api/abwesenheit?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
const belegAdresse = (id: string, beleg?: string) =>
  `/api/abwesenheit?aktion=beleg&id=${encodeURIComponent(id)}${beleg ? `&beleg=${encodeURIComponent(beleg)}` : ''}`;
export const belegHochladen = (id: string, datei: Blob, name: string) =>
  holen<AbwesenheitDaten>(belegAdresse(id), { method: 'POST', headers: { 'content-type': datei.type, 'x-dateiname': encodeURIComponent(name) }, body: datei });
export const belegEntfernen = (id: string, beleg: string) => holen<AbwesenheitDaten>(belegAdresse(id, beleg), { method: 'DELETE' });
/** Lädt eine Bestätigung als Datei (mit Hub-Sitzung, daher nicht als einfacher Link). */
export async function belegDatei(id: string, beleg: string): Promise<Blob> {
  const headers = new Headers();
  const hub = hubSitzung();
  if (hub) headers.set('authorization', `Bearer ${hub}`);
  let res: Response;
  try {
    res = await fetch(belegAdresse(id, beleg), { credentials: 'same-origin', headers });
  } catch {
    throw new OfflineFehler();
  }
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { fehler?: string };
    throw new Error(d.fehler ?? `Fehler ${res.status}`);
  }
  return res.blob();
}
/** Eigene Akte: nur geänderte, selbst pflegbare Felder (null = leeren). */
export const akteSelbstSpeichern = (akte: Record<string, unknown>) => holen<AbwesenheitDaten>('/api/abwesenheit?aktion=selbst', jsonInit('PUT', { akte }));
export const personalSpeichern = (personal: Personal[]) => holen<AbwesenheitDaten>('/api/abwesenheit?aktion=personal', jsonInit('PUT', { personal }));
/** Ändert eine Person auf Basis der frisch geladenen Liste (keine veralteten Stände anderer Personen mitschicken). */
export async function personAendern(email: string, aenderung: Partial<Personal> | ((frisch: Personal) => Partial<Personal>)) {
  const d = await holen<AbwesenheitDaten>('/api/abwesenheit');
  return personalSpeichern(d.personal.map((p) => (p.email === email ? { ...p, ...(typeof aenderung === 'function' ? aenderung(p) : aenderung) } : p)));
}
export const altdatenImportieren = (daten: { personal: Personal[]; abwesenheiten: (Pick<Abwesenheit, 'email' | 'art' | 'von' | 'bis'> & Partial<Pick<Abwesenheit, 'status' | 'stunden' | 'notiz'>>)[] }) =>
  holen<AbwesenheitDaten>('/api/abwesenheit?aktion=import', jsonInit('POST', daten));

export const einteilungSpeichern = (termin: string, personen: string[]) =>
  holen<{ termin: string; personen: EinteilungPerson[] }>('/api/einteilung', jsonInit('PUT', { termin, personen }));
/** Personal für den Ablauf eines Falls an einem Tag. */
export const ablaufSpeichern = (fall: string, tag: string, personen: string[]) =>
  holen<{ termin: string; personen: EinteilungPerson[] }>('/api/einteilung', jsonInit('PUT', { fall, tag, personen }));

export async function terminAnlegen(t: NeuerTermin): Promise<Termin> {
  const r = await holen<{ kalender: KalenderEintrag; event: GoogleEvent }>('/api/termin', jsonInit('POST', t));
  const termin = ausGoogleEvent(r.event, r.kalender.id, r.kalender.name);
  if (!termin) throw new Error('Termin konnte nicht gelesen werden');
  return termin;
}

export async function terminAendern(id: string, t: NeuerTermin, serie = false): Promise<Termin> {
  const r = await holen<{ kalender: KalenderEintrag; event: GoogleEvent }>(`/api/termin?id=${encodeURIComponent(id)}${serie ? '&serie=1' : ''}`, jsonInit('PUT', t));
  const termin = ausGoogleEvent(r.event, r.kalender.id, r.kalender.name);
  if (!termin) throw new Error('Termin konnte nicht gelesen werden');
  return termin;
}

export const terminLoeschen = (id: string, serie = false) => holen<{ ok: boolean }>(`/api/termin?id=${encodeURIComponent(id)}${serie ? '&serie=1' : ''}`, { method: 'DELETE' });

export type ChecklistenStand = Record<string, { von: string; zeit: string }>;
export type FallAbschluesse = Record<string, { von: string; zeit: string }>;
export const fallAbschluesseLaden = () => mitCache('fall-abschluss', () => holen<{ abgeschlossen: FallAbschluesse }>('/api/fall-abschluss'));
export const fallAbschliessen = (fall: string, abgeschlossen: boolean) => holen<{ abgeschlossen: FallAbschluesse }>('/api/fall-abschluss', jsonInit('PUT', { fall, abgeschlossen }));
export const checklisteLaden = (id: string) => holen<{ erledigt: ChecklistenStand }>(`/api/checkliste?id=${encodeURIComponent(id)}`);
export const checklistePunkt = (id: string, punkt: string, erledigt: boolean) => holen<{ erledigt: ChecklistenStand }>('/api/checkliste', jsonInit('PUT', { id, punkt, erledigt }));

/* Zeitkonten (Überstunden, Auszahlung, Fehltage je Monat) für die Buchhaltung. */
export const zeitkontoLaden = () => mitCache('zeitkonto', () => holen<ZeitkontoDaten>('/api/zeitkonto'));
export const zeitkontoSpeichern = (eintraege: MonatsEintrag[]) => holen<ZeitkontoDaten>('/api/zeitkonto', jsonInit('PUT', { eintraege }));
export const zeitkontoEntwurf = (entwuerfe: MonatsEntwurf[]) => holen<ZeitkontoDaten>('/api/zeitkonto', jsonInit('PUT', { entwuerfe }));
const BRIEFPAPIER = '/api/zeitkonto?aktion=briefpapier';
let briefpapierCache: Promise<Blob | null> | null = null;
/** Briefpapier für den PDF-Hintergrund (null, wenn keines hinterlegt). */
export function briefpapierDatei(): Promise<Blob | null> {
  if (!briefpapierCache) {
    const headers = new Headers();
    const hub = hubSitzung();
    if (hub) headers.set('authorization', `Bearer ${hub}`);
    briefpapierCache = fetch(BRIEFPAPIER, { credentials: 'same-origin', headers })
      .then((r) => (r.ok ? r.blob() : null))
      .catch(() => null);
    void briefpapierCache.then((b) => b || (briefpapierCache = null));
  }
  return briefpapierCache;
}
export const briefpapierHochladen = (datei: Blob) => {
  briefpapierCache = null;
  return holen<{ briefpapier: boolean }>(BRIEFPAPIER, { method: 'PUT', headers: { 'content-type': datei.type || 'application/octet-stream' }, body: datei });
};
export const briefpapierEntfernen = () => {
  briefpapierCache = null;
  return holen<{ briefpapier: boolean }>(BRIEFPAPIER, { method: 'DELETE' });
};
export const zeitkontoEinstellungen = (einstellungen: ZeitkontoEinstellungen) => holen<ZeitkontoDaten>('/api/zeitkonto', jsonInit('PUT', { einstellungen }));
export const berichtArchivLaden = () => holen<{ archiv: BerichtArchiv[] }>('/api/zeitkonto?aktion=archiv').then((r) => r.archiv);
export const berichtArchivieren = (monat: string) =>
  holen<{ archiv: BerichtArchiv[] }>('/api/zeitkonto?aktion=archiv', jsonInit('POST', { monat })).then((r) => r.archiv);
export const berichtArchivEntfernen = (b: Pick<BerichtArchiv, 'monat' | 'id'>) =>
  holen<{ archiv: BerichtArchiv[] }>(`/api/zeitkonto?aktion=archiv&monat=${encodeURIComponent(b.monat)}&id=${encodeURIComponent(b.id)}`, { method: 'DELETE' }).then((r) => r.archiv);
export const zeitkontoLoeschen = (email: string, monat: string) =>
  holen<ZeitkontoDaten>(`/api/zeitkonto?email=${encodeURIComponent(email)}&monat=${encodeURIComponent(monat)}`, { method: 'DELETE' });

/* ── Telefondienst ── */
export interface TelefonDaten {
  mitschriften: Mitschrift[];
  darfTelefon: boolean;
  darfAbholen: boolean;
  admin: boolean;
  bereitschaft: { email: string; name?: string; telefon?: string }[];
  /** Nur wenn gerade niemand Bereitschaft hat: nächste Schicht ab `ab` (JJJJ-MM-TTTHH:MM). */
  bereitschaftNaechste?: { ab: string; personen: { email: string; name?: string; telefon?: string }[] };
  kuehlraeume: string[];
  /** Vom Admin angelegte Kühlräume (Schnellauswahl). */
  kuehlraeumeFest?: string[];
  aerzte?: Arzt[];
  faelle?: { name: string; zuletzt: string; aktiv: boolean }[];
  ich: { email: string; name?: string };
  telefonJetzt?: TelSegment | null;
  neu?: string;
  offlineStand?: number;
}
const telAdresse = (p: Record<string, string> = {}) => `/api/telefon${Object.keys(p).length ? `?${new URLSearchParams(p)}` : ''}`;
export const telefonLaden = () => mitCache('telefon', () => holen<TelefonDaten>(telAdresse()));
export const mitschriftAnlegen = (d: Record<string, unknown>) => holen<TelefonDaten>(telAdresse(), jsonInit('POST', d));
export const mitschriftAendern = (id: string, d: Record<string, unknown>) => holen<TelefonDaten>(telAdresse({ id }), jsonInit('PUT', d));
export const mitschriftAktion = (id: string, aktion: 'uebergeben' | 'abholung' | 'erledigt', d: Record<string, unknown> = {}) =>
  holen<TelefonDaten>(telAdresse({ id, aktion }), jsonInit('POST', d));
export const aerzteFestlegen = (liste: Arzt[]) => holen<TelefonDaten>(telAdresse({ aktion: 'aerzte' }), jsonInit('POST', { liste }));
export const kuehlraeumeFestlegen = (liste: string[]) => holen<TelefonDaten>(telAdresse({ aktion: 'kuehlraeume' }), jsonInit('POST', { liste }));
export const mitschriftEntfernen = (id: string) => holen<TelefonDaten>(telAdresse({ id }), { method: 'DELETE' });
export const aufnahmeHochladen = (id: string, datei: Blob) =>
  holen<TelefonDaten>(telAdresse({ id, aktion: 'aufnahme' }), { method: 'POST', headers: { 'content-type': datei.type.split(';')[0] }, body: datei });
export const aufnahmeEntfernen = (id: string) => holen<TelefonDaten>(telAdresse({ id, aktion: 'aufnahme' }), { method: 'DELETE' });
export const papierHochladen = (id: string, datei: Blob, name: string) =>
  holen<TelefonDaten>(telAdresse({ id, aktion: 'papier' }), { method: 'POST', headers: { 'content-type': datei.type.split(';')[0], 'x-dateiname': encodeURIComponent(name) }, body: datei });
export const papierEntfernen = (id: string, papier: string) => holen<TelefonDaten>(telAdresse({ id, aktion: 'papier', papier }), { method: 'DELETE' });
export const papierDatei = (id: string, papier: string) => telDatei(telAdresse({ id, aktion: 'papier', papier }));
export const aufnahmeDatei = (id: string) => telDatei(telAdresse({ id, aktion: 'aufnahme' }));
async function telDatei(adresse: string): Promise<Blob> {
  const headers = new Headers();
  const hub = hubSitzung();
  if (hub) headers.set('authorization', `Bearer ${hub}`);
  let res: Response;
  try {
    res = await fetch(adresse, { credentials: 'same-origin', headers });
  } catch {
    throw new OfflineFehler();
  }
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { fehler?: string };
    throw new Error(d.fehler ?? `Fehler ${res.status}`);
  }
  return res.blob();
}

/* ── Telefonbereitschaft ── */
export interface TelefonplanDaten {
  eintraege: TelEinsatz[];
  muster: TelMuster[];
  kernzeiten?: Kernzeiten;
  darfPlanen: boolean;
  darfEintragen: boolean;
  ich: { email: string; name?: string };
  personen: { email: string; name?: string }[];
  jetzt: TelSegment | null;
  offlineStand?: number;
}
const tpAdresse = (von: string, p: Record<string, string> = {}) => `/api/telefonplan?${new URLSearchParams({ von, ...p })}`;
export const telefonplanLaden = (von: string) => mitCache(`telefonplan:${von}`, () => holen<TelefonplanDaten>(tpAdresse(von)));
export const telefonplanEintragen = (von: string, e: { email?: string; von: string; bis: string }) => holen<TelefonplanDaten>(tpAdresse(von), jsonInit('POST', e));
export const telefonplanAustragen = (von: string, id: string) => holen<TelefonplanDaten>(tpAdresse(von, { id }), { method: 'DELETE' });
export const telMusterSpeichern = (von: string, m: Partial<TelMuster>) => holen<TelefonplanDaten>(tpAdresse(von, { aktion: 'muster' }), jsonInit('POST', m));
export const telMusterLoeschen = (von: string, id: string) => holen<TelefonplanDaten>(tpAdresse(von, { aktion: 'muster', id }), { method: 'DELETE' });
export const telKernSpeichern = (von: string, k: Kernzeiten) => holen<TelefonplanDaten>(tpAdresse(von, { aktion: 'kernzeiten' }), jsonInit('POST', k));

/** Zugang & Rechte aus dem Hub für die Personalakte (nur Admins). */
export interface Zugang {
  benutzer: Benutzer | null;
  gruppen: { id: string; name: string }[];
  pin: boolean;
}
export const zugangLaden = (email: string) => holen<Zugang>(`/api/zugang?email=${encodeURIComponent(email)}`);
export const zugangSpeichern = (email: string, x: Record<string, unknown>) => holen<Zugang>('/api/zugang', jsonInit('PUT', { ...x, email }));
