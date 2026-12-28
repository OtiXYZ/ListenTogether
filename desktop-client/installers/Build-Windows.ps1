[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Payload, [string]$Output='dist')
$ErrorActionPreference='Stop'
$root = (Resolve-Path -LiteralPath $Payload).Path
$info = Get-Content -LiteralPath (Join-Path $root 'resources\app\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $info.version
if ($info.name -ne 'tongpin-desktop' -or $version -notmatch '^\d+\.\d+\.\d+(\.\d+)?$') { throw 'Invalid Tongpin package metadata' }
$exe = @(Get-ChildItem -LiteralPath $root -File -Filter '*.exe')
if ($exe.Count -ne 1) { throw 'Expected a single, branded x64 application at the top level' }
foreach ($file in @('resources\app\main.cjs','resources\app\site.json','resources\desktop-service\public\music.html','LICENSE','LICENSES.chromium.html')) {
    if (!(Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) {throw "Missing: $file"}
}
$items = Get-ChildItem -LiteralPath $root -Force -Recurse
if ($items | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint -or $_.Name -match '^(\.env|\.git|node_modules|Cookies|Local Storage)$|\.(sqlite3?|db|log|pem|key)$' }) {
    throw 'Unexpected data or link in application folder'
}
$size = [Math]::Ceiling(($items | Where-Object { !$_.PSIsContainer } | Measure-Object Length -Sum).Sum / 1MB)
$out = [IO.Path]::GetFullPath($Output)
if (($out+'\').StartsWith(($root+'\'),[StringComparison]::OrdinalIgnoreCase)) { throw 'Keep output outside the application' }
[IO.Directory]::CreateDirectory($out) | Out-Null
$target = Join-Path $out "Tongpin-$version-Windows-x64-Setup.exe"
if (Test-Path $target) { throw 'Output already exists. Use a fresh output directory.' }
$stage = Join-Path $env:TEMP ('TongpinBuild-'+[guid]::NewGuid().ToString('N'))
$fx = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
$refs = @('PresentationCore','PresentationFramework','WindowsBase') | ForEach-Object { "/reference:$fx\WPF\$_.dll" }
[IO.Directory]::CreateDirectory($stage) | Out-Null
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = Join-Path $stage 'player.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($root,$zip,[IO.Compression.CompressionLevel]::Optimal,$false,[Text.Encoding]::UTF8)
    $build = if ($null -eq $info.buildNumber) { 0 } else { [int]$info.buildNumber }
    if ($build -lt 0 -or $build -gt 65534) { throw 'Invalid build number' }
    $fileVersion = if ($version.Split('.').Length -eq 3) { "$version.$build" } else { $version }
    $values = @"
[assembly:System.Reflection.AssemblyTitle("Tongpin Desktop Setup")]
[assembly:System.Reflection.AssemblyProduct("Tongpin")]
[assembly:System.Reflection.AssemblyVersion("$fileVersion")]
[assembly:System.Reflection.AssemblyFileVersion("$fileVersion")]
[assembly:System.Reflection.AssemblyInformationalVersion("$version")]
static class Bundle {
    public const string Version = "$version";
    public const int Size = $size;
    public const string Entry = "$($exe[0].Name)";
}
"@
    [IO.File]::WriteAllText((Join-Path $stage 'Bundle.cs'),$values,[Text.Encoding]::UTF8)
    Push-Location $stage
    try {
        $argsCommon = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
            "/win32icon:$PSScriptRoot\art\app.ico","/win32manifest:$PSScriptRoot\setup.manifest",
            '/reference:System.IO.Compression.dll','/reference:System.IO.Compression.FileSystem.dll','/reference:System.Xaml.dll',
            "/resource:$PSScriptRoot\art\hero.png,hero","/resource:$PSScriptRoot\art\icon.png,logo",
            "/resource:$PSScriptRoot\Window.xaml,window") + $refs
        & "$fx\csc.exe" @argsCommon /define:UNINSTALL /out:Uninstall.exe "$PSScriptRoot\Setup.cs" Bundle.cs
        if ($LASTEXITCODE -ne 0) { throw 'Could not compile the uninstaller' }
        & "$fx\csc.exe" @argsCommon /resource:Uninstall.exe,uninstall /resource:player.zip,player /out:Setup.exe "$PSScriptRoot\Setup.cs" Bundle.cs
        if ($LASTEXITCODE -ne 0) { throw 'Could not compile the installer' }
        [IO.File]::Copy((Join-Path $stage 'Setup.exe'),$target,$false)
    } finally {Pop-Location}
} finally { Remove-Item -LiteralPath $stage -Recurse -Force }
Get-FileHash -Algorithm SHA256 -LiteralPath $target
