using System.Globalization;
using System.Text.RegularExpressions;

namespace Alamida.Calendar.Profiles;

/// <summary>
/// FileMaker-Zeilen für Überführungsorte (Termine-Layout, Alamida 9.2.1).
/// Zeile 1 = UI „Abholung“, Zeilen 2..n = weitere Überführungen/Kremation (Typ aus Orten).
/// </summary>
public static class AlamidaEtappenFields
{
    public const int DefaultMaxEtappen = 6;

    public static IEnumerable<(string RouteKey, string DatumKey)> MappingKeys(int maxEtappen = DefaultMaxEtappen)
    {
        yield return ("ueberfuehrungText", "abholungAm");
        for (var n = 2; n <= maxEtappen; n++)
            yield return ($"ueberfuehrung{n}Text", $"abholung{n}Am");
    }

    /// <summary>Uhrzeit-Feld der Zeile (ab Alamida 9.4.4 „Termin_Überführung{n}_Zeit“).</summary>
    public static string ZeitKey(int nummer) => nummer == 1 ? "abholungZeit" : $"abholung{nummer}Zeit";

    public static string RouteAutomationId(int nummer) =>
        $"Field: sfl 2::Termin_Überführung{nummer}_Text";

    public static string DatumAutomationId(int nummer) =>
        $"Field: sfl 2::Termin_Überführung{nummer}_Datum";

    public static List<(string? RouteText, string? Datum)> CollectRohdaten(
        IReadOnlyDictionary<string, string?> fields,
        int maxEtappen = DefaultMaxEtappen)
    {
        var list = new List<(string? RouteText, string? Datum)>(maxEtappen);
        var nummer = 0;
        foreach (var (routeKey, datumKey) in MappingKeys(maxEtappen))
        {
            nummer++;
            list.Add((fields.GetValueOrDefault(routeKey),
                MitUhrzeit(fields.GetValueOrDefault(datumKey), fields.GetValueOrDefault(ZeitKey(nummer)))));
        }
        return list;
    }

    private static readonly Regex Uhrzeit = new(@"^(\d{1,2})[:\.](\d{2})", RegexOptions.Compiled);

    /// <summary>„16.11.2026“ + „08:00 Uhr“ → „16.11.2026 08:00“; ohne gültige Uhrzeit bleibt das Datum unverändert.</summary>
    public static string? MitUhrzeit(string? datum, string? zeit)
    {
        if (string.IsNullOrWhiteSpace(datum) || datum.Contains(':') || string.IsNullOrWhiteSpace(zeit)) return datum;
        var m = Uhrzeit.Match(zeit.Trim());
        if (!m.Success) return datum;
        var h = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
        var min = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
        return h > 23 || min > 59 ? datum : $"{datum.Trim()} {h:00}:{min:00}";
    }
}
