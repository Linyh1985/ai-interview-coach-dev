param(
  [switch]$NoWait
)
# 本地测试环境一键启动（同学局域网可用）
# 数据全部落在 <项目根>\data\interview.db，不经过线上容器，测完可以直接分析

$ErrorActionPreference = 'Stop'
$root = 'C:\Users\86177\Desktop\ai-interview-coach-dev'
$serverDir = Join-Path $root 'shop-server'
$webDir = Join-Path $root 'vite-project'

function Get-LanIp {
  $ips = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' }
  # 优先无线网卡，其次其它；VMware 虚拟网卡排最后
  $wlan = $ips | Where-Object { $_.InterfaceAlias -match 'WLAN|Wi-Fi|无线' } | Select-Object -First 1
  if ($wlan) { return $wlan.IPAddress }
  $other = $ips | Where-Object { $_.InterfaceAlias -notmatch 'VMware|Loopback|vEthernet' } | Select-Object -First 1
  if ($other) { return $other.IPAddress }
  return ($ips | Select-Object -First 1).IPAddress
}

function Test-Port($port) {
  return [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

Write-Host "== 检查端口 ==" -ForegroundColor Cyan
$backendUp = Test-Port 3000
$webUp = Test-Port 5173

if (-not $backendUp) {
  Write-Host "启动后端 3000 ..." -ForegroundColor Yellow
  Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $serverDir -WindowStyle Normal
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Port 3000) { break }
  }
}
if (Test-Port 3000) { Write-Host "后端 3000 已就绪" -ForegroundColor Green } else { Write-Host "后端 3000 没起来，看新开的窗口报错" -ForegroundColor Red }

if (-not $webUp) {
  Write-Host "启动前端 5173 ..." -ForegroundColor Yellow
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run dev' -WorkingDirectory $webDir -WindowStyle Normal
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Port 5173) { break }
  }
}
if (Test-Port 5173) { Write-Host "前端 5173 已就绪" -ForegroundColor Green } else { Write-Host "前端 5173 没起来，看新开的窗口报错" -ForegroundColor Red }

$ip = Get-LanIp
$db = Join-Path $root 'data\interview.db'
Write-Host ""
Write-Host "== 访问地址 ==" -ForegroundColor Cyan
Write-Host "  本机：http://localhost:5173"
Write-Host "  同学：http://$ip`:5173    （需连同一个 WiFi / 热点）" -ForegroundColor Green
Write-Host ""
Write-Host "  数据库：$db"
if (Test-Path $db) {
  $sizeMb = [math]::Round((Get-Item $db).Length / 1MB, 2)
  Write-Host "  当前大小：$sizeMb MB（每场面试都会写进来，重启不丢）"
}
Write-Host ""
Write-Host "== 防火墙 ==" -ForegroundColor Cyan
$rule = Get-NetFirewallRule -DisplayName 'AI面试-本地测试5173' -ErrorAction SilentlyContinue
if (-not $rule) {
  Write-Host "首次使用需要放行 5173（管理员 PowerShell 执行一次）：" -ForegroundColor Yellow
  Write-Host '  netsh advfirewall firewall add rule name="AI面试-本地测试5173" dir=in action=allow protocol=TCP localport=5173'
} else {
  Write-Host "已存在放行规则：AI面试-本地测试5173" -ForegroundColor Green
}
Write-Host ""
Write-Host "同学打不开时依次排查：① 是否同一网络 ② 防火墙是否放行 ③ 校园网是否开了客户端隔离（换手机热点最稳）"
