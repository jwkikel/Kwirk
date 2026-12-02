<#
.SYNOPSIS
  Builds MegaFlair on this machine and deploys it to your server over SSH.

.DESCRIPTION
  1. Builds the production image here (so a small server never has to compile anything).
  2. Copies it, and the Compose files, to the server (no registry and no Git access needed there).
  3. Records the new version in the server's .env and restarts the stack. The database migrates
     automatically before the app starts.

  Needs on this machine: Docker, git, and the Windows OpenSSH client (ssh, scp). On the server: Docker
  with the Compose plugin, a deploy folder containing a filled-in .env (see docs/07-deploying.md).

.EXAMPLE
  deploy\ship.ps1 -Server deploy@203.0.113.10

.EXAMPLE
  deploy\ship.ps1 -Server deploy@megaflair.example.com -Path /opt/megaflair -Rollback 3f2a9c1
#>
param(
  [Parameter(Mandatory = $true)] [string] $Server,          # user@host
  [string] $Path = "/opt/megaflair",                         # deploy folder on the server
  [string] $Rollback                                        # an earlier tag to go back to; skips the build
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Run([string] $what, [scriptblock] $block) {
  Write-Host "==> $what"
  & $block
  if ($LASTEXITCODE -ne 0) { throw "Failed: $what (exit code $LASTEXITCODE)" }
}

if ($Rollback) {
  # The older image is still on the server (images are kept for a while); just point .env back at it.
  $tag = $Rollback
} else {
  Push-Location $root
  try {
    $dirty = git status --porcelain
    if ($dirty) { throw "The working tree has uncommitted changes. Commit them first, so the deployed version is a known commit." }
    $tag = (git rev-parse --short HEAD).Trim()
    Run "Building the image megaflair:$tag (this takes a few minutes)" { docker build -t "megaflair:$tag" . }
    $tar = Join-Path ([System.IO.Path]::GetTempPath()) "megaflair-$tag.tar"
    Run "Saving the image" { docker save -o $tar "megaflair:$tag" }
  } finally {
    Pop-Location
  }
}

Run "Making sure $Path exists on the server" { ssh $Server "mkdir -p '$Path/backup'" }

if (-not $Rollback) {
  Run "Uploading the image (compressed in transit)" { scp -C $tar "${Server}:/tmp/megaflair-$tag.tar" }
  Run "Loading the image on the server" { ssh $Server "docker load -i /tmp/megaflair-$tag.tar && rm /tmp/megaflair-$tag.tar" }
  Remove-Item $tar -ErrorAction SilentlyContinue

  Run "Uploading the Compose files" {
    scp "$PSScriptRoot/docker-compose.yml" "$PSScriptRoot/Caddyfile" "${Server}:$Path/"
  }
  Run "Uploading the backup service" {
    scp "$PSScriptRoot/backup/Dockerfile" "$PSScriptRoot/backup/backup.sh" "${Server}:$Path/backup/"
  }
}

# Record the version in .env (replacing any earlier IMAGE_TAG line), then start the new version.
$remote = @"
set -e
cd '$Path'
test -f .env || { echo 'No .env in $Path yet: create it from .env.example first (docs/07-deploying.md).' >&2; exit 1; }
grep -v '^IMAGE_TAG=' .env > .env.new || true
echo 'IMAGE_TAG=$tag' >> .env.new
mv .env.new .env
chmod 600 .env
docker compose build backup
docker compose up -d --no-build --remove-orphans
docker image prune -af --filter 'until=720h' >/dev/null
docker compose ps
"@
# This file may have Windows line endings, which would reach the server's shell as stray \r characters.
$remote = $remote -replace "`r", ""
Run "Starting version $tag" { ssh $Server $remote }

Write-Host ""
Write-Host "Deployed $tag. Check it: https://<your domain>/api/v1/health should answer {`"ok`":true}."
Write-Host "To go back to the previous version: deploy\ship.ps1 -Server $Server -Rollback <previous tag>"
