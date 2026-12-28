# Windows PowerShell 5.1+. Checks the ZIP without starting the reader or reading any profile.
param(
    [Parameter(Mandatory=$true)][string]$Archive,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedHash
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Get-Sha256Stream {
    param([IO.Stream]$Stream)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Stream)) -replace '-', '') }
    finally { $sha.Dispose() }
}
$file = (Get-Item -LiteralPath $Archive).FullName
$fs = [IO.File]::OpenRead($file)
try { $hash = Get-Sha256Stream -Stream $fs }
finally { $fs.Dispose() }
if ($hash -ne $ExpectedHash) { throw 'Package SHA-256 mismatch. Do not open this archive.' }
$required = @('StudyReader.exe','study-root','LICENSE','README.md','PDF.js-LICENSE',
              'CHANGELOG.md','THIRD-PARTY.md','THIRD-PARTY-NOTICES.txt','dependencies.json')
$zip = [IO.Compression.ZipFile]::OpenRead($file)
try {
    if ($zip.Entries.Count -ne $required.Count) { throw 'Unexpected entry count' }
    $uniqueNames = @($zip.Entries | Select-Object -ExpandProperty FullName -Unique)
    if ($uniqueNames.Count -ne $required.Count) { throw 'Duplicate or malformed archive entries' }
    foreach ($name in $required) {
        $entry = $zip.GetEntry($name)
        if (!$entry -or $entry.Length -eq 0) { throw "Missing or empty entry: $name" }
    }
    $reader = [IO.StreamReader]::new($zip.GetEntry('dependencies.json').Open())
    try { $inventory = $reader.ReadToEnd() | ConvertFrom-Json }
    finally { $reader.Dispose() }
    if (!$inventory.version -or !$inventory.dependencies.Count) { throw 'Incomplete dependency list' }
    if (@($inventory.dependencies | Where-Object { !$_.license -or !$_.notices.Count }).Count) {
        throw 'Missing dependency notice'
    }
    $stream = $zip.GetEntry('StudyReader.exe').Open()
    try { $exeHash = Get-Sha256Stream -Stream $stream }
    finally { $stream.Dispose() }
} finally { $zip.Dispose() }
$wv = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\EdgeWebView\Application'
$runtime = Get-ChildItem -LiteralPath $wv -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
[ordered]@{
    version = $inventory.version
    sha256 = $hash
    executableSha256 = $exeHash
    entries = $required.Count
    windows = [Environment]::OSVersion.Version.ToString()
    os64 = [Environment]::Is64BitOperatingSystem
    cpu = $env:PROCESSOR_IDENTIFIER
    logicalProcessors = [Environment]::ProcessorCount
    machineWebView2 = $runtime
    verifiedUtc = [DateTime]::UtcNow.ToString('o')
} | ConvertTo-Json
