# Build against the local Steam installation. Only -Install writes to the mods folder.
param(
    [string]$GameDir = $env:ONI_GAME_DIR,
    [switch]$Install,
    [string]$ModsDir = (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Klei\OxygenNotIncluded\mods')
)
$ErrorActionPreference = 'Stop'
if (!$GameDir) {
    $steam = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam').SteamPath
    $GameDir = Join-Path $steam 'steamapps\common\OxygenNotIncluded'
}
$managed = Join-Path $GameDir 'OxygenNotIncluded_Data\Managed'
if (!(Test-Path -LiteralPath $managed -PathType Container)) {
    throw "Cannot find $managed. Pass -GameDir with the OxygenNotIncluded installation folder."
}
$lib = Join-Path $PSScriptRoot 'lib'
New-Item -ItemType Directory -Force -Path $lib | Out-Null
foreach ($name in 'Assembly-CSharp', 'Assembly-CSharp-firstpass', '0Harmony', 'UnityEngine', 'UnityEngine.CoreModule', 'UnityEngine.UI', 'Unity.TextMeshPro', 'UnityEngine.UIModule', 'UnityEngine.IMGUIModule', 'UnityEngine.TextRenderingModule', 'UnityEngine.InputLegacyModule', 'UnityEngine.ImageConversionModule', 'Newtonsoft.Json') {
    Copy-Item -LiteralPath (Join-Path $managed "$name.dll") -Destination $lib -Force
}
dotnet build (Join-Path $PSScriptRoot 'oni_mcp.csproj') -c Release
if ($LASTEXITCODE -ne 0) { throw 'Mod build failed.' }
$output = Join-Path $PSScriptRoot 'bin\Release\net48'
Write-Host "Built $output"
$files = @('Lila.OniMcp.dll', 'mod.yaml', 'mod_info.yaml') | ForEach-Object { Join-Path $output $_ }
$native = & (Join-Path $PSScriptRoot 'build_windows_exit.ps1') -OutputDir $output
$archive = Join-Path $PSScriptRoot 'bin\Lila.OniMcp.zip'
$package = @($files)
if ($native) { $package += $native }
Compress-Archive -LiteralPath $package -DestinationPath $archive -Force
Write-Host "Packaged $archive"
if ($Install) {
    if (Get-Process -Name OxygenNotIncluded -ErrorAction SilentlyContinue | Where-Object { $_.HasExited -ne $true -and $_.Threads.Count -gt 0 }) {
        throw 'Exit Oxygen Not Included before installing.'
    }
    $target = Join-Path $ModsDir 'Local\Lila.OniMcp'
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Copy-Item -LiteralPath $files -Destination $target -Force
    if ($native) {
        $targetNative = Join-Path $target 'native'
        New-Item -ItemType Directory -Force -Path $targetNative | Out-Null
        Copy-Item -LiteralPath (Join-Path $native 'Lila.OniExit.dll') -Destination $targetNative -Force
    }
    Write-Host "Installed $target"
}
