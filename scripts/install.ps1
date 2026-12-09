# Alamida Kalender Agent - Ein-Klick-Installation (ohne Administratorrechte)
#
# Aufruf: INSTALLIEREN.bat doppelklicken
#   oder: powershell -ExecutionPolicy Bypass -File install.ps1 [-ServiceAccountPath x.json] [-CalendarId id] [-Silent]
#   oder ohne Download:
#         powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/philipppollak855/alamida-calendar/master/scripts/install.ps1 | iex"
#
# Ablauf:
#   1. Agent-Dateien beschaffen (fertiges Paket "app\", sonst aus dem Quellcode bauen;
#      das .NET 8 SDK wird bei Bedarf automatisch heruntergeladen)
#   2. Nach %LOCALAPPDATA%\Programs\AlamidaCalendar installieren
#   3. Konfiguration in %APPDATA%\AlamidaCalendar anlegen (bestehende Einstellungen bleiben erhalten)
#   4. Service-Account-JSON automatisch finden (oder einmal auswaehlen)
#   5. Autostart, Startmenue-/Desktop-Verknuepfung, Eintrag unter "Apps & Features"
#   6. Agent starten
param(
    [string] $ServiceAccountPath = "",
    [string] $CalendarId = "",
    [switch] $Silent,
    [switch] $NoStart,
    [switch] $Lokal
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$AppName      = 'Alamida Kalender Agent'
$ExeName      = 'AlamidaCalendarAgent.exe'
$ProcessName  = 'AlamidaCalendarAgent'
$GitHubOwner  = 'philipppollak855'
$GitHubRepo   = 'alamida-calendar'
$GitHubBranch = 'master'
$InstallDir   = Join-Path $env:LOCALAPPDATA 'Programs\AlamidaCalendar'
$ConfigDir    = Join-Path $env:APPDATA 'AlamidaCalendar'
$WorkDir      = Join-Path $env:LOCALAPPDATA 'AlamidaCalendar'
$UninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AlamidaCalendarAgent'
$RunKey       = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$BackupDir    = "$InstallDir.alt"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Write-Step([string] $Text) {
    Write-Host ""; Write-Host "=== $Text ===" -ForegroundColor Cyan
    if ($Ui -and $Text -match '^(\d)/5\s+(.*)$') {
        $n = [int]$Matches[1]
        $Ui.Schritt = $n; $Ui.Prozent = $StepBase[$n]; $Ui.Ziel = $StepBase[$n + 1]; $Ui.Detail = $Matches[2]
    }
}
function Write-Ok([string] $Text) { Write-Host "  OK  $Text" -ForegroundColor Green }
function Write-Info([string] $Text) { Write-Host "      $Text"; if ($Ui) { $Ui.Detail = $Text.Trim() } }
function Write-Warn([string] $Text) { Write-Host "  !!  $Text" -ForegroundColor Yellow }

function Show-Message([string] $Text, [string] $Icon = 'Information') {
    if ($Silent) { return }
    [void][System.Windows.Forms.MessageBox]::Show($Text, $AppName, 'OK', $Icon)
}

# Eigenes Eingabefenster statt InputBox: bleibt im Vordergrund, auch wenn kurz vorher der Browser geoeffnet wurde
function Show-InputDialog([string] $Prompt) {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = $AppName
    $form.FormBorderStyle = 'FixedDialog'
    $form.StartPosition = 'CenterScreen'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.AutoSize = $true
    $form.AutoSizeMode = 'GrowAndShrink'
    $form.Padding = New-Object System.Windows.Forms.Padding 12
    $label = New-Object System.Windows.Forms.Label
    $label.Text = $Prompt
    $label.AutoSize = $true
    $label.MaximumSize = New-Object System.Drawing.Size 520, 0
    $label.Location = New-Object System.Drawing.Point 12, 12
    $form.Controls.Add($label)
    $y = $label.PreferredSize.Height + 24
    $box = New-Object System.Windows.Forms.TextBox
    $box.Location = New-Object System.Drawing.Point 12, $y
    $box.Width = 520
    $form.Controls.Add($box)
    $ok = New-Object System.Windows.Forms.Button
    $ok.Text = 'OK'
    $ok.DialogResult = 'OK'
    $ok.Location = New-Object System.Drawing.Point 352, ($y + 36)
    $form.Controls.Add($ok)
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = 'Abbrechen'
    $cancel.DialogResult = 'Cancel'
    $cancel.Location = New-Object System.Drawing.Point 444, ($y + 36)
    $form.Controls.Add($cancel)
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $form.Add_Shown({ $form.Activate(); $box.Focus() })
    try {
        if ($form.ShowDialog() -eq 'OK') { return $box.Text }
        return ''
    } finally { $form.Dispose() }
}

function Set-JsonProperty($Object, [string] $Name, $Value) {
    if ($Object.PSObject.Properties[$Name]) { $Object.$Name = $Value }
    else { $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $Value }
}

function Get-JsonProperty($Object, [string] $Name) {
    if ($null -ne $Object -and $Object.PSObject.Properties[$Name]) { return $Object.$Name }
    return $null
}

function Test-ServiceAccountFile([string] $Path) {
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    try {
        $j = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
        return ($j.type -eq 'service_account' -and $j.client_email -and $j.private_key)
    } catch { return $false }
}

function Remove-DirectoryWithRetry([string] $Path) {
    for ($i = 0; $i -lt 10; $i++) {
        if (-not (Test-Path -LiteralPath $Path)) { return }
        try { Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop; return }
        catch { Start-Sleep -Milliseconds 500 }
    }
    throw "Ordner konnte nicht geloescht werden (Datei in Verwendung?): $Path"
}

# Leert einen Ordner, ohne ihn selbst zu loeschen oder umzubenennen (klappt auch,
# wenn Explorer oder ein Virenscanner den Ordner selbst offen haelt).
function Clear-DirectoryWithRetry([string] $Path) {
    if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null; return }
    for ($i = 0; $i -lt 20; $i++) {
        try {
            Get-ChildItem -LiteralPath $Path -Force | Remove-Item -Recurse -Force -ErrorAction Stop
            return
        } catch { Start-Sleep -Milliseconds 500 }
    }
    throw "Programmdateien sind noch in Verwendung. Bitte den PC neu starten, danach laeuft das Update von selbst."
}

