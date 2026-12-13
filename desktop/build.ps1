param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$package = Join-Path $env:USERPROFILE '.nuget\packages\microsoft.web.webview2\1.0.3719.77'
if (!(Test-Path -LiteralPath "$package\lib\net462\Microsoft.Web.WebView2.Core.dll")) {
    $package = Join-Path $root 'obj\Microsoft.Web.WebView2'
}
foreach ($model in 'portrait\pphumanseg.onnx','sight\anime.onnx','sight\depth-small.onnx') {
    if (!(Test-Path -LiteralPath "$root\app\vendor\$model")) {throw "Missing $model. See README.md."}
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$runtime = Join-Path $root 'runtime'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
foreach ($name in 'Microsoft.Web.WebView2.Core','Microsoft.Web.WebView2.WinForms') {
    Copy-Item -LiteralPath "$package\lib\net462\$name.dll" -Destination $runtime
}
Copy-Item -LiteralPath "$package\runtimes\win-x64\native\WebView2Loader.dll","$package\LICENSE.txt","$package\NOTICE.txt" -Destination $runtime
& $compiler /nologo /codepage:65001 /target:winexe /platform:x64 "/out:$root\叠景.exe" "/win32manifest:$PSScriptRoot\studio.manifest" "/win32icon:$PSScriptRoot\studio.ico" /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Security.dll /r:System.Net.Http.dll /r:System.Web.Extensions.dll "/r:$runtime\Microsoft.Web.WebView2.Core.dll" "/r:$runtime\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\Studio.cs" "$PSScriptRoot\AiBridge.cs" "$PSScriptRoot\OpenAIImages.cs" "$PSScriptRoot\ApiKeySettings.cs" "$PSScriptRoot\CodexHandoff.cs"
if ($LASTEXITCODE) { throw '编译失败' }
Copy-Item -LiteralPath "$PSScriptRoot\Studio.config" -Destination "$root\叠景.exe.config"


