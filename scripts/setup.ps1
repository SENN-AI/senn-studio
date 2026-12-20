# 本文件需保留 UTF-8 BOM，以兼容 Windows 自带的 PowerShell 5.1。
$ErrorActionPreference = 'Stop'

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Set-Location -LiteralPath $projectRoot

function Invoke-Npm {
  param([Parameter(Mandatory = $true)][string[]]$Arguments)

  & npm.cmd @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "npm $($Arguments -join ' ') 执行失败，退出码：$LASTEXITCODE"
  }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw '未检测到 Node.js。请先安装 Node.js 24。'
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  throw '未检测到 npm。请重新安装包含 npm 的 Node.js。'
}

$nodeVersionText = (& node -p "process.versions.node").Trim()
$nodeVersion = [System.Version]$nodeVersionText
$nodeSupported = (
  ($nodeVersion.Major -eq 22 -and $nodeVersion.Minor -ge 12) -or
  ($nodeVersion.Major -gt 22)
)

if (-not $nodeSupported) {
  throw "当前 Node.js 为 $nodeVersionText。本项目需要 Node.js 22.12+，建议使用 24。"
}

Write-Host "[SENN Studio] Node.js $nodeVersionText 已就绪。" -ForegroundColor Green

Write-Host '[SENN Studio] 正在安装开发依赖并构建桌面导播台……' -ForegroundColor Cyan
Invoke-Npm -Arguments @('ci', '--include=dev', '--include=optional')
& node node_modules/electron/install.js
if ($LASTEXITCODE -ne 0) { throw 'Electron 安装失败。' }
Invoke-Npm -Arguments @('run', 'setup')
Write-Host '[SENN Studio] 安装完成。' -ForegroundColor Green
