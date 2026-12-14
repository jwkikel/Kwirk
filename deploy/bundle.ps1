<#
.SYNOPSIS
  Packs the whole repository into ONE small file, to carry to another machine that cannot reach the Git remote.

.DESCRIPTION
  A "git bundle" is a complete copy of the repository's history in a single file (about half a megabyte for
  Kwirk). This script makes one safely:
    1. refuses if there are uncommitted changes (they would not be in the bundle, and you would not notice);
    2. scans every commit for obvious secrets (private keys, cloud keys, tokens, committed .env files) and
       refuses if it finds any;
    3. writes <OutDir>\kwirk.bundle, checks it, records its SHA-256 hash, and writes RECEIVE.txt with the
       exact commands for the other machine.
  The file always has the same name, so the other machine can keep one fixed path and just run `git pull`
  after each new copy. Every bundle is complete, so nothing can get out of step if you miss one.

  The bundle holds committed files only. It never includes .env files, SSH keys, or anything git-ignored.

.EXAMPLE
  deploy\bundle.ps1                      # writes ~\kwirk-transfer\kwirk.bundle

.EXAMPLE
  deploy\bundle.ps1 -OutDir E:\          # straight onto a USB stick
#>
param(
  [string] $OutDir = (Join-Path $HOME "kwirk-transfer"),
  [string] $Root = (Split-Path -Parent $PSScriptRoot),   # the repository (changed only by tests)
  [switch] $AllowDirty,                                   # bundle even though there are uncommitted changes
  [switch] $SkipSecretScan                                # skip the secret scan (not recommended)
)

$ErrorActionPreference = "Stop"

