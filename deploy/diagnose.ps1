<#
.SYNOPSIS
  Collects a redacted health report about the Kwirk server and your connection to it, for troubleshooting.

.DESCRIPTION
  Run this on the machine you deploy from, when something is wrong. It:
    1. checks what it can see from outside: DNS, whether the server's ports answer, whether SSH completes,
       and whether the public site answers its health check;
    2. over SSH, runs deploy/diagnose-remote.sh on the server (read-only) for the containers, logs, disk,
       memory, firewall, certificate, backups and database counts;
    3. runs the .env preflight check on a temporary copy of the server's settings (then deletes the copy);
    4. saves everything to deploy/.diagnostics/diagnostics-<time>.txt (git-ignored).
  Secrets, tokens, passwords and email addresses are removed from the server's output, and .env values are
  never printed. Read the report before you share it. Paste it into your Claude session, or run with
  -Clipboard to copy it.

  Works in Windows PowerShell and PowerShell 7. If SSH cannot connect (for example from a network that
  blocks it) the report is still produced, with everything that can be checked without SSH.

.EXAMPLE
  deploy\diagnose.ps1                 # uses the ssh shortcut "kwirk"

.EXAMPLE
  deploy\diagnose.ps1 -Server deploy@198.199.85.236 -Clipboard
#>
param(
  [string] $Server = "kwirk",             # user@host or an ssh shortcut
  [string] $Path = "/opt/megaflair",      # the stack's folder on the server
  [string] $Domain = "kwirk.app",         # the public site name, for the outside-in checks
  [string] $OutFile,                      # where to save (default: deploy/.diagnostics/...)
  [switch] $Clipboard                     # also copy the report to the clipboard
)

$ErrorActionPreference = "Continue"
$onWindows = ($PSVersionTable.PSEdition -ne "Core") -or ($IsWindows -eq $true)

# Removes the obvious secrets from text. The server-side script does the same before its output leaves
# the server; this covers what is gathered on this machine.
function Hide-Secrets([string] $text) {
  $t = $text
  $t = [regex]::Replace($t, '(://[^/:@\s]+:)[^@\s]+@', '$1***@')
  $t = [regex]::Replace($t, '(?i)(token=)[A-Za-z0-9_%-]+', '$1***')
  $t = [regex]::Replace($t, '(?i)(Bearer )[A-Za-z0-9._~+/=-]+', '$1***')
  $t = [regex]::Replace($t, '(?i)((?:password|passwd|secret|api[_-]?key|access[_-]?key|token)[A-Za-z_]*"?[=:]\s*"?)[^"\s,}]+', '$1***')
  $t = [regex]::Replace($t, '[A-Fa-f0-9]{32,}', '<hex-redacted>')
  return $t
}

function Test-TcpPort([string] $hostName, [int] $port, [int] $timeoutMs = 6000) {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $c.BeginConnect($hostName, $port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne($timeoutMs)) { return "no answer within $($timeoutMs / 1000) s" }
    $c.EndConnect($iar)
    return "open"
  } catch { return "refused or unreachable ($($_.Exception.Message))" } finally { $c.Close() }
}

# What the server greets with on port 22. A real SSH server sends "SSH-2.0-..." at once.
function Get-SshBanner([string] $hostName, [int] $timeoutMs = 8000) {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $c.BeginConnect($hostName, 22, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne($timeoutMs)) { return "(connect timed out)" }
    $c.EndConnect($iar)
    $s = $c.GetStream(); $s.ReadTimeout = $timeoutMs
    $buf = New-Object byte[] 200
    try { $n = $s.Read($buf, 0, 200); return ([Text.Encoding]::ASCII.GetString($buf, 0, $n)).Trim() } catch { return "(no greeting arrived)" }
  } catch { return "(error: $($_.Exception.Message))" } finally { $c.Close() }
}

