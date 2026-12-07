# 从线上把数据库整份拉回本地（免费容器一重建就清零，测试数据只能靠这个留住）
# 用法：在项目根直接跑  powershell -ExecutionPolicy Bypass -File scripts/backup/backup_prod.ps1
# 每次生成两个文件到 data/export/：prod-<时间>.db（标准 SQLite）和 prod-<时间>.json（统计摘要）
param(
  [string]$Base = 'https://ai-interview-coach-dev-18717.containers.snapdeploy.app',
  [string]$WakeUrl = 'https://snapdeploy.dev/api/public/wake/ai-interview-coach-dev-18717',
  [string]$Key = 'ivc-backup-2026'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$outDir = Join-Path $projectRoot 'data\export'
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }

# 1. 容器在睡觉就先叫醒，最多等 150 秒
function Wait-Awake {
  param([int]$TimeoutSec = 150)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $woken = $false
  while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
    try {
      Invoke-RestMethod -Uri "$Base/api/health" -TimeoutSec 8 | Out-Null
      return $true
    } catch {
      if (-not $woken) {
        Write-Host '容器在休眠，正在唤醒…'
        try { Invoke-RestMethod -Uri $WakeUrl -Method Post -TimeoutSec 15 | Out-Null } catch {}
        $woken = $true
      }
      Start-Sleep -Seconds 5
    }
  }
  return $false
}

if (-not (Wait-Awake)) {
  Write-Host '唤醒超时，线上不可达，未生成备份' -ForegroundColor Red
  exit 1
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$hdr = @{ 'x-admin-key' = $Key }

# 2. 先拿摘要，确认接口权限和数据量
try {
  $json = Invoke-RestMethod -Uri "$Base/api/admin/export.json" -Headers $hdr -TimeoutSec 30
} catch {
  $code = $_.Exception.Response.StatusCode.value__
  if ($code -eq 403) { Write-Host '密钥不对（403），检查 -Key 参数' -ForegroundColor Red }
  elseif ($code -eq 404) { Write-Host '线上还是旧版本（404），等部署完成再试' -ForegroundColor Red }
  else { Write-Host "导出失败：$code" -ForegroundColor Red }
  exit 1
}

$jsonPath = Join-Path $outDir "prod-$stamp.json"
$json | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $jsonPath -Encoding UTF8

# 3. 拉二进制库
$dbPath = Join-Path $outDir "prod-$stamp.db"
Invoke-WebRequest -Uri "$Base/api/admin/export" -Headers $hdr -TimeoutSec 120 -OutFile $dbPath | Out-Null
$sizeKb = [math]::Round((Get-Item -LiteralPath $dbPath).Length / 1024, 1)

Write-Host ''
Write-Host '备份完成' -ForegroundColor Green
Write-Host ("  用户 {0} / 场次 {1} / 已完成 {2} / 消息 {3}" -f $json.stats.users, $json.stats.sessions, $json.stats.finishedSessions, $json.stats.messages)
Write-Host "  库文件 $dbPath  ($sizeKb KB)"
Write-Host "  摘要   $jsonPath"
if ($json.stats.sessions -eq 0) {
  Write-Host '  注意：线上当前是空库，这次备份没有会话数据' -ForegroundColor Yellow
}
