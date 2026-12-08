<#
.SYNOPSIS
  blogger-mcp 一鍵安裝：裝 Node.js/Git（缺的話）→ 下載或更新程式 → 編譯 → 放 client secret → Google 授權 → 寫入 Claude 桌面 App 設定。
  可以重複執行：已完成的步驟會略過，token 過期時會自動重新授權。

.EXAMPLE
  # 在新電腦上（不用先下載任何東西）：
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/hhb01/blogger-mcp/main/scripts/install.ps1)))

.EXAMPLE
  # 已經有專案資料夾時：
  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -SecretPath D:\client_secret.json
#>
param(
  [string]$InstallDir = (Join-Path $env:USERPROFILE 'blogger-mcp'),
  [string]$SecretPath,
  [string]$BlogId,
  [string]$ConfigPath,
  [switch]$ForceAuth
)
$ErrorActionPreference = 'Stop'
$RepoUrl = 'https://github.com/hhb01/blogger-mcp.git'
$ConfigDir = Join-Path $env:APPDATA 'blogger-mcp'
$SecretTarget = Join-Path $ConfigDir 'client_secret.json'
$TokenPath = Join-Path $ConfigDir 'token.json'

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Update-PathEnv {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Install-IfMissing($cmd, $wingetId, $label) {
  if (Get-Command $cmd -ErrorAction SilentlyContinue) { return }
  Write-Host "找不到 $label，用 winget 安裝 $wingetId …"
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw "沒有 winget，請先手動安裝 $label 再執行一次" }
  winget install --id $wingetId -e --accept-source-agreements --accept-package-agreements
  Update-PathEnv
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$label 安裝後仍找不到，請關掉 PowerShell 重開再執行一次" }
}
function Invoke-Native {
  & $args[0] $args[1..($args.Length - 1)]
  if ($LASTEXITCODE -ne 0) { throw "指令失敗（exit $LASTEXITCODE）：$($args -join ' ')" }
}

# 1. 必要工具
Write-Step '檢查 Node.js 與 Git'
Install-IfMissing 'node' 'OpenJS.NodeJS.LTS' 'Node.js'
$nodeMajor = [int]((node -v).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 20) { throw "Node.js 版本太舊（$(node -v)），需要 20 以上" }
Write-Host "Node.js $(node -v)"

# 2. 程式碼：腳本在專案裡就直接用，否則 clone / 更新到 InstallDir
Write-Step '準備程式碼'
$RepoDir = $null
if ($PSScriptRoot) {
  $candidate = Split-Path $PSScriptRoot -Parent
  $pkg = Join-Path $candidate 'package.json'
  if ((Test-Path $pkg) -and ((Get-Content $pkg -Raw) -match '"name":\s*"blogger-mcp"')) { $RepoDir = $candidate }
}
if (-not $RepoDir) {
  Install-IfMissing 'git' 'Git.Git' 'Git'
  $RepoDir = $InstallDir
  if (Test-Path (Join-Path $RepoDir '.git')) {
    Invoke-Native git -C $RepoDir pull --ff-only
  } else {
    Invoke-Native git clone $RepoUrl $RepoDir
  }
}
Write-Host "專案位置：$RepoDir"

# 3. 安裝套件與編譯（npm install 會觸發 prepare → tsc）
Write-Step '安裝套件並編譯'
Push-Location $RepoDir
try {
  Invoke-Native npm.cmd install --no-fund --no-audit
  if (-not (Test-Path (Join-Path $RepoDir 'dist\index.js'))) { Invoke-Native npm.cmd run build }
} finally { Pop-Location }

# 4. client secret（Google Cloud 下載的 OAuth 用戶端 JSON，不會放進 git）
Write-Step '設定 Google OAuth client secret'
New-Item -ItemType Directory -Force $ConfigDir | Out-Null
if (-not (Test-Path $SecretTarget)) {
  while (-not $SecretPath -or -not (Test-Path $SecretPath)) {
    $SecretPath = (Read-Host '請輸入 client_secret.json 的完整路徑（可直接把檔案拖進這個視窗）').Trim().Trim('"')
  }
  Copy-Item $SecretPath $SecretTarget -Force
  Write-Host "已複製到 $SecretTarget"
} else {
  Write-Host "已存在：$SecretTarget"
}

# 5. 授權：沒有 token、指定 -ForceAuth，或 token 失效時才跑
Write-Step 'Google 授權'
Push-Location $RepoDir
try {
  $needAuth = $ForceAuth -or -not (Test-Path $TokenPath)
  if (-not $needAuth) {
    # PowerShell 5.1 在 Stop 模式下會把原生程式的 stderr 當成例外，這裡暫時放寬
    $ErrorActionPreference = 'Continue'
    $blogsJson = node dist/blogs.js --json 2>$null
    $ok = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = 'Stop'
    if (-not $ok) { Write-Host 'token 已失效，重新授權'; $needAuth = $true }
  }
  if ($needAuth) {
    Write-Host '瀏覽器會開啟 Google 授權頁，請登入並按「允許」（出現未驗證警告就按「進階」→「前往」）'
    Invoke-Native node dist/auth.js
    $blogsJson = node dist/blogs.js --json
    if ($LASTEXITCODE -ne 0) { throw '授權後仍無法讀取網誌清單' }
  } else {
    Write-Host 'token 有效，略過授權'
  }
} finally { Pop-Location }

# 6. 選網誌
Write-Step '選擇網誌'
if (-not $BlogId) {
  $blogs = @(($blogsJson | ConvertFrom-Json) | ForEach-Object { $_ })
  if ($blogs.Count -eq 0) { throw '這個 Google 帳號下沒有網誌' }
  if ($blogs.Count -eq 1) {
    $BlogId = $blogs[0].id
  } else {
    for ($i = 0; $i -lt $blogs.Count; $i++) { Write-Host ("  [{0}] {1}  {2}" -f ($i + 1), $blogs[$i].name, $blogs[$i].url) }
    do { $n = Read-Host "要用哪一個（1-$($blogs.Count)）" } until ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $blogs.Count)
    $BlogId = $blogs[[int]$n - 1].id
  }
}
Write-Host "Blog ID：$BlogId"

# 7. 寫入 Claude 桌面 App 設定
Write-Step '寫入 Claude 桌面 App 設定'
$cfgArgs = @((Join-Path $RepoDir 'scripts\configure-claude.mjs'), '--blog-id', $BlogId, '--secret', $SecretTarget)
if ($ConfigPath) { $cfgArgs += @('--config', $ConfigPath) }
Invoke-Native node @cfgArgs

Write-Host "`n完成！請完全結束 Claude 桌面 App（系統匣圖示按右鍵 →「結束」）再重新開啟。" -ForegroundColor Green
Write-Host '之後 token 過期（測試模式約 7 天）時，再執行一次這個腳本即可。'
