# 出题环节对照实验批量执行器
# 依次跑：本系统 / 通用大模型基线 / 四组单点消融
# 每组约 5 分钟，全程约 30 分钟；每组结果独立落盘，中途失败不影响已完成部分
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location $root

function Clear-Switches {
  foreach ($k in @('GENQ_NO_GROUND', 'GENQ_NO_SNAP', 'GENQ_NO_GATE', 'GENQ_NO_GAP')) {
    Remove-Item "Env:$k" -ErrorAction SilentlyContinue
  }
}

$runs = @(
  @{ label = 'system';   mode = 'system';   sw = @() },
  @{ label = 'baseline'; mode = 'baseline'; sw = @() },
  @{ label = 'no_ground'; mode = 'system';  sw = @('GENQ_NO_GROUND') },
  @{ label = 'no_snap';   mode = 'system';  sw = @('GENQ_NO_SNAP') },
  @{ label = 'no_gate';   mode = 'system';  sw = @('GENQ_NO_GATE') },
  @{ label = 'no_gap';    mode = 'system';  sw = @('GENQ_NO_GAP') }
)

foreach ($r in $runs) {
  Clear-Switches
  $env:MODE = $r.mode
  $env:LABEL = $r.label
  Remove-Item 'Env:ONLY' -ErrorAction SilentlyContinue
  foreach ($s in $r.sw) { Set-Item "Env:$s" '1' }

  Write-Output ""
  Write-Output "========== [$($r.label)] 开始 $(Get-Date -Format 'HH:mm:ss') =========="
  node scripts/eval/gen_bench.js
  if ($LASTEXITCODE -ne 0) { Write-Output "[$($r.label)] 失败，继续下一组" }
  Write-Output "========== [$($r.label)] 结束 $(Get-Date -Format 'HH:mm:ss') =========="
}

Clear-Switches
Write-Output ""
Write-Output "全部完成"
