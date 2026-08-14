# One-click launcher for the DeepSeek Harness WebUI (dsh web profile).
# - If the server already listens on 127.0.0.1:3080, only open the browser.
# - Otherwise start the server in this console and open the browser once the
#   port is up. This window is the server console: closing it stops the server.

$ErrorActionPreference = 'Stop'

$port = 3080
$url = "http://127.0.0.1:$port"

# 已在运行:直接打开浏览器
if (Test-NetConnection -ComputerName 127.0.0.1 -Port $port -InformationLevel Quiet -WarningAction SilentlyContinue) {
    Start-Process $url
    exit 0
}

Set-Location $PSScriptRoot

# 后台探活:端口就绪后自动打开浏览器(最多等 5 分钟)
$null = Start-Job -ScriptBlock {
    param($TargetUrl, $TargetPort)
    for ($i = 0; $i -lt 300; $i++) {
        Start-Sleep -Seconds 1
        if (Test-NetConnection -ComputerName 127.0.0.1 -Port $TargetPort -InformationLevel Quiet -WarningAction SilentlyContinue) {
            Start-Process $TargetUrl
            break
        }
    }
} -ArgumentList $url, $port

Write-Host ''
Write-Host 'DeepSeek Harness 正在启动 ...'
Write-Host "浏览器将自动打开 $url"
Write-Host '本窗口是服务控制台,关闭窗口即停止服务。'
Write-Host ''

# 前台启动服务(日志输出到本窗口)
if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    pnpm dsh web
}
else {
    node --import tsx/esm apps/cli/src/bin.ts web
}