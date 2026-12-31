# Optional Windows x64 helper. Only the C ABI and the OS libraries are used.
param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (Test-Path -LiteralPath $vswhere) {
    $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
}
$kits = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -ErrorAction SilentlyContinue).KitsRoot10
if ($kits -and $vs) {
    $version = Get-Content (Join-Path $vs 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt') -First 1
    $vc = Join-Path $vs ('VC\Tools\MSVC\' + $version.Trim())
    $sdk = Get-ChildItem (Join-Path $kits 'Lib') -Directory | Where-Object {
        Test-Path -LiteralPath (Join-Path $_.FullName 'um\x64\comctl32.lib')
    } | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
}
if (!$sdk) {
    Write-Warning 'MSVC x64 and Windows SDK not found. Building without Windows exit workaround.'
    return
}
$include = Join-Path $kits ('Include\' + $sdk.Name)
$libs = Join-Path $sdk.FullName 'um\x64'
$output = Join-Path $OutputDir 'native'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$obj = Join-Path $OutputDir 'windows_exit.obj'
$lib = Join-Path $OutputDir 'windows_exit.lib'
$dll = Join-Path $output 'Lila.OniExit.dll'
& (Join-Path $vc 'bin\Hostx64\x64\cl.exe') /nologo /O2 /W4 /WX /Zl /TC "/Fo$obj" `
    "/I$vc\include" "/I$include\um" "/I$include\shared" "/I$include\ucrt" `
    (Join-Path $PSScriptRoot 'native\windows_exit.c') /link /DLL /NOENTRY /NODEFAULTLIB /MACHINE:X64 `
    "/LIBPATH:$libs" kernel32.lib user32.lib comctl32.lib "/IMPLIB:$lib" "/OUT:$dll" | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Windows exit helper build failed.' }
return $output
