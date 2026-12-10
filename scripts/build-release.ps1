# 打发行包：把仓库里受控的文件收进 `dist/魂核-<版本>/`，再压成 zip。
#
# 用法：
#   pwsh -File scripts/build-release.ps1              # 版本号取自 companion-gate/package.json
#   pwsh -File scripts/build-release.ps1 -Version 0.1.2
#
# 只做三件事：排除运行态文件、跑一遍 preflight、压缩。依赖不存在也能打——
# 发行包本来就不带 node_modules。
[CmdletBinding()]
param(
  [string]$Version = ''
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

if (-not $Version) {
  # 显式 UTF-8：Windows PowerShell 5.1 默认按 ANSI 读无 BOM 的文件，
  # package.json 里一旦有中文（description）就会解析失败。
  $Version = (Get-Content -LiteralPath 'companion-gate/package.json' -Raw -Encoding UTF8 | ConvertFrom-Json).version
}
$name = "魂核-$Version"
$dist = Join-Path $repo 'dist'
$stage = Join-Path $dist $name
$zipPath = Join-Path $dist "$name.zip"

Write-Host "[build] 版本 $Version -> $stage"

# 这些是运行态 / 依赖 / 产物，不该进包
$excludeDirs = @('node_modules', 'state', 'dist', '.git', '__pycache__')
$excludeFiles = @('config.json', '*.log', '*.bak-*', '*.tmp', 'credentials.json')

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

# 逐项复制，顺路打印跳过的东西，避免"以为打进去了"
$copied = 0
Get-ChildItem -LiteralPath $repo -Force | Where-Object { $_.Name -notin @('dist', '.git') } | ForEach-Object {
  $src = $_.FullName
  $rel = $_.Name
  if ($_.PSIsContainer -and $excludeDirs -contains $_.Name) { Write-Host "  skip dir  $rel"; return }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $rel) -Recurse -Force
  $copied += 1
}

# 复制完再从暂存目录里清一遍（嵌套在子目录里的 node_modules / state / 日志）。
# 注意：`data/` 下的 state 是随包数据（data/whale/state/mind_graph.json 的空识海），不能删。
$removed = 0
Get-ChildItem -LiteralPath $stage -Recurse -Force -Directory |
  Where-Object { $excludeDirs -contains $_.Name -and $_.FullName -notmatch '[\\/]data[\\/]' } | ForEach-Object {
    Write-Host "  prune     $($_.FullName.Replace($stage, ''))"
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
    $removed += 1
  }
Get-ChildItem -LiteralPath $stage -Recurse -Force -File |
  Where-Object { $_.Name -eq 'config.json' -or $_.Name -like '*.log' -or $_.Name -like '*.bak-*' -or $_.Name -eq 'credentials.json' } |
  ForEach-Object {
    # tts/豆包API.example.txt 之类不受影响；只删真正的运行态文件
    Write-Host "  prune     $($_.FullName.Replace($stage, ''))"
    Remove-Item -LiteralPath $_.FullName -Force
    $removed += 1
  }

$files = (Get-ChildItem -LiteralPath $stage -Recurse -File).Count
Write-Host "[build] 收录 $files 个文件（跳过/清理 $removed 项）"

# 打包前自检：这一份就是用户拿到的东西，必须是干净的
$preflight = Join-Path $stage 'scripts/preflight.mjs'
if (Test-Path -LiteralPath $preflight) {
  Write-Host "[build] 对暂存目录跑 preflight…"
  & node $preflight
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[build] ✘ preflight 未通过，停止打包"
    exit 1
  }
} else {
  Write-Host "[build] ⚠ 找不到 scripts/preflight.mjs，跳过自检"
}

if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
Compress-Archive -Path $stage -DestinationPath $zipPath -CompressionLevel Optimal
$size = [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 2)
Write-Host "[build] ✔ $zipPath （$size MB）"
