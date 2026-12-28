import { describe, expect, it } from 'vitest';
import type { Abwesenheit, Personal } from './abwesenheit';
import { altEintraegeLesen, berichtCsv, berichtNachtrag, entwurfPruefen, nachtragCsv, nachtragText, nachtragWerte, berichtGleich, berichtHinweis, andauerndText, zeitausgleich, berichtZeile, imBericht, kalenderTage, monatPlus, monatsbericht, uebertrag, zeitkontoPruefen, type MonatsEintrag, type ZeitkontoDaten } from './zeitkonto';

const p = (email: string, name: string, gruppe?: string, x: Partial<Personal> = {}): Personal => ({ email, name, gruppe, eintritt: '2024-01-01', tage: [8, 8, 8, 8, 8, 0, 0], ...x });
const abw = (email: string, art: Abwesenheit['art'], von: string, bis: string, x: Partial<Abwesenheit> = {}): Abwesenheit => ({ id: von + art, email, art, von, bis, status: art === 'krank' ? 'gemeldet' : 'genehmigt', ...x });

describe('zeitkonto', () => {
  it('monatPlus über Jahresgrenzen', () => {
    expect(monatPlus('2026-12', 1)).toBe('2027-01');
    expect(monatPlus('2026-01', -1)).toBe('2025-12');
  });

  it('zählt Fehltage nur an Arbeitstagen, ohne Feiertage, abgelehnte nicht', () => {
    const a = p('a@x.at', 'A');
    const l = [
      abw('a@x.at', 'urlaub', '2026-10-23', '2026-10-27'), // Fr, Sa, So, Mo, Di(26. Nationalfeiertag) -> Fr + Di 27. = 3? 23 Fr, 26 Mo Feiertag, 27 Di
      abw('a@x.at', 'krank', '2026-10-05', '2026-10-06'),
      abw('a@x.at', 'pflege', '2026-10-12', '2026-10-12'),
      abw('a@x.at', 'za', '2026-10-13', '2026-10-13', { stunden: 4 }),
      abw('a@x.at', 'urlaub', '2026-10-01', '2026-10-02', { status: 'abgelehnt' }),
      abw('b@x.at', 'krank', '2026-10-01', '2026-10-30'),
      abw('a@x.at', 'krank', '2026-09-29', '2026-10-01'),
    ];
    expect(kalenderTage(a, l, '2026-10')).toEqual({ kr: 3, ur: 2, so: 1, za: 0.5 });
  });

  it('Übertrag = Start-Saldo + frühere (neu − ausbezahlt) ab „Überstunden ab“', () => {
    const a = p('a@x.at', 'A', undefined, { ueStartSaldo: 10, ueAbMonat: '2026-03' });
    const e = [
      { email: 'a@x.at', monat: '2026-02', ue: 50, ueAusb: 0, kr: 0, ur: 0, so: 0 },
      { email: 'a@x.at', monat: '2026-03', ue: 5, ueAusb: 2, kr: 0, ur: 0, so: 0 },
      { email: 'a@x.at', monat: '2026-04', ue: 1.25, ueAusb: 0, kr: 0, ur: 0, so: 0 },
      { email: 'a@x.at', monat: '2026-05', ue: 9, ueAusb: 9, kr: 0, ur: 0, so: 0 },
    ];
    expect(uebertrag(a, e, '2026-05')).toBe(14.25);
  });

  it('Monatsbericht wie Vorlage: Gruppen, Fehltage aus Folgemonat, Saldo, nur abgeschlossene', () => {
    const personal = [p('m@x.at', 'Marie', 'Büro'), p('k@x.at', 'Kevin', 'Außenteam'), p('s@x.at', 'Sam'), p('o@x.at', 'Offen', 'Büro')];
    const d: ZeitkontoDaten = {
      einstellungen: { verschiebungUe: 0, verschiebungAbw: 1 },
      eintraege: [
        { email: 'm@x.at', monat: '2026-09', ue: 12.25, ueAusb: 15, kr: 0, ur: 0, so: 0 },
        { email: 'k@x.at', monat: '2026-09', ue: 22.5, ueAusb: 22.5, kr: 1, ur: 0, so: 0 },
        { email: 's@x.at', monat: '2026-09', ue: 0, ueAusb: 0, kr: 0, ur: 0, so: 0 },
      ],
    };
    const l = [abw('k@x.at', 'krank', '2026-10-05', '2026-10-08'), abw('m@x.at', 'urlaub', '2026-09-07', '2026-09-08')];
    const b = monatsbericht(personal, l, d, '2026-09');
    expect(b.map((g) => g.gruppe)).toEqual(['Außenteam', 'Büro', 'Standard']);
    expect(b[0].zeilen[0]).toMatchObject({ name: 'Kevin', neu: 22.5, ausbezahlt: 22.5, saldo: 0, kr: 5 });
    expect(b[1].zeilen).toHaveLength(1);
    expect(b[1].zeilen[0]).toMatchObject({ saldo: -2.75, ur: 0 });
    expect(berichtHinweis('2026-09', d.einstellungen)).toContain('Überstunden sind aus Monat 09/2026 | Fehltage (Urlaub/Krank/ZA) aus Monat 10/2026');
    const csv = berichtCsv(b);
    expect(csv.startsWith('\ufeffGruppe;Name;Monat')).toBe(true);
    expect(csv).toContain('Büro;Marie;09/2026;0;12,25;15;0;-2,75;0;0;0');
  });

  it('prüft Daten und liest Einträge des alten Programms', () => {
    const d = zeitkontoPruefen({ eintraege: [{ email: 'A@x.at', monat: '2026-09', ue: '3' }, { email: 'a@x.at', monat: '2026-09', ue: 4 }, { email: 'x', monat: '2026-09' }, { email: 'b@x.at', monat: '2026-13' }], einstellungen: { verschiebungAbw: 5 } });
    expect(d.eintraege).toEqual([{ email: 'a@x.at', monat: '2026-09', ue: 0, ueAusb: 0, kr: 0, ur: 0, so: 0 }]);
    expect(d.einstellungen).toEqual({ verschiebungUe: 0, verschiebungAbw: 1 });
    const alt = altEintraegeLesen({ eintraege: [{ m_id: '1', jahr: '2026', monat: '9', ue: '14,5', ue_ausb: 14.5, kr: 0, ur: 1, so: 1 }, { m_id: '1', jahr: 'x', monat: '1' }] });
    expect(alt.get('1')).toEqual([{ monat: '2026-09', ue: 14.5, ueAusb: 14.5, kr: 0, ur: 1, so: 1 }]);
  });
});

