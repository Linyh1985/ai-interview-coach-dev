# 额度恢复后自动部署：把本地后端改动一次性提交（一个 commit），触发 SnapDeploy 单次构建
# 用法：
#   .\auto_deploy.ps1 -DryRun        只检查额度，不提交
#   .\auto_deploy.ps1                正式执行（额度为 0 时会等待重试）
# 日志：同目录 auto_deploy.log

param(
  [switch]$DryRun,
  [int]$MaxRetry = 8,
  [int]$RetryMinutes = 10
)

$ErrorActionPreference = 'Stop'
$root = 'C:\Users\86177\Desktop\ai-interview-coach-dev'
$log = Join-Path $PSScriptRoot 'auto_deploy.log'

function Log($msg) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -LiteralPath $log -Value $line -Encoding utf8
  Write-Output $line
}

function Read-Secret($name) {
  $candidates = @(
    "C:\Users\86177\Desktop\.deploy_secrets\$name",
    (Join-Path $env:TEMP $name)
  )
  foreach ($p in $candidates) {
    if (Test-Path -LiteralPath $p) { return (Get-Content -LiteralPath $p -Raw).Trim() }
  }
  throw "找不到密钥文件 $name（应位于 C:\Users\86177\Desktop\.deploy_secrets\）"
}

$owner = 'Linyh1985'
$repo = 'ai-interview-coach-dev'
$branch = 'main'
$containerId = '4a398ae9-89e6-4890-9bf7-8a617e16db08'
$backend = 'https://ai-interview-coach-dev-18717.containers.snapdeploy.app'

$ghTok = Read-Secret 'gh_tok.txt'
$sdKey = Read-Secret 'snapdeploy_key.txt'
$ghH = @{ Authorization = "token $ghTok"; 'User-Agent' = 'auto-deploy'; Accept = 'application/vnd.github+json' }
$sdH = @{ 'X-API-Key' = $sdKey }

function Get-DeployCap {
  $b = Invoke-RestMethod -Uri 'https://snapdeploy.dev/api/mobile/bootstrap' -Headers $sdH -TimeoutSec 40
  return $b.deployCap
}

# ---------- 1. 等额度 ----------
$cap = Get-DeployCap
Log ("剩余部署额度 {0}/{1}" -f $cap.remaining, $cap.dailyLimit)
$waited = 0
while ($cap.remaining -le 0 -and $waited -lt $MaxRetry) {
  if ($DryRun) { Log '当前无额度（DryRun 直接退出）'; exit 2 }
  Log ("额度为 0，{0} 分钟后重试（第 {1}/{2} 次）" -f $RetryMinutes, ($waited + 1), $MaxRetry)
  Start-Sleep -Seconds ($RetryMinutes * 60)
  $waited++
  $cap = Get-DeployCap
  Log ("剩余部署额度 {0}/{1}" -f $cap.remaining, $cap.dailyLimit)
}
if ($cap.remaining -le 0) { Log '重试后仍无额度，放弃本次部署'; exit 3 }

# ---------- 2. 一次性提交所有改动 ----------
$files = @(
  'shop-server\server.js',
  'shop-server\llmClient.js',
  'shop-server\llmPrompts.js',
  'shop-server\config.js'
)

$changed = @()
foreach ($f in $files) {
  $full = Join-Path $root $f
  if (-not (Test-Path -LiteralPath $full)) { throw "文件不存在：$full" }
  $changed += $f
}
Log ("待提交文件 {0} 个：{1}" -f $changed.Count, ($changed -join ', '))

if ($DryRun) { Log 'DryRun 结束，未提交任何内容'; exit 0 }

$api = "https://api.github.com/repos/$owner/$repo"
$ref = Invoke-RestMethod -Uri "$api/git/ref/heads/$branch" -Headers $ghH -TimeoutSec 40
$baseSha = $ref.object.sha
$baseCommit = Invoke-RestMethod -Uri "$api/git/commits/$baseSha" -Headers $ghH -TimeoutSec 40
$baseTree = $baseCommit.tree.sha
Log ("远端 HEAD {0}" -f $baseSha.Substring(0, 7))

