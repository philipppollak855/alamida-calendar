import type { Config } from '@netlify/functions';
import { ARTEN, darfVerwalten, wartet } from '../../src/shared/abwesenheit';
import { abwesendHeute, bereitschaftHeute, heuteText, ortszeit, termineHeute, type HeuteHinweis } from '../../src/shared/heute';
import { darfKalender, darfSehen, sichtFuer } from '../../src/shared/rechte';
import { terminSichtbar } from '../../src/shared/neuerTermin';
import { KATEGORIEN, kategorieAus, type GoogleEvent } from '../../src/planung/planungLogic';
import { alleKalender } from '../lib/kalender';
import { darfAbholen, darfTelefon, fallFuerMich, titel } from '../../src/shared/telefon';
import { belegung, darfTelefonplan } from '../../src/shared/telefonplan';
import { ausText, darfPlanen, plusTage } from '../../src/shared/bereitschaft';
import { abwesenheitenLaden, angemeldetOderHub, bereitschaftLaden, einteilungenLaden, env, googleGet, json, mitschriftenLaden, personalLaden, telefonJetztLaden, telMusterLaden, telPlanLaden } from '../lib/server';

/** Tagesübersicht für das Dashboard im Hub: heutige Termine, Bereitschaft, Abwesenheiten – gefiltert nach den Rechten der Person. */
export default async (req: Request) => {
  const a = await angemeldetOderHub(req);
  if (!a) return json({ fehler: 'nicht angemeldet' }, 401);
  if (!a.rechte.freigeschaltet) return json({ fehler: 'kein Zugriff' }, 403);

  const origin = new URL(req.url).origin;
  const ich = a.sitzung.email.toLowerCase();
  const heute = heuteText();
  const jetzt = Date.now();
  const verwalter = darfVerwalten(a.rechte, a.konfig);
  const sicht = sichtFuer(a.rechte, a.konfig);

  const kalender = (await alleKalender(a.konfig, env('CALENDAR_IDS'))).filter((k) => darfKalender(a.rechte, k.id));
  const [ergebnisse, einsaetze, abwesenheiten, personal, einteilungen] = await Promise.all([
    Promise.allSettled(
      kalender.map(async (k) => {
        const r = await googleGet<{ items?: GoogleEvent[] }>(`/calendars/${encodeURIComponent(k.id)}/events`, {
          timeMin: new Date(jetzt - 36 * 3_600_000).toISOString(),
          timeMax: new Date(jetzt + 36 * 3_600_000).toISOString(),
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '250',
        });
        return (r.items ?? [])
          .map((event) => ({ kalenderId: k.id, event, kategorie: kategorieAus(event) }))
          .filter((x) => darfSehen(a.rechte, k.id, x.kategorie) && terminSichtbar(a.rechte, x.event.extendedProperties?.private));
      }),
    ),
    bereitschaftLaden(heute).catch(() => []),
    abwesenheitenLaden().catch(() => []),
    personalLaden().catch(() => []),
    einteilungenLaden().catch(() => []),
  ]);
  const [telPlan, telMuster] = await Promise.all([telPlanLaden(heute).catch(() => []), telMusterLaden().catch(() => [])]);

  const namen = new Map<string, string>([...a.konfig.benutzer.map((b) => [b.email, b.name ?? ''] as [string, string]), ...personal.map((p) => [p.email, p.name] as [string, string])]);
  const termine = termineHeute(
    ergebnisse.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    heute,
    ich,
    origin,
    new Map(einteilungen.map((e) => [e.termin, e.personen])),
  ).filter((t) => sicht.termine !== 'eigene' || t.meins).map((t) => {
    const symbol = KATEGORIEN[t.kategorie as keyof typeof KATEGORIEN]?.symbol;
    // Agent-Titel beginnen schon mit dem Symbol („🚐 Abholung …“) – im Dashboard nicht doppelt zeigen.
    return { ...t, symbol, titel: symbol && t.titel.startsWith(symbol) ? t.titel.slice(symbol.length).trim() : t.titel };
  });

  const hinweise: HeuteHinweis[] = [];
  if (verwalter) {
    const offen = abwesenheiten.filter(wartet);
    const n = offen.length;
    const arten = [...new Set(offen.map((e) => ARTEN[e.art].label))].join(', ');
    if (n) hinweise.push({ text: `${n} offene${n === 1 ? 'r' : ''} Antr${n === 1 ? 'ag' : 'äge'} (${arten})`, ziel: `${origin}/abwesenheit?antraege=1` });
  }

  const personen = a.konfig.benutzer.map((b) => ({ email: b.email.toLowerCase(), rollen: b.rollen }));
  const telefon = darfTelefon(a.rechte, personen);
  // „Telefondienst nur während Bereitschaft“: außerhalb des eigenen Dienstes auch keine Fälle auf der Startseite.
  const jetztText = ortszeit(new Date());
  const imDienst =
    !sicht.telefonNurBereitschaft ||
    einsaetze.some((e) => e.email === ich && e.von <= jetztText && e.bis > jetztText) ||
    (await telefonJetztLaden().catch(() => null))?.email === ich;
  if (darfAbholen(a.rechte, personen) && imDienst) {
    const tel = await mitschriftenLaden().catch(() => []);
    for (const m of tel.filter((x) => x.status === 'uebergeben' && fallFuerMich(x, ich, telefon)).slice(0, 5))
      hinweise.push({ text: `🚐 Abholung offen: ${titel(m)}${m.ort ? ` – ${m.ort}` : ''}`, ziel: `${origin}/telefon?id=${encodeURIComponent(m.id)}` });
    if (telefon) {
      const offen = tel.filter((x) => x.status === 'offen').length;
      if (offen) hinweise.push({ text: `📞 ${offen} offene Telefonnotiz${offen === 1 ? '' : 'en'}`, ziel: `${origin}/telefon` });
    }
  }

  return json({
    datum: heute,
    eintraege: [...termine, ...bereitschaftHeute(sicht.bereitschaft === 'eigene' && !darfPlanen(a.rechte, a.konfig) ? einsaetze.filter((e) => e.email === ich) : einsaetze, heute, ich, origin, namen),
      ...(darfTelefonplan(a.rechte, a.konfig, personen) ? belegung(telPlan, telMuster, ausText(heute), plusTage(ausText(heute), 1)).map((s) => ({
        art: 'bereitschaft' as const,
        id: `tel-${s.id}`,
        titel: `Telefon: ${s.name || namen.get(s.email) || s.email}`,
        von: s.von,
        bis: s.bis,
        symbol: '📞',
        meins: s.email === ich,
        ziel: `${origin}/bereitschaft`,
      })) : []), ...abwesendHeute(abwesenheiten, heute, ich, verwalter, origin, namen)],
    hinweise,
    fehler: ergebnisse.flatMap((r, i) => (r.status === 'rejected' ? [`${kalender[i].name}: ${(r.reason as Error).message}`] : [])),
  });
};

export const config: Config = { path: '/api/heute', method: ['GET'] };
