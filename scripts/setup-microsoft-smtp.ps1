param(
  [ValidateSet('local', 'docker')][string]$Target = 'local',
  [string]$Sender,
  [string]$Recipient,
  [string]$TenantId,
  [string]$ClientId
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$configPath = if ($Target -eq 'docker') { Join-Path $projectRoot '.env' } else { Join-Path $projectRoot 'server/.env' }
$guid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
$email = '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'

Write-Host 'HR Digital - Microsoft 365 SMTP (OAuth) setup'
Write-Host 'Your IT administrator provides the tenant ID, client ID and client secret of the'
Write-Host 'Entra app registration that has SMTP.SendAsApp and access to the sending mailbox.'
Write-Host 'No mailbox password is used or stored.'
Write-Host "Settings will be saved in: $configPath"
if (-not $Sender) { $Sender = Read-Host 'Sending mailbox (e.g. hr@company.com)' }
if (-not $Recipient) {
  $Recipient = Read-Host "Test recipient email address (Enter for $Sender)"
  if (-not $Recipient) { $Recipient = $Sender }
}
foreach ($address in @($Sender, $Recipient)) {
  if ($address.Trim() -notmatch $email) { throw 'Enter one valid email address for each field.' }
}
if (-not $TenantId) { $TenantId = Read-Host 'Directory (tenant) ID' }
if (-not $ClientId) { $ClientId = Read-Host 'Application (client) ID' }
foreach ($id in @($TenantId, $ClientId)) {
  if ($id.Trim() -notmatch $guid) { throw 'Tenant ID and client ID look like 00000000-0000-0000-0000-000000000000. Copy them from the app registration Overview page.' }
}
$Sender = $Sender.Trim().ToLowerInvariant()
$Recipient = $Recipient.Trim().ToLowerInvariant()
$secret = Read-Host 'Client secret VALUE, not the secret ID (hidden)' -AsSecureString
$secretPointer = [IntPtr]::Zero
try {
  $secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  $clientSecret = ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)).Trim()
  if ($clientSecret.Length -lt 20 -or $clientSecret -match '["\s]') { throw 'That does not look like a client secret value. Copy the Value column (shown once when the secret is created), not the Secret ID.' }
  $settings = [ordered]@{
    EMAIL_TRANSPORT = 'smtp'
    SMTP_HOST = 'smtp.office365.com'
    SMTP_PORT = '587'
    SMTP_SECURE = 'false'
    SMTP_REQUIRE_TLS = 'true'
    SMTP_USER = $Sender
    SMTP_PASSWORD = ''
    SMTP_OAUTH_TENANT_ID = $TenantId.Trim()
    SMTP_OAUTH_CLIENT_ID = $ClientId.Trim()
    SMTP_OAUTH_CLIENT_SECRET = $clientSecret
    SMTP_OAUTH_CERTIFICATE = ''
    SMTP_FROM = "HR Digital <$Sender>"
    SMTP_TEST_RECIPIENTS = $Recipient
  }
  $config = if (Test-Path -LiteralPath $configPath) { [IO.File]::ReadAllText($configPath) } else { '' }
  foreach ($key in $settings.Keys) {
    $line = $key + '=' + '"' + $settings[$key] + '"'
    $pattern = '(?m)^\s*(?:export\s+)?' + [regex]::Escape($key) + '\s*=.*$'
    if ([regex]::IsMatch($config, $pattern)) {
      $replacement = $line
      $config = [regex]::Replace($config, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $replacement })
    } else { $config = $config.TrimEnd() + "`n" + $line + "`n" }
  }
  [IO.File]::WriteAllText($configPath, $config.TrimStart() + "`n", [Text.UTF8Encoding]::new($false))
} finally {
  if ($secretPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer) }
  $clientSecret = $null
  $settings = $null
  $config = $null
  $secret.Dispose()
}
Write-Host 'Microsoft 365 SMTP settings saved. The client secret was not printed.'
Write-Host 'Note the secret expiry date: email stops when it expires. Re-run this script with the new secret.'
if ($Target -eq 'docker') {
  Write-Host 'On your deployment server, recreate the app: docker compose up -d --build app'
} else {
  Write-Host 'Restart the API, then run: npm run smtp:check'
}
Write-Host 'In HR Digital open Training > Email automation > Check connection, then Send test email.'