$treeItems = @()
foreach ($f in $changed) {
  $full = Join-Path $root $f
  $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($full))
  $blobBody = @{ content = $b64; encoding = 'base64' } | ConvertTo-Json -Compress
  $blob = Invoke-RestMethod -Uri "$api/git/blobs" -Method Post -Headers $ghH -Body $blobBody -ContentType 'application/json' -TimeoutSec 60
  $treeItems += @{ path = ($f -replace '\\', '/'); mode = '100644'; type = 'blob'; sha = $blob.sha }
  Log ("  blob {0} -> {1}" -f $f, $blob.sha.Substring(0, 7))
}

$treeBody = @{ base_tree = $baseTree; tree = $treeItems } | ConvertTo-Json -Depth 5 -Compress
$tree = Invoke-RestMethod -Uri "$api/git/trees" -Method Post -Headers $ghH -Body $treeBody -ContentType 'application/json' -TimeoutSec 60

$msg = 'chore: 并发闸门 + SSE 硬超时 + 思考参数默认值 + 追问复述校验'
$commitBody = @{ message = $msg; tree = $tree.sha; parents = @($baseSha) } | ConvertTo-Json -Depth 5 -Compress
$commit = Invoke-RestMethod -Uri "$api/git/commits" -Method Post -Headers $ghH -Body $commitBody -ContentType 'application/json' -TimeoutSec 60
Log ("新 commit {0}" -f $commit.sha.Substring(0, 7))

Invoke-RestMethod -Uri "$api/git/refs/heads/$branch" -Method Patch -Headers $ghH -Body (@{ sha = $commit.sha } | ConvertTo-Json -Compress) -ContentType 'application/json' -TimeoutSec 40 | Out-Null
Log '已推送，等待 SnapDeploy 自动构建'

# ---------- 3. 等构建完成 ----------
$ok = $false
for ($i = 1; $i -le 40; $i++) {
  Start-Sleep -Seconds 20
  $c = Invoke-RestMethod -Uri "https://snapdeploy.dev/api/mobile/containers/$containerId" -Headers $sdH -TimeoutSec 40
  Log ("构建轮询 {0}/40：status={1} mem={2}MB tag={3}" -f $i, $c.status, $c.memoryUsedMb, $c.imageTag)
  if ($c.status -eq 'RUNNING' -and $c.imageTag -eq $commit.sha.Substring(0, 7)) { $ok = $true; break }
  if ($c.status -eq 'CRASHED' -or $c.status -eq 'ERROR') { Log '容器状态异常，终止'; break }
}
if (-not $ok) { Log '构建未确认完成（可能仍在进行或失败），请查看 SnapDeploy 部署页'; exit 4 }

# ---------- 4. 线上验收 ----------
Start-Sleep -Seconds 10
$u = 'auto_' + (Get-Random -Minimum 1000 -Maximum 9999)
try {
  $tok = (Invoke-RestMethod -Uri "$backend/api/auth/register" -Method Post -Body (@{ username = $u; password = 'Test123456' } | ConvertTo-Json) -ContentType 'application/json' -TimeoutSec 90).token
  $ah = @{ Authorization = "Bearer $tok" }
  $start = Invoke-RestMethod -Uri "$backend/api/interview/start" -Method Post -Headers $ah -Body (@{ position = 'AI应用开发实习生'; resume = '本科人工智能专业。做过 AI 模拟面试教练：Node.js + Express + Vue3，接大模型出题，SSE 流式输出，用 STFT 算语速和停顿。' ; persona = 'tech' } | ConvertTo-Json -Depth 3) -ContentType 'application/json' -TimeoutSec 180
  Log ("线上验收：genSource={0}，题数={1}" -f $start.genSource, $start.retrieved.Count)
  $status = Invoke-RestMethod -Uri "$backend/api/llm/status" -Headers $ah -TimeoutSec 60
  $errs = ($status.recentErrors | ConvertTo-Json -Compress)
  Log ("LLM 状态：enabled={0} model={1} recentErrors={2}" -f $status.enabled, $status.model, $errs)
  if ($start.genSource -eq 'llm') { Log '部署成功：生成式出题已生效' } else { Log '注意：仍走题库，需人工检查' }
} catch {
  Log ("线上验收失败：{0}" -f $_.Exception.Message)
}
Log '自动部署流程结束'