describe('Berichtsarchiv', () => {
  it('erkennt gleichen Stand', () => {
    const e = { verschiebungUe: 0, verschiebungAbw: 1 };
    const g = [{ gruppe: 'Standard', zeilen: [] }];
    expect(berichtGleich({ einstellungen: e, gruppen: g }, { einstellungen: { ...e }, gruppen: [{ gruppe: 'Standard', zeilen: [] }] })).toBe(true);
    expect(berichtGleich({ einstellungen: e, gruppen: g }, { einstellungen: { ...e, verschiebungAbw: 0 }, gruppen: g })).toBe(false);
  });

  it('Entwurf prüfen: nur gültige Werte, Grenzen, leere Werte erlaubt', () => {
    expect(entwurfPruefen({ email: 'A@x.at ', monat: '2026-10', werte: { ue: 3.333, kr: 99, ur: 'x', so: NaN, foo: 1 } })).toEqual({ email: 'a@x.at', monat: '2026-10', werte: { ue: 3.33, kr: 62 } });
    expect(entwurfPruefen({ email: 'a@x.at', monat: '2026-10' })).toEqual({ email: 'a@x.at', monat: '2026-10', werte: {} });
    expect(entwurfPruefen({ email: 'x', monat: '2026-10' })).toBeNull();
    expect(entwurfPruefen({ email: 'a@x.at', monat: '2026-13' })).toBeNull();
  });

  it('Entwürfe zählen nicht im Bericht', () => {
    const d: ZeitkontoDaten = { eintraege: [], einstellungen: { verschiebungUe: 0, verschiebungAbw: 0 }, entwuerfe: [{ email: 'a@x.at', monat: '2026-10', werte: { ue: 5 } }] };
    expect(monatsbericht([p('a@x.at', 'Anna')], [], d, '2026-10')).toEqual([]);
  });

  it('Eintritt im Folgemonat: im Bericht, wenn Fehltage aus dem Folgemonat kommen', () => {
    const neu = p('n@x.at', 'Neu', undefined, { eintritt: '2026-12-01' });
    expect(imBericht(neu, '2026-11', { verschiebungUe: 0, verschiebungAbw: 1 })).toBe(true);
    expect(imBericht(neu, '2026-11', { verschiebungUe: 0, verschiebungAbw: 0 })).toBe(false);
    expect(imBericht(neu, '2026-10', { verschiebungUe: 0, verschiebungAbw: 1 })).toBe(false);
    const alt = p('a@x.at', 'Alt', undefined, { austritt: '2026-11-30' });
    expect(imBericht(alt, '2026-11', { verschiebungUe: 0, verschiebungAbw: 1 })).toBe(true);
  });

  it('Nachtrag: nachträglicher Krankenstand, neu abgeschlossene und entfallene Mitarbeiter', () => {
    const d: ZeitkontoDaten = {
      eintraege: [
        { email: 'a@x.at', monat: '2026-10', ue: 2, ueAusb: 0, kr: 0, ur: 0, so: 0 },
        { email: 'b@x.at', monat: '2026-10', ue: 1, ueAusb: 0, kr: 0, ur: 0, so: 0 },
      ],
      einstellungen: { verschiebungUe: 0, verschiebungAbw: 0 },
    };
    const leute = [p('a@x.at', 'Anna'), p('b@x.at', 'Bert'), p('c@x.at', 'Cora')];
    const versendet = monatsbericht(leute, [], d, '2026-10');
    expect(berichtNachtrag(versendet, versendet)).toEqual([]);
    const spaeter = monatsbericht(leute, [abw('a@x.at', 'krank', '2026-10-28', '2026-10-30')], { ...d, eintraege: [d.eintraege[0], { email: 'c@x.at', monat: '2026-10', ue: 4, ueAusb: 0, kr: 0, ur: 0, so: 0 }] }, '2026-10');
    const n = berichtNachtrag(versendet, spaeter);
    expect(n.map((z) => [z.name, z.felder])).toEqual([
      ['Anna', ['kr']],
      ['Cora', ['uebertrag', 'neu', 'ausbezahlt', 'za', 'saldo', 'kr', 'ur', 'so']],
      ['Bert', ['uebertrag', 'neu', 'ausbezahlt', 'za', 'saldo', 'kr', 'ur', 'so']],
    ]);
    expect(nachtragText(n[0])).toBe('Kr. 0 → 3');
    expect(nachtragText(n[1])).toBe('neu im Bericht');
    expect(nachtragText(n[2])).toBe('entfällt');
    expect(nachtragWerte(n[0])).toEqual(['Anna', '10', '0', '2', '0', '0', '2', '0 → 3', '0', '0']);
    expect(nachtragWerte(n[2])[0]).toBe('Bert (entfällt)');
    const csv = nachtragCsv(n).split('\r\n');
    expect(csv[1]).toBe('Standard;Anna;10/2026;Kr. 0 → 3;0;2;0;0;2;3;0;0');
    expect(csv[3]).toBe('Standard;Bert;10/2026;entfällt;;;;;;;;');
  });
});


