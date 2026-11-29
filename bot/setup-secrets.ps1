# StaffCard bot: one-time setup.
# 1. Makes a new random bot key and saves it on Cloudflare (BOT_API_KEY), so the website trusts the bot.
# 2. Writes the bot's .env with your Discord token, the same key and your staff server ID.
# Run it: right-click this file -> "Run with PowerShell" (or: powershell -ExecutionPolicy Bypass -File setup-secrets.ps1)

$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

Write-Host ''
Write-Host 'StaffCard bot setup' -ForegroundColor Magenta
Write-Host '-------------------'

if (Test-Path .env) {
    $answer = Read-Host '.env already exists. Replace it? (y/N)'
    if ($answer -notmatch '^[yY]') { Write-Host 'Nothing changed.'; exit 0 }
}

# Discord token (hidden while typing)
$secure = Read-Host 'Paste the bot token (Developer Portal -> your app -> Bot -> Reset Token)' -AsSecureString
$token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if ([string]::IsNullOrWhiteSpace($token)) { throw 'No token entered.' }

$guild = Read-Host 'Your StaffCard Discord server ID (right-click the server icon -> Copy Server ID; Enter to skip)'
$url = Read-Host 'Website address (Enter for https://staffcard.pages.dev)'
if ([string]::IsNullOrWhiteSpace($url)) { $url = 'https://staffcard.pages.dev' }

# 48 random bytes -> URL-safe key (64 chars)
$bytes = New-Object byte[] 48
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$key = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')

Write-Host ''
Write-Host 'Saving the bot key on Cloudflare (a browser login may open the first time)...' -ForegroundColor Cyan
$key | npx --yes wrangler@4 pages secret put BOT_API_KEY --project-name staffcard
if ($LASTEXITCODE -ne 0) { throw 'Cloudflare did not accept the key. Run "npx wrangler login" and try again.' }

$lines = @(
    '# Written by setup-secrets.ps1. Never share or commit this file.',
    "DISCORD_TOKEN=$token",
    "STAFFCARD_URL=$url",
    "STAFFCARD_API_KEY=$key",
    "STAFF_GUILD_ID=$guild",
    'DATA_DIR=./data',
    'LOG_LEVEL=INFO',
    'SYNC_COMMANDS=true'
)
[IO.File]::WriteAllLines((Join-Path $PSScriptRoot '.env'), $lines)

Write-Host ''
Write-Host 'Done. The key is saved on Cloudflare and in .env.' -ForegroundColor Green
Write-Host 'Cloudflare uses the new key from the next deploy. To apply it now, redeploy the site'
Write-Host '(push to main, or Cloudflare dashboard -> Pages -> staffcard -> Deployments -> Retry).'
Write-Host 'Then start the bot with start.bat.'
Read-Host 'Press Enter to close'
