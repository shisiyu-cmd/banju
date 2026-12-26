# 构建并发布到 Cloudflare Pages（带重试）
# 用法：powershell -ExecutionPolicy Bypass -File tools\deploy_pages.ps1 [-SkipBuild] [-Retries 60] [-Delay 120]
param(
  [switch]$SkipBuild,
  [int]$Retries = 60,
  [int]$Delay = 120
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$web = Join-Path $root "web"
$node = Join-Path $env:USERPROFILE ".dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if (-not (Test-Path $node)) { $node = "node" }
$py = Join-Path (Split-Path -Parent $root) "bot_env\Scripts\python.exe"
$env:CLOUDFLARE_ACCOUNT_ID = "YOUR_CLOUDFLARE_ACCOUNT_ID"
$env:TEMP = Join-Path $web ".tmp"
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP | Out-Null

if (-not $SkipBuild) {
  Push-Location $web
  & $node node_modules\typescript\bin\tsc --noEmit -p tsconfig.json
  if ($LASTEXITCODE -ne 0) { Pop-Location; throw "tsc 失败" }
  & $node node_modules\vite\bin\vite.js build
  Pop-Location
  if (Test-Path $py) { & $py -X utf8 (Join-Path $root "tools\pack_pages.py") }
}

Push-Location $root
for ($i = 1; $i -le $Retries; $i++) {
  $out = & $node node_modules\wrangler\bin\wrangler.js pages deploy dist-pages --project-name banju --branch main --commit-dirty=true 2>&1
  if (($out -join "`n") -match "Deployment complete|Deployment is available") {
    Write-Host "DEPLOYED on try $i"
    $out | Select-String "https://" | Select-Object -Last 2
    Pop-Location
    exit 0
  }
  Write-Host "try $i failed"
  Start-Sleep -Seconds $Delay
}
Pop-Location
exit 1