describe('andauerndText', () => {
  const a = (x: Partial<Abwesenheit>): Abwesenheit => ({ id: '1', email: 'a@x.at', art: 'krank', von: '2026-11-17', bis: '2026-11-20', status: 'gemeldet', erstellt: 0, ...x }) as Abwesenheit;
  it('meldet Krankenstand bis auf Weiteres und Urlaub über das Monatsende', () => {
    expect(andauerndText({ email: 'a@x.at' }, [a({ offen: true })], '2026-11')).toBe('Krankenstand dauert an (seit 17.11.)');
    expect(andauerndText({ email: 'a@x.at' }, [a({ art: 'urlaub', status: 'genehmigt', bis: '2026-12-05' })], '2026-11')).toBe('Urlaub dauert an bis 5.12.');
    expect(andauerndText({ email: 'a@x.at' }, [a({})], '2026-11')).toBeUndefined();
    expect(andauerndText({ email: 'a@x.at' }, [a({ art: 'urlaub', status: 'genehmigt', von: '2026-11-25', bis: '2026-12-05' }), a({ offen: true })], '2026-11')).toBe(
      'Krankenstand dauert an (seit 17.11.) · Urlaub dauert an bis 5.12.',
    );
    expect(andauerndText({ email: 'a@x.at' }, [a({ art: 'urlaub', status: 'beantragt', bis: '2026-12-05' })], '2026-11')).toBeUndefined();
  });
});

