# StaffCard Support (ticket bot): one-time setup. Writes the bot's .env.
# Run it: right-click this file -> "Run with PowerShell"

$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

Write-Host ''
Write-Host 'StaffCard Support bot setup' -ForegroundColor Magenta
Write-Host '---------------------------'

if (Test-Path .env) {
    $answer = Read-Host '.env already exists. Replace it? (y/N)'
    if ($answer -notmatch '^[yY]') { Write-Host 'Nothing changed.'; exit 0 }
}

$secure = Read-Host 'Paste the TICKET bot token (Developer Portal -> your NEW app -> Bot -> Reset Token)' -AsSecureString
$token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if ([string]::IsNullOrWhiteSpace($token)) { throw 'No token entered.' }

$url = Read-Host 'Website address (Enter for https://staffcard.pages.dev)'
if ([string]::IsNullOrWhiteSpace($url)) { $url = 'https://staffcard.pages.dev' }

# The StaffCard key: reuse the one the card bot already has, so tickets can show StaffCard profiles.
$key = ''
$candidates = @((Join-Path $PSScriptRoot '..\bot\.env'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'StaffCard Bot\.env'))
foreach ($file in $candidates) {
    if (Test-Path $file) {
        $line = Get-Content $file | Where-Object { $_ -match '^STAFFCARD_API_KEY=' } | Select-Object -First 1
        if ($line) { $key = $line.Substring('STAFFCARD_API_KEY='.Length).Trim(); Write-Host "Found the StaffCard key in $file" -ForegroundColor Cyan; break }
    }
}
if (-not $key) {
    $secureKey = Read-Host 'Paste STAFFCARD_API_KEY from the card bot''s .env (Enter to skip: tickets then work without StaffCard profiles)' -AsSecureString
    $key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey))
}

$lines = @(
    '# Written by setup.ps1. Never share or commit this file.',
    "DISCORD_TOKEN=$token",
    "STAFFCARD_URL=$url",
    "STAFFCARD_API_KEY=$key",
    'DATA_DIR=./data',
    'LOG_LEVEL=INFO',
    'SYNC_COMMANDS=true'
)
[IO.File]::WriteAllLines((Join-Path $PSScriptRoot '.env'), $lines)

Write-Host ''
Write-Host 'Done. Start the bot with start.bat.' -ForegroundColor Green
Read-Host 'Press Enter to close'