function Stop-Agent {
    $prefix = $InstallDir.TrimEnd('\') + '\'
    $procs = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
    $procs += @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        try { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } catch { $false } })
    if ($procs.Count -eq 0) { return }
    Write-Info "Beende laufenden Agent..."
    $procs | Stop-Process -Force -ErrorAction SilentlyContinue
    foreach ($p in $procs) { try { [void]$p.WaitForExit(5000) } catch { } }
    Start-Sleep -Milliseconds 500
}

function Copy-DirectoryContent([string] $From, [string] $To) {
    New-Item -ItemType Directory -Path $To -Force | Out-Null
    Copy-Item -Path (Join-Path $From '*') -Destination $To -Recurse -Force
}

function New-Shortcut([string] $Path, [string] $Target, [string] $WorkingDir, [string] $Description) {
    $dir = Split-Path $Path -Parent
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $shell = New-Object -ComObject WScript.Shell
    $lnk = $shell.CreateShortcut($Path)
    $lnk.TargetPath = $Target
    $lnk.WorkingDirectory = $WorkingDir
    $lnk.Description = $Description
    $lnk.IconLocation = "$Target,0"
    $lnk.Save()
}

# ---------------------------------------------------------------------------
# Quelle bestimmen: fertiges Paket, Repository-Checkout oder Download von GitHub
# ---------------------------------------------------------------------------
function Get-SourceRoot {
    if ($PSScriptRoot) {
        if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "app\$ExeName")) {
            return @{ Kind = 'package'; Root = $PSScriptRoot }
        }
        $repo = Split-Path $PSScriptRoot -Parent
        if (Test-Path -LiteralPath (Join-Path $repo 'agent\Alamida.Calendar.Agent\Alamida.Calendar.Agent.csproj')) {
            # Entpackte ZIPs veralten: immer den aktuellen Stand von GitHub bauen (ausser Git-Checkout oder -Lokal)
            if ($Lokal -or (Test-Path -LiteralPath (Join-Path $repo '.git'))) {
                return @{ Kind = 'repo'; Root = $repo }
            }
            try {
                return Get-GitHubSource
            } catch {
                Write-Warn "Aktueller Stand von GitHub nicht ladbar ($($_.Exception.Message)) - verwende den Ordner $repo"
                return @{ Kind = 'repo'; Root = $repo }
            }
        }
    }
    return Get-GitHubSource
}

function Get-GitHubSource {

    Write-Info "Lade Quellcode von GitHub ($GitHubOwner/$GitHubRepo)..."
    $dlDir = Join-Path $WorkDir 'download'
    Remove-DirectoryWithRetry $dlDir
    New-Item -ItemType Directory -Path $dlDir -Force | Out-Null
    $zip = Join-Path $dlDir 'source.zip'
    $ref = "refs/heads/$GitHubBranch"
    $commit = $null
    try {
        $c = Invoke-RestMethod -UseBasicParsing -Headers @{ 'User-Agent' = 'AlamidaCalendar-Installer' } -Uri "https://api.github.com/repos/$GitHubOwner/$GitHubRepo/commits/$GitHubBranch"
        $commit = @{ Sha = $c.sha; Datum = $c.commit.committer.date }
        $ref = $c.sha
    } catch { Write-Warn "Commit-Stand nicht abrufbar ($($_.Exception.Message)) - lade $GitHubBranch" }
    Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$GitHubOwner/$GitHubRepo/zip/$ref" -OutFile $zip
    Expand-Archive -LiteralPath $zip -DestinationPath $dlDir -Force
    $root = Get-ChildItem -LiteralPath $dlDir -Directory | Select-Object -First 1
    if (-not $root) { throw "Download von GitHub fehlgeschlagen." }
    return @{ Kind = 'repo'; Root = $root.FullName; Commit = $commit }
}

function Get-DotnetSdk {
    $dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
    if ($dotnet) {
        $sdks = & $dotnet.Source --list-sdks 2>$null
        if ($sdks | Where-Object { $_ -match '^(8|9|10)\.' }) { return $dotnet.Source }
    }
    $localDotnet = Join-Path $WorkDir 'dotnet\dotnet.exe'
    if (Test-Path -LiteralPath $localDotnet) {
        $sdks = & $localDotnet --list-sdks 2>$null
        if ($sdks | Where-Object { $_ -match '^8\.' }) { return $localDotnet }
    }

    Write-Info ".NET 8 SDK nicht gefunden - wird einmalig heruntergeladen (ca. 200 MB, keine Adminrechte noetig)..."
    New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null
    $installer = Join-Path $WorkDir 'dotnet-install.ps1'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://dot.net/v1/dotnet-install.ps1' -OutFile $installer
    & $installer -Channel 8.0 -InstallDir (Join-Path $WorkDir 'dotnet') -NoPath | Out-Host
    if (-not (Test-Path -LiteralPath $localDotnet)) { throw ".NET SDK Installation fehlgeschlagen." }
    return $localDotnet
}