describe('zeitausgleich', () => {
  const p = { email: 'a@x.at', name: 'Anna', eintritt: '2020-01-01', tage: [8, 8, 8, 8, 8, 0, 0], ueStartSaldo: 10, ueAbMonat: '2026-01' } as Personal;
  const za = (id: string, von: string, bis = von, x: Partial<Abwesenheit> = {}): Abwesenheit => ({ id, email: 'a@x.at', art: 'za', von, bis, status: 'genehmigt', ...x }) as Abwesenheit;
  const d = (eintraege: MonatsEintrag[] = []): ZeitkontoDaten => ({ eintraege, einstellungen: { verschiebungUe: 0, verschiebungAbw: 1 } });
  const e = (monat: string, x: Partial<MonatsEintrag> = {}): MonatsEintrag => ({ email: 'a@x.at', monat, ue: 0, ueAusb: 0, kr: 0, ur: 0, so: 0, ...x });
  it('zieht genommenen ZA im offenen Monat vom Saldo ab, nur bis heute', () => {
    const abw = [za('1', '2026-11-16'), za('2', '2026-11-17', '2026-11-17', { stunden: 4 }), za('3', '2026-11-27')];
    expect(zeitausgleich(p, abw, d(), '2026-10', '2026-11-20')).toEqual({ za: 12, zaTage: ['1|2026-11-16', '2|2026-11-17'] });
    expect(berichtZeile(p, abw, d(), '2026-10', '2026-11-20')).toMatchObject({ za: 12, saldo: -2 });
  });
  it('ZA nach dem Abschluss zählt im Folgemonat, abgeschlossene Monate bleiben fest', () => {
    const abw = [za('1', '2026-11-16'), za('3', '2026-11-27')];
    const zu = d([e('2026-10', { za: 8, zaTage: ['1|2026-11-16'] })]);
    expect(zeitausgleich(p, abw, zu, '2026-10', '2026-12-05')).toEqual({ za: 8, zaTage: ['1|2026-11-16'] });
    expect(zeitausgleich(p, abw, zu, '2026-11', '2026-12-05').za).toBe(8);
    expect(berichtZeile(p, abw, zu, '2026-11', '2026-12-05')).toMatchObject({ uebertrag: 2, za: 8, saldo: -6 });
    // Vor der Umstellung abgeschlossene Monate (ohne zaTage) werden nicht nachträglich abgezogen.
    expect(zeitausgleich(p, abw, d([e('2026-10')]), '2026-11', '2026-12-05').za).toBe(0);
  });
});

describe('zeitausgleich ohne Doppelabzug', () => {
  const p = { email: 'a@x.at', name: 'Anna', eintritt: '2020-01-01', tage: [8, 8, 8, 8, 8, 0, 0] } as Personal;
  const abw = [{ id: '1', email: 'a@x.at', art: 'za', von: '2026-11-16', bis: '2026-11-16', status: 'genehmigt' } as Abwesenheit];
  it('wieder geöffneter Monat zieht schon im Folgemonat abgezogenen ZA nicht erneut ab', () => {
    const d: ZeitkontoDaten = { eintraege: [{ email: 'a@x.at', monat: '2026-09', ue: 0, ueAusb: 0, kr: 0, ur: 0, so: 0, zaTage: [] }, { email: 'a@x.at', monat: '2026-11', ue: 0, ueAusb: 0, kr: 0, ur: 0, so: 0, za: 8, zaTage: ['1|2026-11-16'] }], einstellungen: { verschiebungUe: 0, verschiebungAbw: 1 } };
    expect(zeitausgleich(p, abw, d, '2026-10', '2026-12-05').za).toBe(0);
  });
});
