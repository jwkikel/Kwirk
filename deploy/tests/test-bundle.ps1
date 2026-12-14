<#
Tests deploy/bundle.ps1 in throwaway repositories (nothing real is touched). Run with:  npm run test:deploy-scripts

It checks that the bundle is made and verifies; that uncommitted changes and secrets (even ones deleted from
later commits) are refused, with no false alarms on ordinary text; and the whole hand-off loop between two
machines: send, receive, update with a plain `git pull`, stay "in sync" for ship.ps1's guard, and send a fix back.
#>
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$bundleScript = Join-Path $repo "deploy/bundle.ps1"
$shipScript = Join-Path $repo "deploy/ship.ps1"
$w = Join-Path ([System.IO.Path]::GetTempPath()) ("kwirk-bundle-test-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory $w | Out-Null
$shell = if ($PSVersionTable.PSEdition -eq "Core") { "pwsh" } else { "powershell" }

$pass = 0; $fail = 0
function Check($name, $cond, $detail = "") { if ([bool]$cond) { $script:pass++; "  PASS  $name" } else { $script:fail++; "  FAIL  $name   $detail" } }
function Git-In($dir, [string[]] $a) { & { $ErrorActionPreference = "Continue"; git -C $dir @a 2>&1 | ForEach-Object { "$_" } } }
function Try-Bundle($root, $out, [string[]] $extra = @()) {
  # The child script is SUPPOSED to print errors in the refusal cases; do not let that abort this test.
  $o = & { $ErrorActionPreference = "Continue"; & $shell -NoProfile -ExecutionPolicy Bypass -File $bundleScript -Root $root -OutDir $out @extra 2>&1 | ForEach-Object { "$_" } }
  return @{ ok = ($LASTEXITCODE -eq 0); text = ($o -join "`n") }
}
function New-Repo($path) {
  Git-In $w @("init", "-q", $path) | Out-Null
  foreach ($kv in @("user.email=t@t", "user.name=t", "core.autocrlf=false")) { $k, $v = $kv -split "=", 2; Git-In $path @("config", $k, $v) | Out-Null }
  Git-In $path @("checkout", "-q", "-b", "main") | Out-Null
  [IO.File]::WriteAllText("$path/a.txt", "1"); Git-In $path @("add", "-A") | Out-Null; Git-In $path @("commit", "-q", "-m", "first") | Out-Null
}
function Id([string] $n) { "$n-" + [guid]::NewGuid().ToString("N").Substring(0, 6) }

try {
  $work = Join-Path $w "work"; New-Repo $work

  "=== a clean repository makes a verified bundle, a hash file and instructions"
  $r = Try-Bundle $work (Join-Path $w "out"); Check "makes a bundle" $r.ok $r.text
  Check "git itself verifies it" ((Git-In $work @("bundle", "verify", (Join-Path $w "out/kwirk.bundle"))) -match "okay")
  Check "the hash file matches" ((Get-Content (Join-Path $w "out/kwirk.bundle.sha256")) -match (Get-FileHash -Algorithm SHA256 (Join-Path $w "out/kwirk.bundle")).Hash.ToLower())
  $recv = Get-Content (Join-Path $w "out/RECEIVE.txt") -Raw
  Check "RECEIVE.txt explains first use and updates" (($recv -match "git clone") -and ($recv -match "git pull") -and ($recv -match "SHA-256"))

  "=== uncommitted changes are refused (they would be silently left out)"
  [IO.File]::WriteAllText("$work/a.txt", "edited"); $r = Try-Bundle $work (Join-Path $w "o2")
  Check "refuses, naming the file, and writes nothing" ((-not $r.ok) -and ($r.text -match "a\.txt") -and -not (Test-Path (Join-Path $w "o2/kwirk.bundle")))
  Check "-AllowDirty overrides" (Try-Bundle $work (Join-Path $w "o2") @("-AllowDirty")).ok
  Git-In $work @("checkout", "-q", "--", "a.txt") | Out-Null

  "=== secrets hidden in a commit that was later deleted are still caught"
  $cases = [ordered]@{
    "private key (OpenSSH)" = "-----BEGIN OPENSSH PRIVATE KEY-----`nabc`n-----END OPENSSH PRIVATE KEY-----"
    "private key (RSA)"     = "-----BEGIN RSA PRIVATE KEY-----`nabc"
    "AWS access key id"     = "aws = AKIAIOSFODNN7EXAMPLE"
    "GitHub token"          = "token = ghp_0123456789abcdefghijklmnopqrstuvwxyzAB"
    "API key (sk-)"         = "key = sk-abcdefghijklmnopqrstuvwx"
    "Slack token"           = "xoxb-1234567890-abcdefghij"
  }
  foreach ($name in $cases.Keys) {
    $t = Join-Path $w (Id "leak"); New-Repo $t
    [IO.File]::WriteAllText("$t/leak.txt", $cases[$name]); Git-In $t @("add", "-A") | Out-Null; Git-In $t @("commit", "-q", "-m", "leak") | Out-Null
    Git-In $t @("rm", "-q", "leak.txt") | Out-Null; Git-In $t @("commit", "-q", "-m", "remove") | Out-Null
    $r = Try-Bundle $t (Join-Path $w (Id "out"))
    Check "$name refused" ((-not $r.ok) -and ($r.text -match "history appears to contain secrets")) $r.text
  }
  $t = Join-Path $w "envrepo"; New-Repo $t; [IO.File]::WriteAllText("$t/.env", "X=1"); Git-In $t @("add", "-f", ".env") | Out-Null; Git-In $t @("commit", "-q", "-m", "env") | Out-Null
  $r = Try-Bundle $t (Join-Path $w "oe"); Check "a committed .env file is refused" ((-not $r.ok) -and ($r.text -match "\.env"))
  Check "-SkipSecretScan overrides" (Try-Bundle $t (Join-Path $w "oe2") @("-SkipSecretScan")).ok

  "=== ordinary text is not flagged"
  $t = Join-Path $w "clean"; New-Repo $t; [IO.File]::WriteAllText("$t/n.txt", "password = hunter2`nsk-short`nBEGIN CERTIFICATE`nghp_tooshort"); Git-In $t @("add", "-A") | Out-Null; Git-In $t @("commit", "-q", "-m", "notes") | Out-Null
  Check "short strings and ordinary words pass" (Try-Bundle $t (Join-Path $w "oc")).ok

  "=== the hand-off loop between two machines"
  $transfer = Join-Path $w "m2-transfer"; New-Item -ItemType Directory $transfer | Out-Null
  Try-Bundle $work (Join-Path $w "send") | Out-Null; Copy-Item (Join-Path $w "send/kwirk.bundle") (Join-Path $transfer "kwirk.bundle")
  New-Item -ItemType Directory (Join-Path $w "m2") | Out-Null
  Git-In (Join-Path $w "m2") @("clone", "-q", (Join-Path $transfer "kwirk.bundle"), "kwirk") | Out-Null; $box = Join-Path $w "m2/kwirk"
  foreach ($kv in @("user.email=t@t", "user.name=t")) { $k, $v = $kv -split "=", 2; Git-In $box @("config", $k, $v) | Out-Null }
  Check "the clone has the same commit" ((Git-In $box @("rev-parse", "HEAD")) -eq (Git-In $work @("rev-parse", "HEAD")))
  [IO.File]::WriteAllText("$work/b.txt", "2"); Git-In $work @("add", "-A") | Out-Null; Git-In $work @("commit", "-q", "-m", "second") | Out-Null
  Try-Bundle $work (Join-Path $w "send") | Out-Null; Copy-Item (Join-Path $w "send/kwirk.bundle") (Join-Path $transfer "kwirk.bundle") -Force
  Git-In $box @("pull", "-q") | Out-Null
  Check "a plain 'git pull' brings the update" ((Git-In $box @("rev-parse", "HEAD")) -eq (Git-In $work @("rev-parse", "HEAD")))
  $c = (Git-In $box @("rev-list", "--left-right", "--count", "HEAD...origin/main")) -split "\s+"
  Check "the checkout counts as in sync (0 ahead, 0 behind)" (($c[0] -eq "0") -and ($c[1] -eq "0")) ($c -join "/")

  $guard = ((Get-Content $shipScript -Raw -Encoding UTF8) -split "# When you work from more than one machine")[1] -split "# Check the server's \.env BEFORE" | Select-Object -First 1
  [IO.File]::WriteAllText((Join-Path $w "guard.ps1"), "`$ErrorActionPreference='Stop'; `$Rollback=`$null; `$AllowUnpushed=`$false; `$root='$box'`n# When you work from more than one machine$guard`nWrite-Output 'GUARD PASSED'")
  $g = & { $ErrorActionPreference = "Continue"; & $shell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $w "guard.ps1") 2>&1 | ForEach-Object { "$_" } }
  Check "ship.ps1's guard passes without -AllowUnpushed" (($g -join " ") -match "GUARD PASSED") ($g -join " ")

  [IO.File]::WriteAllText("$box/fix.txt", "f"); Git-In $box @("add", "-A") | Out-Null; Git-In $box @("commit", "-q", "-m", "fix on the deploy machine") | Out-Null
  Try-Bundle $box (Join-Path $w "back") | Out-Null
  Git-In $work @("pull", "-q", (Join-Path $w "back/kwirk.bundle"), "main") | Out-Null
  Check "a fix made on the deploy machine comes back" ((Test-Path "$work/fix.txt") -and (Test-Path "$work/b.txt"))
} finally {
  Remove-Item $w -Recurse -Force -ErrorAction SilentlyContinue
}
""
"RESULT: $pass passed, $fail failed"
exit $(if ($fail -eq 0) { 0 } else { 1 })