function Build-Agent([string] $RepoRoot, $Commit) {
    $dotnet = Get-DotnetSdk
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    $env:DOTNET_NOLOGO = '1'
    $out = Join-Path $WorkDir 'build'
    Remove-DirectoryWithRetry $out
    $proj = Join-Path $RepoRoot 'agent\Alamida.Calendar.Agent\Alamida.Calendar.Agent.csproj'
    Write-Info "Baue Agent (dauert beim ersten Mal 1-3 Minuten)..."
    & $dotnet publish $proj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false --disable-build-servers -o $out | Out-Host
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $out $ExeName))) {
        throw "Build fehlgeschlagen (dotnet publish, Exit-Code $LASTEXITCODE)."
    }

    $version = '0.0.0-local'
    if (Get-Command git -ErrorAction SilentlyContinue) {
        try {
            $hash = (& git -C $RepoRoot rev-parse --short HEAD 2>$null)
            if ($LASTEXITCODE -eq 0 -and $hash) { $version = "0.0.0+$($hash.Trim())" }
        } catch { }
    }
    Set-Content -LiteralPath (Join-Path $out 'version.txt') -Value $version -Encoding ASCII -NoNewline
    if (-not $Commit -and (Get-Command git -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) {
        try {
            $sha = (& git -C $RepoRoot log -1 --format=%H 2>$null)
            $datum = (& git -C $RepoRoot log -1 --format=%cI 2>$null)
            if ($sha -and $datum) { $Commit = @{ Sha = $sha.Trim(); Datum = $datum.Trim() } }
        } catch { }
    }
    if ($Commit) {
        # Stand fuer das automatische Update des Agents (vergleicht mit dem neuesten Agent-Commit auf GitHub)
        $d = $Commit.Datum
        if ($d -is [datetime]) { $d = $d.ToUniversalTime().ToString('o') }
        Set-Content -LiteralPath (Join-Path $out 'source-commit.txt') -Value "$($Commit.Sha)`n$d" -Encoding ASCII
    }
    Copy-Item -LiteralPath (Join-Path $RepoRoot 'docs\field-mapping-9.2.1.json') -Destination (Join-Path $out 'field-mapping-9.2.1.json') -Force
    return $out
}

# ---------------------------------------------------------------------------
# Service Account / Kalender
# ---------------------------------------------------------------------------
function Find-ServiceAccount([string[]] $SearchDirs) {
    if ($ServiceAccountPath) {
        if (Test-ServiceAccountFile $ServiceAccountPath) { return (Resolve-Path -LiteralPath $ServiceAccountPath).Path }
        throw "Ungueltige Service-Account-Datei: $ServiceAccountPath"
    }

    $existing = Join-Path $ConfigDir 'service-account.json'
    if (Test-ServiceAccountFile $existing) { return $existing }

    foreach ($dir in $SearchDirs) {
        if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
        $hit = Get-ChildItem -LiteralPath $dir -Filter '*.json' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Where-Object { Test-ServiceAccountFile $_.FullName } |
            Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }

    if ($Silent) { return $null }

    Show-Message ("Fuer die Verbindung zu Google Kalender wird die Service-Account-Datei (JSON) benoetigt.`n`n" +
        "Bitte im naechsten Fenster die heruntergeladene JSON-Datei auswaehlen.`n" +
        "(Anleitung: scripts\GOOGLE-CALENDAR-SETUP.txt)")
    $ofd = New-Object System.Windows.Forms.OpenFileDialog
    $ofd.Filter = 'Service-Account (*.json)|*.json|Alle Dateien (*.*)|*.*'
    $ofd.Title = 'Google Service-Account JSON auswaehlen'
    $ofd.InitialDirectory = Join-Path $env:USERPROFILE 'Downloads'
    while ($ofd.ShowDialog() -eq 'OK') {
        if (Test-ServiceAccountFile $ofd.FileName) { return $ofd.FileName }
        Show-Message "Die gewaehlte Datei ist kein Google Service-Account-Schluessel. Bitte erneut waehlen." 'Warning'
    }
    return $null
}

function Resolve-CalendarId([string] $Current, [string] $ServiceAccountEmail) {
    if ($CalendarId) { return $CalendarId }
    if ($Current -and $Current -ne 'primary') { return $Current }
    if ($Silent) {
        if ($Current) { return $Current }
        return 'primary'
    }

    if ($ServiceAccountEmail) {
        try { Set-Clipboard -Value $ServiceAccountEmail } catch { }
        Start-Process 'https://calendar.google.com/calendar/r/settings'
    }
    $prompt = "Letzter Schritt: Google Kalender freigeben.`n`n" +
        "1. In Google Kalender (wurde geoeffnet) links den Kalender waehlen > 'Fuer bestimmte Personen freigeben'.`n" +
        "2. Diese Adresse hinzufuegen (bereits in der Zwischenablage, mit Strg+V einfuegen):`n   $ServiceAccountEmail`n" +
        "   Berechtigung: 'Aenderungen an Terminen vornehmen'.`n" +
        "3. Unter 'Kalender integrieren' die Kalender-ID kopieren und hier einfuegen`n   (z.B. ihr.name@gmail.com):"
    $id = Show-InputDialog $prompt
    if ([string]::IsNullOrWhiteSpace($id)) { return 'primary' }
    return $id.Trim()
}

# ---------------------------------------------------------------------------
# Update-Fenster (nur beim automatischen Update mit -Silent): eigener UI-Thread,
# das Skript meldet Fortschritt ueber die synchronisierte Tabelle $Ui.
# ---------------------------------------------------------------------------
$Ui = $null
$StepBase = @(0, 3, 62, 76, 88, 96, 100)

