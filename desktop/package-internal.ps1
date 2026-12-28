# Run after build.ps1 -Release. Never recurse into the development directory.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Get-Sha256File {
    param([string]$LiteralPath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($LiteralPath)
    try { return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '') }
    finally { $stream.Dispose(); $sha.Dispose() }
}
function Get-Sha256Stream {
    param([IO.Stream]$Stream)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Stream)) -replace '-', '') }
    finally { $sha.Dispose() }
}
$target = Join-Path $PSScriptRoot 'src-tauri\target'
$exe = Join-Path $target 'release\study-desktop.exe'
$version = (Get-Content -Raw -LiteralPath "$PSScriptRoot\package.json" | ConvertFrom-Json).version
node "$PSScriptRoot\..\app\check-version.cjs"
if ($LASTEXITCODE) { throw 'Version validation failed' }
node "$PSScriptRoot\..\app\pdf-assets.cjs"
if ($LASTEXITCODE) { throw 'Offline assets failed validation' }
node "$PSScriptRoot\..\app\release-inventory.cjs"
if ($LASTEXITCODE) { throw 'Incomplete third-party notices' }
$info = (Get-Item -LiteralPath $exe).VersionInfo
if ($info.ProductVersion -ne $version -or $info.FileVersion -ne $version) {
    throw 'Build the matching release executable first.'
}
$files = [ordered]@{
    'StudyReader.exe' = $exe
    'study-root' = "$PSScriptRoot\study-root"
    'LICENSE' = "$PSScriptRoot\..\LICENSE"
    'README.md' = "$PSScriptRoot\README.md"
    'PDF.js-LICENSE' = "$PSScriptRoot\..\app\public\pdfjs\LICENSE"
    'CHANGELOG.md' = "$PSScriptRoot\CHANGELOG.md"
    'THIRD-PARTY.md' = "$PSScriptRoot\third-party\README.md"
    'THIRD-PARTY-NOTICES.txt' = "$target\internal\THIRD-PARTY-NOTICES.txt"
    'dependencies.json' = "$target\internal\dependencies.json"
}
$out = Join-Path $target 'internal'
[void][IO.Directory]::CreateDirectory($out)
$temp = Join-Path $out ([IO.Path]::GetRandomFileName())
try {
    $zip = [IO.Compression.ZipFile]::Open($temp, 'Create')
    try {
        foreach ($name in $files.Keys) {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $files[$name], $name)
        }
    } finally { $zip.Dispose() }
    $zip = [IO.Compression.ZipFile]::OpenRead($temp)
    try {
        if ($zip.Entries.Count -ne $files.Count) { throw 'Unexpected package entries' }
        foreach ($name in $files.Keys) {
            $stream = $zip.GetEntry($name).Open()
            try { $actual = Get-Sha256Stream -Stream $stream }
            finally { $stream.Dispose() }
            if ($actual -ne (Get-Sha256File -LiteralPath $files[$name])) {
                throw "Invalid package entry: $name"
            }
        }
    } finally { $zip.Dispose() }
    $hash = Get-Sha256File -LiteralPath $temp
    $file = "StudyReader-$version-internal-$($hash.Substring(0,12)).zip"
    $dest = Join-Path $out $file
    if (!(Test-Path -LiteralPath $dest)) { [IO.File]::Move($temp, $dest) }
    if ((Get-Sha256File -LiteralPath $dest) -ne $hash) { throw 'ZIP hash mismatch' }
    "$hash  $file" | Set-Content -Encoding Ascii -LiteralPath "$dest.sha256"
    Write-Output $dest
} finally {
    if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
}