# git writes progress to stderr; under "Stop" that would be treated as an error. Run it tolerantly instead
# and judge by the exit code.
function Invoke-Git([string[]] $arguments) {
  $out = & { $ErrorActionPreference = "Continue"; git -C $Root @arguments 2>&1 | ForEach-Object { "$_" } }
  if ($LASTEXITCODE -ne 0) { throw "git $($arguments -join ' ') failed:`n$($out -join "`n")" }
  return $out
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "git is not installed." }
if (-not (Test-Path (Join-Path $Root ".git"))) { throw "$Root is not a git repository." }

# 1. Uncommitted work would be silently left behind.
$dirty = @(Invoke-Git @("status", "--porcelain"))
if ($dirty.Count -gt 0 -and -not $AllowDirty) {
  throw "There are uncommitted changes, and they would NOT be in the bundle:`n  $($dirty -join "`n  ")`nCommit them first (or pass -AllowDirty to bundle only what is committed)."
}

# 2. Secrets in any commit, ever. High-confidence patterns only, so a hit is worth stopping for.
if (-not $SkipSecretScan) {
  $commits = @(Invoke-Git @("rev-list", "--all"))
  $patterns = [ordered]@{
    "a private key"          = "-----BEGIN (RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY"
    "an AWS access key id"   = "AKIA[0-9A-Z]{16}"
    "a GitHub token"         = "gh[pousr]_[A-Za-z0-9]{30,}"
    "an API key (sk-...)"    = "sk-[A-Za-z0-9_-]{20,}"
    "a Slack token"          = "xox[abprs]-[A-Za-z0-9-]{10,}"
  }
  $found = New-Object System.Collections.Generic.List[string]
  foreach ($name in $patterns.Keys) {
    # "-e" matters: a pattern that starts with dashes (a private key header) would otherwise be read as an option.
    $hits = & { $ErrorActionPreference = "Continue"; git -C $Root grep -I -l -E -e $patterns[$name] @commits 2>$null }
    foreach ($h in @($hits)) { if ($h) { $found.Add("$name in $(($h -split ':', 2)[1])") } }
  }
  $names = & { $ErrorActionPreference = "Continue"; git -C $Root log --all --name-only --pretty=format: 2>$null } |
    Where-Object { $_ } | Sort-Object -Unique |
    Where-Object { $_ -match "(^|/)(\.env(\..+)?|.*\.pem|.*\.key|id_(rsa|ed25519|ecdsa)|credentials)$" -and $_ -notmatch "\.example$" }
  foreach ($n in @($names)) { $found.Add("a file that looks like a secret was committed at some point: $n") }
  if ($found.Count -gt 0) {
    throw "Stopping: the history appears to contain secrets, and a bundle carries all of it.`n  $(($found | Sort-Object -Unique) -join "`n  ")`nRemove them from the history first (rotate the secret too), or pass -SkipSecretScan if these are false positives."
  }
}

# 3. Make, check and describe the bundle.
New-Item -ItemType Directory -Force $OutDir | Out-Null
$bundle = Join-Path $OutDir "kwirk.bundle"
if (Test-Path $bundle) { Remove-Item $bundle -Force }
Invoke-Git @("bundle", "create", $bundle, "--all") | Out-Null
$verify = Invoke-Git @("bundle", "verify", $bundle)
if (-not ($verify -match "okay")) { throw "The bundle did not verify:`n$($verify -join "`n")" }

$hash = (Get-FileHash -Algorithm SHA256 $bundle).Hash.ToLower()
[System.IO.File]::WriteAllText("$bundle.sha256", "$hash  kwirk.bundle`n", (New-Object System.Text.UTF8Encoding($false)))
$head = (Invoke-Git @("log", "--oneline", "-1"))[0]
$branch = (Invoke-Git @("rev-parse", "--abbrev-ref", "HEAD"))[0]
$kb = [math]::Round((Get-Item $bundle).Length / 1KB)

$receive = @"
HOW TO USE kwirk.bundle ON THE OTHER MACHINE
============================================
This file is a complete copy of the Kwirk repository (every commit, committed files only).
Made: $((Get-Date).ToString("yyyy-MM-dd HH:mm")) from branch "$branch", at: $head
SHA-256: $hash

FIRST TIME
  1. Copy kwirk.bundle to a fixed place, for example  C:\Users\<you>\kwirk-transfer\kwirk.bundle
     (or ~/kwirk-transfer/kwirk.bundle).  Always use the SAME path.
  2. Check it arrived intact (PowerShell). The result must equal the SHA-256 above:
         (Get-FileHash -Algorithm SHA256 C:\Users\<you>\kwirk-transfer\kwirk.bundle).Hash
  3. Create the working copy:
         git clone C:\Users\<you>\kwirk-transfer\kwirk.bundle kwirk
         cd kwirk
         git branch --show-current          # should print: main

EVERY LATER UPDATE (after you make a new bundle on the work machine)
  1. Copy the new kwirk.bundle over the old one, at the same path, and check its hash again.
  2. In the working copy:      git pull
  The bundle acts as the "remote", so deploy\ship.ps1 sees the checkout as up to date and needs no extra switch.

IF YOU CHANGE CODE ON THIS MACHINE AND NEED IT BACK ON THE WORK MACHINE
  1. Commit it here, then run  deploy\bundle.ps1  (it writes a bundle of this checkout).
  2. Carry that kwirk.bundle to the work machine and run, in its repository:
         git pull <path to that kwirk.bundle> main
         git push
  Avoid editing on both machines at the same time: if both change the same files, git will ask you to merge.

The bundle contains no secrets: no .env files, no SSH keys, nothing git-ignored. Do not email it or upload it
anywhere you would not put the source code itself.
"@
[System.IO.File]::WriteAllText((Join-Path $OutDir "RECEIVE.txt"), ($receive -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))

Write-Host ""
Write-Host "Bundle:   $bundle  ($kb KB)"
Write-Host "Contents: all commits, up to  $head"
Write-Host "SHA-256:  $hash"
Write-Host "Also wrote kwirk.bundle.sha256 and RECEIVE.txt (the steps for the other machine) in $OutDir"
Write-Host ""
Write-Host "Next: copy the whole folder's three files to the other machine, then follow RECEIVE.txt."