$UpdateUiScript = {
    param($S)
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        [System.Windows.Forms.Application]::EnableVisualStyles()
        $C = [System.Drawing.Color]
        $gold = $C::FromArgb(214, 178, 106)
        $teal = $C::FromArgb(72, 190, 180)
        $gruen = $C::FromArgb(76, 196, 136)
        $rot = $C::FromArgb(232, 98, 98)
        $st = @{ Phase = 0.0; Wert = 0.0; Hover = ''; Ende = $null; Drag = $null }
        $fBrand = New-Object System.Drawing.Font('Segoe UI', 7.5, [System.Drawing.FontStyle]::Bold)
        $fTitel = New-Object System.Drawing.Font('Segoe UI Semibold', 15)
        $fText = New-Object System.Drawing.Font('Segoe UI', 9.5)
        $fKlein = New-Object System.Drawing.Font('Segoe UI', 8.5)
        $fKnopf = New-Object System.Drawing.Font('Segoe UI Semibold', 9)
        $rZu = New-Object System.Drawing.RectangleF(344, 196, 96, 32)
        $rLog = New-Object System.Drawing.RectangleF(232, 196, 104, 32)
        $rX = New-Object System.Drawing.RectangleF(422, 10, 28, 28)

        function Get-RundPfad([float] $x, [float] $y, [float] $w, [float] $h, [float] $rad) {
            $p = New-Object System.Drawing.Drawing2D.GraphicsPath
            $d = [math]::Min($rad * 2, [math]::Min($w, $h))
            $p.AddArc($x, $y, $d, $d, 180, 90)
            $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
            $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
            $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
            $p.CloseFigure()
            return $p
        }
        function Draw-Knopf($g, $r, [string] $text, [bool] $primaer, [bool] $hover) {
            $pfad = Get-RundPfad $r.X $r.Y $r.Width $r.Height 9
            if ($primaer) { $a = 215; if ($hover) { $a = 255 }; $b = New-Object System.Drawing.SolidBrush($C::FromArgb($a, $gold)); $fg = $C::FromArgb(24, 22, 18) }
            else { $a = 22; if ($hover) { $a = 44 }; $b = New-Object System.Drawing.SolidBrush($C::FromArgb($a, 255, 255, 255)); $fg = $C::FromArgb(230, 232, 238) }
            $g.FillPath($b, $pfad); $b.Dispose(); $pfad.Dispose()
            $ri = New-Object System.Drawing.Rectangle([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
            [System.Windows.Forms.TextRenderer]::DrawText($g, $text, $fKnopf, $ri, $fg, [System.Windows.Forms.TextFormatFlags]'HorizontalCenter, VerticalCenter, NoPrefix')
        }

        $f = New-Object System.Windows.Forms.Form
        $f.Text = 'Alamida Kalender Agent - Update'
        $f.FormBorderStyle = 'None'
        $f.StartPosition = 'Manual'
        $f.ClientSize = New-Object System.Drawing.Size(460, 246)
        $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $f.Location = New-Object System.Drawing.Point(($wa.Right - 484), ($wa.Bottom - 270))
        $f.TopMost = $true
        $f.BackColor = $C::FromArgb(17, 19, 27)
        $f.GetType().GetProperty('DoubleBuffered', [System.Reflection.BindingFlags]'NonPublic, Instance').SetValue($f, $true, $null)
        $f.Region = New-Object System.Drawing.Region((Get-RundPfad 0 0 460 246 18))

        $f.add_Paint({
            param($sender, $e)
            $g = $e.Graphics
            $g.SmoothingMode = 'AntiAlias'
            $laeuft = $S.Status -eq 'laeuft'
            $farbe = $gold; if ($S.Status -eq 'ok') { $farbe = $gruen } elseif ($S.Status -eq 'fehler') { $farbe = $rot }

            $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point(0, 0)), (New-Object System.Drawing.Point(460, 246)), $C::FromArgb(32, 36, 52), $C::FromArgb(12, 13, 19))
            $g.FillRectangle($bg, 0, 0, 460, 246); $bg.Dispose()
            $glowPfad = New-Object System.Drawing.Drawing2D.GraphicsPath
            $glowPfad.AddEllipse(-30, -10, 180, 180)
            $glow = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPfad)
            $puls = 50 + 25 * [math]::Sin($st.Phase * 1.6)
            $glow.CenterColor = $C::FromArgb([int]$puls, $farbe)
            $glow.SurroundColors = [System.Drawing.Color[]]@($C::FromArgb(0, $farbe))
            $g.FillPath($glow, $glowPfad); $glow.Dispose(); $glowPfad.Dispose()
            $linie = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point(0, 0)), (New-Object System.Drawing.Point(460, 0)), $farbe, $teal)
            $g.FillRectangle($linie, 0, 0, 460, 3); $linie.Dispose()
            $rahmen = New-Object System.Drawing.Pen($C::FromArgb(28, 255, 255, 255), 1)
            $rp = Get-RundPfad 0.5 0.5 459 245 18; $g.DrawPath($rahmen, $rp); $rp.Dispose(); $rahmen.Dispose()

            $ring = New-Object System.Drawing.Pen($C::FromArgb(38, 255, 255, 255), 5)
            $g.DrawEllipse($ring, 34, 54, 52, 52); $ring.Dispose()
            if ($laeuft) {
                $arc = New-Object System.Drawing.Pen($farbe, 5)
                $arc.StartCap = 'Round'; $arc.EndCap = 'Round'
                $g.DrawArc($arc, 34, 54, 52, 52, [float](($st.Phase * 260) % 360), [float](80 + 55 * [math]::Sin($st.Phase * 1.3)))
                $arc.Dispose()
            } else {
                $b = New-Object System.Drawing.SolidBrush($farbe); $g.FillEllipse($b, 34, 54, 52, 52); $b.Dispose()
                $p = New-Object System.Drawing.Pen($C::White, 4.5)
                $p.StartCap = 'Round'; $p.EndCap = 'Round'; $p.LineJoin = 'Round'
                if ($S.Status -eq 'ok') {
                    $g.DrawLines($p, [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF(47, 81)), (New-Object System.Drawing.PointF(56, 90)), (New-Object System.Drawing.PointF(73, 70))))
                } else {
                    $g.DrawLine($p, 50, 70, 70, 90); $g.DrawLine($p, 70, 70, 50, 90)
                }
                $p.Dispose()
            }

            [System.Windows.Forms.TextRenderer]::DrawText($g, 'ALAMIDA KALENDER  |  AGENT', $fBrand, (New-Object System.Drawing.Point(106, 22)), $gold)
            [System.Windows.Forms.TextRenderer]::DrawText($g, [string]$S.Titel, $fTitel, (New-Object System.Drawing.Point(104, 38)), $C::White)
            $rText = New-Object System.Drawing.Rectangle(107, 72, 330, 66)
            [System.Windows.Forms.TextRenderer]::DrawText($g, [string]$S.Detail, $fText, $rText, $C::FromArgb(176, 182, 198), [System.Windows.Forms.TextFormatFlags]'WordBreak, EndEllipsis, NoPrefix')

            $spur = Get-RundPfad 108 148 320 6 3
            $sb = New-Object System.Drawing.SolidBrush($C::FromArgb(30, 255, 255, 255)); $g.FillPath($sb, $spur); $sb.Dispose(); $spur.Dispose()
            $w = [math]::Max(6, 320 * $st.Wert / 100)
            $balken = Get-RundPfad 108 148 $w 6 3
            $ende = $teal; if (-not $laeuft) { $ende = $farbe }
            $lg = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.RectangleF(108, 148, 320, 6)), $farbe, $ende, [float]0)
            $g.FillPath($lg, $balken); $lg.Dispose()
            if ($laeuft) {
                $sx = 108 + (($st.Phase * 140) % ($w + 80)) - 80
                $g.SetClip($balken)
                $sh = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.RectangleF($sx, 148, 80, 6)), $C::FromArgb(0, 255, 255, 255), $C::FromArgb(0, 255, 255, 255), [float]0)
                $blend = New-Object System.Drawing.Drawing2D.ColorBlend(3)
                $blend.Colors = [System.Drawing.Color[]]@($C::FromArgb(0, 255, 255, 255), $C::FromArgb(150, 255, 255, 255), $C::FromArgb(0, 255, 255, 255))
                $blend.Positions = [single[]]@(0, 0.5, 1)
                $sh.InterpolationColors = $blend
                $g.FillRectangle($sh, $sx, 148, 80, 6); $sh.Dispose()
                $g.ResetClip()
            }
            $balken.Dispose()

            $links = "Schritt $($S.Schritt) von 5"
            if (-not $laeuft -and $S.Stand) { $links = "Stand $($S.Stand)" } elseif (-not $laeuft) { $links = '' }
            [System.Windows.Forms.TextRenderer]::DrawText($g, $links, $fKlein, (New-Object System.Drawing.Point(106, 160)), $C::FromArgb(130, 138, 156))
            $rProz = New-Object System.Drawing.Rectangle(328, 160, 102, 18)
            [System.Windows.Forms.TextRenderer]::DrawText($g, "$([int]$st.Wert) %", $fKlein, $rProz, $C::FromArgb(130, 138, 156), [System.Windows.Forms.TextFormatFlags]'Right')

            if (-not $laeuft) {
                Draw-Knopf $g $rZu "Schlie$([char]0xDF)en" $true ($st.Hover -eq 'zu')
                if ($S.Status -eq 'fehler') { Draw-Knopf $g $rLog 'Protokoll' $false ($st.Hover -eq 'log') }
                if ($S.Status -eq 'ok' -and $st.Ende) {
                    $rest = [math]::Max(0, [int][math]::Ceiling(($st.Ende - (Get-Date)).TotalSeconds))
                    [System.Windows.Forms.TextRenderer]::DrawText($g, "schlie$([char]0xDF)t in $rest s", $fKlein, (New-Object System.Drawing.Point(106, 204)), $C::FromArgb(110, 118, 136))
                }
            }
            $xa = 70; if ($st.Hover -eq 'x') { $xa = 200 }
            $xp = New-Object System.Drawing.Pen($C::FromArgb($xa, 255, 255, 255), 1.6)
            $g.DrawLine($xp, 431, 19, 441, 29); $g.DrawLine($xp, 441, 19, 431, 29); $xp.Dispose()
        })

        $f.add_MouseMove({
            param($sender, $e)
            if ($st.Drag -and $e.Button -eq 'Left') {
                $f.Location = New-Object System.Drawing.Point(($f.Left + $e.X - $st.Drag.X), ($f.Top + $e.Y - $st.Drag.Y))
                return
            }
            $pt = New-Object System.Drawing.PointF($e.X, $e.Y)
            $h = ''
            if ($rX.Contains($pt)) { $h = 'x' }
            elseif ($S.Status -ne 'laeuft' -and $rZu.Contains($pt)) { $h = 'zu' }
            elseif ($S.Status -eq 'fehler' -and $rLog.Contains($pt)) { $h = 'log' }
            $st.Hover = $h
            if ($h) { $f.Cursor = [System.Windows.Forms.Cursors]::Hand } else { $f.Cursor = [System.Windows.Forms.Cursors]::Default }
        })
        $f.add_MouseDown({ param($sender, $e); if (-not $st.Hover) { $st.Drag = $e.Location } })
        $f.add_MouseUp({ $st.Drag = $null })
        $f.add_MouseClick({
            param($sender, $e)
            if ($st.Hover -eq 'x' -or $st.Hover -eq 'zu') { $f.Close() }
            elseif ($st.Hover -eq 'log') { try { Start-Process notepad.exe -ArgumentList "`"$($S.Log)`"" } catch { } }
        })

        $timer = New-Object System.Windows.Forms.Timer
        $timer.Interval = 33
        $timer.add_Tick({
            $st.Phase += 0.05
            if ($S.Status -eq 'laeuft') {
                $ziel = [double]$S.Prozent; $max = [double]$S.Ziel - 1
                if ($st.Wert -lt $ziel) { $st.Wert += ($ziel - $st.Wert) * 0.12 }
                elseif ($st.Wert -lt $max) { $st.Wert += ($max - $st.Wert) * 0.004 }
            } else {
                if ($S.Status -eq 'ok') { $st.Wert += (100 - $st.Wert) * 0.15 }
                if (-not $st.Ende) {
                    $sek = 600; if ($S.Status -eq 'ok') { $sek = 10 }
                    $st.Ende = (Get-Date).AddSeconds($sek)
                    $f.Activate()
                }
                if ((Get-Date) -gt $st.Ende) { $f.Close() }
            }
            $f.Invalidate()
        })
        $f.add_Shown({ $timer.Start() })
        $f.add_FormClosed({ $timer.Stop() })
        [System.Windows.Forms.Application]::Run($f)
    } catch {
    } finally {
        $S.Geschlossen = $true
    }
}

function Start-UpdateUi {
    $s = [hashtable]::Synchronized(@{
        Titel = 'Update wird installiert'; Detail = 'Neuester Stand wird von GitHub geladen ...'
        Schritt = 1; Prozent = 2; Ziel = $StepBase[2]; Status = 'laeuft'; Stand = ''; Log = $logPath; Geschlossen = $false
    })
    $rs = [runspacefactory]::CreateRunspace()
    $rs.ApartmentState = 'STA'
    $rs.ThreadOptions = 'ReuseThread'
    $rs.Open()
    $ps = [powershell]::Create()
    $ps.Runspace = $rs
    [void]$ps.AddScript($UpdateUiScript).AddArgument($s)
    [void]$ps.BeginInvoke()
    return $s
}

function Set-UiEnde([string] $Titel, [string] $Detail, [string] $Status) {
    if (-not $Ui) { return }
    $Ui.Titel = $Titel; $Ui.Detail = $Detail; $Ui.Status = $Status
}

function Wait-UpdateUi([int] $Sekunden) {
    if (-not $Ui) { return }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while (-not $Ui.Geschlossen -and $sw.Elapsed.TotalSeconds -lt $Sekunden) { Start-Sleep -Milliseconds 250 }
}

# Startet den Agenten und prueft, dass er nach dem Start auch laeuft.
function Start-AgentGeprueft([string] $Exe) {
    if (-not (Test-Path -LiteralPath $Exe)) { return $false }
    if (-not (Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)) {
        try { Start-Process -FilePath $Exe -WorkingDirectory (Split-Path $Exe -Parent) } catch { return $false }
    }
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 500
        if (Get-Process -Name $ProcessName -ErrorAction SilentlyContinue) {
            Start-Sleep -Seconds 4
            return [bool](Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
        }
    }
    return $false
}

# ---------------------------------------------------------------------------
# Installation
# ---------------------------------------------------------------------------
New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null
$logPath = Join-Path $ConfigDir 'install.log'
try { Start-Transcript -Path $logPath -Force | Out-Null } catch { }
if ($Silent) { try { $Ui = Start-UpdateUi } catch { $Ui = $null } }
$dateienErsetzt = $false
$agentLaeuft = $false

try {
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  $AppName - Installation" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    Write-Step "1/5 Agent-Dateien vorbereiten"
    $source = Get-SourceRoot
    if ($source.Kind -eq 'package') {
        $appSource = Join-Path $source.Root 'app'
        Write-Ok "Fertiges Installationspaket gefunden"
    } else {
        Write-Info "Quellcode: $($source.Root)"
        if ($Ui -and $source.Commit -and $source.Commit.Sha) { $Ui.Stand = $source.Commit.Sha.Substring(0, 7) }
        $appSource = Build-Agent $source.Root $source.Commit
        Write-Ok "Agent gebaut"
    }

    Write-Step "2/5 Installieren nach $InstallDir"
    Stop-Agent
    # Bisherige Version sichern (Kopie): schlaegt etwas fehl, wird sie wiederhergestellt.
    Remove-DirectoryWithRetry $BackupDir
    if (Test-Path -LiteralPath (Join-Path $InstallDir $ExeName)) { Copy-DirectoryContent $InstallDir $BackupDir }
    $dateienErsetzt = $true
    Clear-DirectoryWithRetry $InstallDir
    Copy-Item -Path (Join-Path $appSource '*') -Destination $InstallDir -Recurse -Force
    foreach ($s in @('uninstall.ps1', 'apply-agent-release.ps1')) {
        $candidates = @()
        if ($PSScriptRoot) { $candidates += (Join-Path $PSScriptRoot $s) }
        $candidates += (Join-Path $source.Root "scripts\$s")
        $found = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($found) { Copy-Item -LiteralPath $found -Destination (Join-Path $InstallDir $s) -Force }
    }
    Get-ChildItem -LiteralPath $InstallDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
    $exePath = Join-Path $InstallDir $ExeName
    if (-not (Test-Path -LiteralPath $exePath)) { throw "$ExeName fehlt nach dem Kopieren." }
    $dateienErsetzt = $false
    Write-Ok "Dateien kopiert"

    Write-Step "3/5 Konfiguration ($ConfigDir)"
    $mappingSrc = Join-Path $InstallDir 'field-mapping-9.2.1.json'
    if (Test-Path -LiteralPath $mappingSrc) {
        Copy-Item -LiteralPath $mappingSrc -Destination (Join-Path $ConfigDir 'field-mapping.json') -Force
        Write-Ok "Field-Mapping aktualisiert"
    }

    $searchDirs = @()
    if ($PSScriptRoot) { $searchDirs += $PSScriptRoot; $searchDirs += (Split-Path $PSScriptRoot -Parent) }
    $searchDirs += $source.Root
    $searchDirs += (Join-Path $env:USERPROFILE 'Downloads')
    $searchDirs += [Environment]::GetFolderPath('Desktop')
    $saSource = Find-ServiceAccount ($searchDirs | Select-Object -Unique)
    $saDest = Join-Path $ConfigDir 'service-account.json'
    $saEmail = $null
    if ($saSource) {
        if ((Resolve-Path -LiteralPath $saSource).Path -ne $saDest) { Copy-Item -LiteralPath $saSource -Destination $saDest -Force }
        $saEmail = (Get-Content -LiteralPath $saDest -Raw -Encoding UTF8 | ConvertFrom-Json).client_email
        Write-Ok "Service-Account: $saEmail"
        Write-Info "(Quelle: $saSource)"
    } else {
        Write-Warn "Keine Service-Account-Datei - der Agent kann erst nach dem Hinterlegen synchronisieren."
        Write-Warn "Datei spaeter nach $saDest kopieren oder INSTALLIEREN.bat erneut starten."
    }

    $settingsPath = Join-Path $ConfigDir 'appsettings.json'
    $settings = $null
    if (Test-Path -LiteralPath $settingsPath) {
        try { $settings = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $settings = $null }
    }
    if (-not $settings) { $settings = New-Object PSObject }
    Set-JsonProperty $settings 'ServiceAccountPath' '%AppData%\AlamidaCalendar\service-account.json'
    Set-JsonProperty $settings 'FieldMappingPath' '%AppData%\AlamidaCalendar\field-mapping.json'
    $ws = Get-JsonProperty $settings 'WorkstationId'
    if (-not $ws -or $ws -eq 'PC-ALAMIDA') { Set-JsonProperty $settings 'WorkstationId' $env:COMPUTERNAME }
    # Frueherer Standard 5000 ms war zu langsam - Termine sollen sofort im Kalender stehen
    $poll = Get-JsonProperty $settings 'PollIntervalMs'
    if (-not $poll -or [int]$poll -ge 5000) { Set-JsonProperty $settings 'PollIntervalMs' 1000 }
    $au = Get-JsonProperty $settings 'AutoUpdate'
    if (-not $au) { $au = New-Object PSObject; Set-JsonProperty $settings 'AutoUpdate' $au }
    if ((Get-JsonProperty $au 'Mode') -ne 'git') { Set-JsonProperty $au 'Mode' 'source' }
    Set-JsonProperty $au 'GitHubOwner' $GitHubOwner
    Set-JsonProperty $au 'GitHubRepo' $GitHubRepo
    Set-JsonProperty $au 'AssetFileName' 'AlamidaCalendarAgent-win-x64.zip'
    Set-JsonProperty $au 'Branch' $GitHubBranch
    if ($null -eq (Get-JsonProperty $au 'Enabled')) { Set-JsonProperty $au 'Enabled' $true }
    if ($null -eq (Get-JsonProperty $au 'CheckOnStartup')) { Set-JsonProperty $au 'CheckOnStartup' $true }

    # Kategorien: fehlende (z. B. neu hinzugekommene wie Vorsorge) aus der Vorlage ergaenzen, eigene Werte bleiben
    try {
        $defaults = Get-Content -LiteralPath (Join-Path $InstallDir 'appsettings.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $vorlage = Get-JsonProperty $defaults 'Kategorien'
        if ($vorlage) {
            $kat = Get-JsonProperty $settings 'Kategorien'
            if (-not $kat) { $kat = New-Object PSObject; Set-JsonProperty $settings 'Kategorien' $kat }
            foreach ($p in $vorlage.PSObject.Properties) {
                if ($null -eq (Get-JsonProperty $kat $p.Name)) {
                    Set-JsonProperty $kat $p.Name $p.Value
                    Write-Info "Kategorie ergaenzt: $($p.Name)"
                }
            }
        }
    } catch { Write-Warn "Kategorien-Vorlage nicht gelesen: $($_.Exception.Message)" }
    if (-not (Get-JsonProperty $settings 'WebUrl')) { Set-JsonProperty $settings 'WebUrl' 'https://bestattung-stranz-kalendar.netlify.app' }

    $calId = Resolve-CalendarId (Get-JsonProperty $settings 'CalendarId') $saEmail
    Set-JsonProperty $settings 'CalendarId' $calId
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($settingsPath, ($settings | ConvertTo-Json -Depth 10), $utf8NoBom)
    Write-Ok "Kalender-ID: $calId"
    if ($calId -eq 'primary') {
        Write-Warn "'primary' ist der eigene Kalender des Service-Accounts (fuer niemanden sichtbar)."
        Write-Warn "Kalender-ID spaeter in $settingsPath eintragen."
    }

    Write-Step "4/5 Verknuepfungen und Autostart"
    $legacyStartup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\AlamidaCalendarAgent.lnk'
    if (Test-Path -LiteralPath $legacyStartup) { Remove-Item -LiteralPath $legacyStartup -Force -ErrorAction SilentlyContinue }
    $legacyDesktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'AlamidaCalendarAgent.lnk'
    if (Test-Path -LiteralPath $legacyDesktop) { Remove-Item -LiteralPath $legacyDesktop -Force -ErrorAction SilentlyContinue }

    New-Item -Path $RunKey -Force -ErrorAction SilentlyContinue | Out-Null
    Set-ItemProperty -Path $RunKey -Name 'AlamidaCalendarAgent' -Value "`"$exePath`""
    $startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Alamida Kalender'
    New-Shortcut (Join-Path $startMenu 'Alamida Kalender Agent.lnk') $exePath $InstallDir 'Alamida Kalender Agent starten'
    New-Shortcut (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Alamida Kalender Agent.lnk') $exePath $InstallDir 'Alamida Kalender Agent starten'

    $uninstallScript = Join-Path $InstallDir 'uninstall.ps1'
    $version = '0.0.0'
    $versionFile = Join-Path $InstallDir 'version.txt'
    if (Test-Path -LiteralPath $versionFile) { $version = (Get-Content -LiteralPath $versionFile -Raw).Trim() }
    New-Item -Path $UninstallKey -Force | Out-Null
    Set-ItemProperty -Path $UninstallKey -Name 'DisplayName' -Value $AppName
    Set-ItemProperty -Path $UninstallKey -Name 'DisplayVersion' -Value $version
    Set-ItemProperty -Path $UninstallKey -Name 'Publisher' -Value 'Alamida Kalender'
    Set-ItemProperty -Path $UninstallKey -Name 'DisplayIcon' -Value $exePath
    Set-ItemProperty -Path $UninstallKey -Name 'InstallLocation' -Value $InstallDir
    Set-ItemProperty -Path $UninstallKey -Name 'UninstallString' -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$uninstallScript`""
    Set-ItemProperty -Path $UninstallKey -Name 'NoModify' -Value 1 -Type DWord
    Set-ItemProperty -Path $UninstallKey -Name 'NoRepair' -Value 1 -Type DWord
    Write-Ok "Autostart, Startmenue, Desktop und 'Apps & Features' eingerichtet"

    if (Test-Path -LiteralPath 'C:\Program Files\AlamidaCalendar') {
        Write-Warn "Alte Installation unter C:\Program Files\AlamidaCalendar gefunden (wird nicht mehr verwendet, kann geloescht werden)."
    }

    Write-Step "5/5 Agent starten"
    if ($NoStart) {
        Write-Info "Uebersprungen (-NoStart)."
    } elseif (-not $saSource -and -not $Silent) {
        Write-Warn "Nicht gestartet - zuerst Service-Account-Datei hinterlegen."
    } else {
        if ($Ui) { $Ui.Detail = 'Agent wird neu gestartet ...' }
        $agentLaeuft = Start-AgentGeprueft $exePath
        if ($agentLaeuft) { Write-Ok "Agent laeuft (Tray-Symbol unten rechts)" }
        else { Write-Warn "Agent wurde gestartet, laeuft aber nicht (siehe agent-crash.log)." }
    }
    Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue
    if (-not $saSource) {
        Set-UiEnde 'Zugangsdatei fehlt' "Das Update ist installiert, aber die Google-Service-Account-Datei fehlt. Bitte INSTALLIEREN.bat starten und die JSON-Datei ausw$([char]0xE4)hlen." 'fehler'
    } elseif ($agentLaeuft) {
        Set-UiEnde 'Update abgeschlossen' "Der Agent l$([char]0xE4)uft wieder mit dem neuen Stand und gleicht die Termine weiter ab." 'ok'
    } else {
        Set-UiEnde 'Agent startet nicht' "Das Update ist installiert, der Agent l$([char]0xE4)uft aber nicht. Bitte das Desktop-Symbol 'Alamida Kalender Agent' starten." 'fehler'
    }

    Write-Host ""
    Write-Host "Installation abgeschlossen." -ForegroundColor Green
    $summary = "Installation abgeschlossen.`n`nProgramm: $InstallDir`nKonfiguration: $ConfigDir`nKalender-ID: $calId"
    if (-not $saSource) { $summary += "`n`nACHTUNG: Service-Account-Datei fehlt noch. Bitte INSTALLIEREN.bat erneut starten, sobald die JSON-Datei vorliegt." }
    elseif ($calId -eq 'primary') { $summary += "`n`nHinweis: Keine Kalender-ID angegeben - Termine landen im unsichtbaren Kalender des Service-Accounts. INSTALLIEREN.bat erneut starten, um die ID einzutragen." }
    else { $summary += "`n`nDer Agent startet ab jetzt automatisch mit Windows." }
    Show-Message $summary
    $exitCode = 0
}
catch {
    Write-Host ""
    Write-Host "FEHLER: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Protokoll: $logPath" -ForegroundColor Yellow
    Show-Message "Installation fehlgeschlagen:`n`n$($_.Exception.Message)`n`nProtokoll: $logPath" 'Error'
    $exitCode = 1
    $fehler = $_.Exception.Message
    $altExe = Join-Path $InstallDir $ExeName
    if ($dateienErsetzt -and (Test-Path -LiteralPath $BackupDir)) {
        try {
            try { Clear-DirectoryWithRetry $InstallDir } catch { }
            Copy-DirectoryContent $BackupDir $InstallDir
            Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue
            Write-Info "Bisherige Version wiederhergestellt"
        } catch {
            # z. B. Datei noch "zum Loeschen markiert": dann direkt aus der Sicherung starten
            Write-Warn "Wiederherstellen fehlgeschlagen: $($_.Exception.Message)"
            $altExe = Join-Path $BackupDir $ExeName
        }
    }
    # Auto-Update: der Agent hat sich fuer das Update beendet - bisherige Version wieder starten.
    if ($Silent -and -not $NoStart) {
        $agentLaeuft = Start-AgentGeprueft $altExe
        $hinweis = 'Bitte das Desktop-Symbol starten.'
        if ($agentLaeuft) { $hinweis = "Die bisherige Version l$([char]0xE4)uft weiter." }
        Set-UiEnde 'Update fehlgeschlagen' "$fehler  $hinweis" 'fehler'
    }
}
finally {
    try { Stop-Transcript | Out-Null } catch { }
}
if ($Silent -and -not $NoStart -and -not (Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)) {
    $exeNotfall = Join-Path $InstallDir $ExeName
    if (Test-Path -LiteralPath $exeNotfall) { try { Start-Process -FilePath $exeNotfall -WorkingDirectory $InstallDir } catch { } }
}
if ($Ui) { if ($exitCode -eq 0 -and $agentLaeuft) { Wait-UpdateUi 15 } else { Wait-UpdateUi 900 } }
if ($PSCommandPath) { exit $exitCode }