function Invoke-Diagnose {
  $root = Split-Path -Parent $PSScriptRoot
  $report = New-Object System.Collections.Generic.List[string]
  $problems = New-Object System.Collections.Generic.List[string]
  $section = { param($title) $report.Add(""); $report.Add("=== $title") }
  $line = { param($text) $report.Add($text) }

  $report.Add("Kwirk diagnostic report (collected on the deploy machine)")
  $report.Add("collected: $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))")

  # ---- this machine ----
  & $section "This machine"
  & $line "PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition)) on $([System.Environment]::OSVersion.VersionString)"
  foreach ($tool in "git", "ssh", "scp", "node", "docker") {
    $cmd = Get-Command $tool -ErrorAction SilentlyContinue
    & $line ("{0,-7} {1}" -f $tool, $(if ($cmd) { "found" } else { "NOT found" }))
  }
  if (Get-Command git -ErrorAction SilentlyContinue) {
    $sha = (git -C $root rev-parse --short HEAD 2>$null)
    $msg = (git -C $root log -1 --format=%s 2>$null)
    $branch = (git -C $root rev-parse --abbrev-ref HEAD 2>$null)
    $dirty = (git -C $root status --porcelain 2>$null)
    & $line "code here: $branch @ $sha ($msg)$(if ($dirty) { ' [UNCOMMITTED CHANGES]' })"
    $counts = (git -C $root rev-list --left-right --count "HEAD...@{u}" 2>$null)
    if ($counts) { $a, $b = $counts -split "\s+"; & $line "compared with the remote (as last fetched): $a ahead, $b behind" }
  }

  # ---- resolve the real address behind an ssh shortcut ----
  $hostIp = $null
  if (Get-Command ssh -ErrorAction SilentlyContinue) {
    $hostIp = (@(ssh -G $Server 2>$null) | Where-Object { $_ -match "^hostname " } | Select-Object -First 1) -replace "^hostname ", ""
  }
  if (-not $hostIp) { $hostIp = ($Server -split "@")[-1] }

  # ---- from outside ----
  & $section "From this network to the server ($hostIp)"
  foreach ($p in 22, 80, 443) { & $line ("port {0,-3}: {1}" -f $p, (Test-TcpPort $hostIp $p)) }
  $banner = Get-SshBanner $hostIp
  & $line "SSH greeting: $banner"
  if ($banner -notmatch "^SSH-2\.0") { $problems.Add("the server did not send an SSH greeting from this network") }

  & $section "DNS for $Domain"
  try {
    $addrs = [System.Net.Dns]::GetHostAddresses($Domain) | ForEach-Object { $_.IPAddressToString }
    & $line "$Domain resolves to: $($addrs -join ', ')"
    if ($addrs -notcontains $hostIp) { & $line "NOTE: that is not $hostIp. If it is a Cloudflare address, the DNS record is proxied (orange cloud): set it to DNS only until the certificate is issued."; $problems.Add("DNS does not point at the server") }
  } catch { & $line "could not resolve $Domain ($($_.Exception.Message))"; $problems.Add("$Domain does not resolve") }

  & $section "Public health check: https://$Domain/api/v1/health"
  $curl = if ($onWindows) { "curl.exe" } else { "curl" }
  if (Get-Command $curl -ErrorAction SilentlyContinue) {
    $tmp = [System.IO.Path]::GetTempFileName()
    $out = & $curl -sS -m 20 -o $tmp -w "HTTP %{http_code}, certificate check: %{ssl_verify_result} (0 = valid), time: %{time_total}s" "https://$Domain/api/v1/health" 2>&1
    & $line ("$out".Trim())
    $body = (Get-Content $tmp -Raw -ErrorAction SilentlyContinue); if ($body) { & $line "body: $($body.Trim().Substring(0, [Math]::Min(200, $body.Trim().Length)))" }
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    if ("$out" -notmatch "HTTP 200") { $problems.Add("the public site did not answer its health check") }
  } else { & $line "(curl not available here)" }

  # ---- over ssh ----
  & $section "SSH"
  $sshOk = $false
  if (Get-Command ssh -ErrorAction SilentlyContinue) {
    ssh -o BatchMode=yes -o ConnectTimeout=15 $Server "true" 2>&1 | Out-Null
    $sshOk = ($LASTEXITCODE -eq 0)
  }
  if ($sshOk) {
    & $line "connected to $Server"

    # The preflight check on a temporary copy of the server's settings
    & $section ".env preflight (checked on a temporary copy, now deleted)"
    $tmpEnv = Join-Path ([System.IO.Path]::GetTempPath()) ("kwirk-diag-" + [guid]::NewGuid().ToString("N") + ".env")
    try {
      scp -q "${Server}:$Path/.env" $tmpEnv 2>&1 | Out-Null
      $checker = Join-Path $root "scripts/check-deploy-env.mjs"
      if ((Test-Path $tmpEnv) -and (Get-Command node -ErrorAction SilentlyContinue) -and (Test-Path $checker)) {
        $args2 = @($checker, $tmpEnv)
        if ($hostIp -match "^\d{1,3}(\.\d{1,3}){3}$") { $args2 += @("--ip", $hostIp) }
        (node @args2 2>&1) | ForEach-Object { & $line (Hide-Secrets "$_") }
      } elseif (-not (Test-Path $tmpEnv)) { & $line "could not copy $Path/.env (does it exist?)" }
      else { & $line "(skipped: node or scripts/check-deploy-env.mjs not available on this machine)" }
    } finally { Remove-Item $tmpEnv -Force -ErrorAction SilentlyContinue }

    # The server-side report (read-only)
    & $section "Server report"
    $remoteScript = Join-Path $PSScriptRoot "diagnose-remote.sh"
    scp -q $remoteScript "${Server}:/tmp/kwirk-diagnose.sh" 2>&1 | Out-Null
    $remoteOut = ssh $Server "APP_DIR='$Path' bash /tmp/kwirk-diagnose.sh; rm -f /tmp/kwirk-diagnose.sh" 2>&1
    foreach ($l in $remoteOut) { & $line (Hide-Secrets "$l") }
  } else {
    & $line "COULD NOT OPEN AN SSH SESSION to $Server."
    & $line "Likely causes, most common first: this network or computer blocks SSH sessions (the TCP port may still look"
    & $line "open above, but the session stalls after the handshake); the key is not authorised on the server; the server"
    & $line "is down or still booting. From a computer on a network that allows SSH, run this script there; or open the"
    & $line "provider's web console and run:  bash /opt/megaflair/diagnose-remote.sh   (if it has been copied there)."
    $problems.Add("SSH could not connect from this machine")
  }

  & $section "Summary of what looked wrong"
  if ($problems.Count -eq 0) { & $line "nothing obviously wrong from the checks above" } else { $problems | ForEach-Object { & $line "- $_" } }
  $report.Add("")
  $report.Add("=== End of report")

  # ---- save ----
  if (-not $OutFile) {
    $dir = Join-Path $PSScriptRoot ".diagnostics"
    New-Item -ItemType Directory -Force $dir | Out-Null
    $OutFile = Join-Path $dir ("diagnostics-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".txt")
  }
  [System.IO.File]::WriteAllLines($OutFile, $report, (New-Object System.Text.UTF8Encoding($false)))
  if ($Clipboard) { Set-Clipboard -Value ($report -join [Environment]::NewLine) }

  Write-Host ""
  Write-Host "Report saved: $OutFile ($($report.Count) lines)"
  if ($problems.Count -gt 0) { Write-Host "Things that looked wrong:"; $problems | ForEach-Object { Write-Host "  - $_" } } else { Write-Host "Nothing obviously wrong." }
  Write-Host "Read it, then paste it into your Claude session (or use -Clipboard). Secrets are removed, but check before sharing."
}

# Allow tests to load the functions above without running anything ( . .\diagnose.ps1 ).
if ($MyInvocation.InvocationName -ne ".") { Invoke-Diagnose }
