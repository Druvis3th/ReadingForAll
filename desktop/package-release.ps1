# Formal release candidate packaging entry point.
# Preserves desktop/package-internal.ps1 for internal test builds.
# Enforces a clean Git commit & submodules by default, removes stale staging/exe artifacts before building,
# verifies version/docs/PE/PDF assets/third-party notices, produces a strict 8-entry ZIP + .sha256 + .manifest.json,
# and validates the final archive with desktop/tests/verify-package.ps1.
param(
    [switch]$SkipBuild,
    [switch]$AllowDirty,
    [string]$OutDir
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$target = Join-Path $PSScriptRoot 'src-tauri\target'
$exe = Join-Path $target 'release\study-desktop.exe'
$out = if ($OutDir) { [IO.Path]::GetFullPath($OutDir) } else { Join-Path $target 'release-package' }
$staging = Join-Path $out 'staging'
$tempZip = $null

function Get-Sha256File {
    param([string]$LiteralPath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($LiteralPath)
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '')
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

function Get-Sha256Stream {
    param([IO.Stream]$Stream)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($Stream)) -replace '-', '')
    } finally {
        $sha.Dispose()
    }
}

function Invoke-Checked {
    param([string]$File, [string[]]$Arguments, [string]$Label, [string]$WorkDir = $repoRoot)
    $orig = Get-Location
    try {
        Set-Location $WorkDir
        & $File @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "$Label failed (exit $LASTEXITCODE)"
        }
    } finally {
        Set-Location $orig
    }
}

function Capture-Command {
    param([string]$File, [string[]]$Arguments, [string]$WorkDir = $repoRoot)
    $orig = Get-Location
    try {
        Set-Location $WorkDir
        $output = & $File @Arguments 2>&1
        if ($LASTEXITCODE -ne 0) { return $null }
        return ($output -join "`n").TrimEnd()
    } finally {
        Set-Location $orig
    }
}

$origLoc = Get-Location
try {
    Set-Location $repoRoot

    # 1. Verify Git commit and clean working tree.
    $commit = Capture-Command 'git' @('rev-parse', 'HEAD')
    if (!$commit) { throw 'Unable to determine Git HEAD commit.' }
    $porcelain = Capture-Command 'git' @('status', '--porcelain')
    $isDirty = [bool]($porcelain -and $porcelain.Length -gt 0)
    if ($isDirty -and !$AllowDirty) {
        throw "Working tree has uncommitted changes. Commit first for a reproducible release build, or pass -AllowDirty for a dry run.`n$porcelain"
    }

    # 2. Verify all 5 public-domain built-in volumes in books/manifest.json and reject legacy ismism-* book dirs.
    foreach ($legacyDir in @('ismism-realism', 'ismism-metaphysics', 'ismism-idealism', 'ismism-praxis', 'ismism-modernity')) {
        if (Test-Path -LiteralPath (Join-Path $repoRoot $legacyDir)) {
            throw "Legacy unlicensed volume directory must not exist: $legacyDir"
        }
    }
    $manifestFile = Join-Path $repoRoot 'books\manifest.json'
    if (!(Test-Path -LiteralPath $manifestFile)) { throw 'Missing books/manifest.json' }
    $bookManifest = Get-Content -Raw -Encoding UTF8 -LiteralPath $manifestFile | ConvertFrom-Json
    if (!$bookManifest.books -or $bookManifest.books.Count -ne 5) {
        throw "Expected 5 built-in volumes in books/manifest.json, found $($bookManifest.books.Count)"
    }
    $volumes = @()
    foreach ($vol in $bookManifest.books) {
        $htmlPath = Join-Path $repoRoot ($vol.file -replace '/', '\')
        if (!(Test-Path -LiteralPath $htmlPath)) { throw "Missing built-in volume HTML: $($vol.file)" }
        $expectedHash = [string]$vol.htmlSha256
        if ($expectedHash -notmatch '^[A-Fa-f0-9]{64}$') {
            throw "Missing or invalid htmlSha256 in books/manifest.json for $($vol.file)"
        }
        $htmlHash = Get-Sha256File -LiteralPath $htmlPath
        if ($htmlHash -ne $expectedHash.ToUpperInvariant()) {
            throw "Built-in volume SHA-256 mismatch for $($vol.file): expected $expectedHash, got $htmlHash"
        }
        $volumes += [ordered]@{
            slug = $vol.slug
            name = $vol.name
            label = $vol.label
            author = $vol.author
            deathYear = $vol.deathYear
            htmlFile = $vol.file
            htmlSha256 = $htmlHash
            sources = $vol.sources
        }
    }

    # 3. Validate versions, release docs, and offline PDF assets before building.
    $version = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json).version
    Invoke-Checked 'node' @((Join-Path $repoRoot 'app\check-version.cjs'), '--release') 'Release version & docs validation'
    Invoke-Checked 'node' @((Join-Path $repoRoot 'app\pdf-assets.cjs')) 'Offline PDF assets validation'

    # 4. Clean staging directory so historical outputs can never leak into the new package.
    if (Test-Path -LiteralPath $staging) {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
    [void][IO.Directory]::CreateDirectory($staging)

    # 5. Build fresh Release binary unless -SkipBuild is explicitly set.
    if (!$SkipBuild) {
        if (Test-Path -LiteralPath $exe) {
            # Remove previous binary so a failed build can never be packaged by accident.
            Remove-Item -LiteralPath $exe -Force
        }
        & (Join-Path $PSScriptRoot 'build.ps1') -Release
        if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
            throw "Release build failed (exit $LASTEXITCODE)"
        }
    } else {
        if (!(Test-Path -LiteralPath $exe)) {
            throw "Release executable missing at $exe (omit -SkipBuild or run desktop/build.ps1 -Release first)."
        }
        $exeTime = (Get-Item -LiteralPath $exe).LastWriteTimeUtc
        $inputs = @(
            (Join-Path $PSScriptRoot 'package.json'),
            (Join-Path $PSScriptRoot 'src-tauri\Cargo.toml'),
            (Join-Path $PSScriptRoot 'src-tauri\tauri.conf.json'),
            (Join-Path $PSScriptRoot 'src-tauri\assets\catalog.json')
        )
        foreach ($inputFile in $inputs) {
            if ((Test-Path -LiteralPath $inputFile) -and ((Get-Item -LiteralPath $inputFile).LastWriteTimeUtc -gt $exeTime)) {
                throw "Stale release binary detected: $inputFile is newer than $exe. Rebuild without -SkipBuild."
            }
        }
    }

    if (!(Test-Path -LiteralPath $exe)) {
        throw "Release executable was not produced at $exe"
    }

    # 6. Verify PE ProductVersion & FileVersion against package.json.
    Invoke-Checked 'node' @((Join-Path $repoRoot 'app\check-version.cjs'), '--release', '--exe', $exe) 'Release PE version validation'
    $peInfo = (Get-Item -LiteralPath $exe).VersionInfo
    if ($peInfo.ProductVersion -ne $version -or $peInfo.FileVersion -ne $version) {
        throw "PE version mismatch: ProductVersion=$($peInfo.ProductVersion), FileVersion=$($peInfo.FileVersion), expected $version"
    }

    # 7. Generate clean release third-party inventory and notices in staging.
    Invoke-Checked 'node' @(
        (Join-Path $repoRoot 'app\release-inventory.cjs'),
        '--channel', 'release',
        '--out', $staging
    ) 'Third-party inventory generation'

    # 8. Assemble strict 9-entry release ZIP (including MIT LICENSE) and verify every entry hash.
    $files = [ordered]@{
        'StudyReader.exe'         = $exe
        'study-root'              = (Join-Path $PSScriptRoot 'study-root')
        'LICENSE'                 = (Join-Path $repoRoot 'LICENSE')
        'README.md'               = (Join-Path $PSScriptRoot 'README.md')
        'PDF.js-LICENSE'          = (Join-Path $repoRoot 'app\public\pdfjs\LICENSE')
        'CHANGELOG.md'            = (Join-Path $PSScriptRoot 'CHANGELOG.md')
        'THIRD-PARTY.md'          = (Join-Path $PSScriptRoot 'third-party\README.md')
        'THIRD-PARTY-NOTICES.txt' = (Join-Path $staging 'THIRD-PARTY-NOTICES.txt')
        'dependencies.json'       = (Join-Path $staging 'dependencies.json')
    }

    $entryManifest = @()
    $tempZip = Join-Path $out ([IO.Path]::GetRandomFileName() + '.zip')
    $zip = [IO.Compression.ZipFile]::Open($tempZip, 'Create')
    try {
        foreach ($name in $files.Keys) {
            $src = $files[$name]
            if (!(Test-Path -LiteralPath $src)) { throw "Missing package input: $src" }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $src, $name)
        }
    } finally { $zip.Dispose() }

    $zip = [IO.Compression.ZipFile]::OpenRead($tempZip)
    try {
        if ($zip.Entries.Count -ne $files.Count) { throw "Unexpected package entry count: $($zip.Entries.Count)" }
        foreach ($name in $files.Keys) {
            $entry = $zip.GetEntry($name)
            if (!$entry) { throw "Missing entry in archive: $name" }
            $stream = $entry.Open()
            try { $actual = Get-Sha256Stream -Stream $stream }
            finally { $stream.Dispose() }
            $expected = Get-Sha256File -LiteralPath $files[$name]
            if ($actual -ne $expected) { throw "Invalid package entry hash: $name" }
            $entryManifest += [ordered]@{
                name = $name
                bytes = $entry.Length
                sha256 = $actual
            }
        }
    } finally { $zip.Dispose() }

    $zipHash = Get-Sha256File -LiteralPath $tempZip
    $zipBytes = (Get-Item -LiteralPath $tempZip).Length
    $archiveName = "StudyReader-$version-win-x64-$($zipHash.Substring(0, 12)).zip"
    $dest = Join-Path $out $archiveName
    if (Test-Path -LiteralPath $dest) {
        if ((Get-Sha256File -LiteralPath $dest) -ne $zipHash) {
            Remove-Item -LiteralPath $dest -Force
            [IO.File]::Move($tempZip, $dest)
        } else {
            Remove-Item -LiteralPath $tempZip -Force
        }
    } else {
        [IO.File]::Move($tempZip, $dest)
    }
    $tempZip = $null

    if ((Get-Sha256File -LiteralPath $dest) -ne $zipHash) {
        throw 'Final ZIP hash mismatch'
    }
    "$zipHash  $archiveName" | Set-Content -Encoding Ascii -LiteralPath "$dest.sha256"

    # 9. Verify the produced archive with the standalone verification script.
    $verifyJson = & (Join-Path $PSScriptRoot 'tests\verify-package.ps1') -Archive $dest -ExpectedHash $zipHash
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "verify-package.ps1 failed (exit $LASTEXITCODE)"
    }
    $verifyInfo = ($verifyJson -join "`n") | ConvertFrom-Json

    # 10. Write reproducible build manifest alongside the ZIP (outside the 8-entry archive).
    $manifest = [ordered]@{
        channel = 'release'
        version = $version
        productVersion = $peInfo.ProductVersion
        fileVersion = $peInfo.FileVersion
        commit = $commit
        dirty = $isDirty
        builtUtc = [DateTime]::UtcNow.ToString('o')
        archive = $archiveName
        bytes = $zipBytes
        sha256 = $zipHash
        executableSha256 = $verifyInfo.executableSha256
        tools = [ordered]@{
            node = (Capture-Command 'node' @('--version'))
            python = (Capture-Command 'python' @('--version'))
            rustc = (Capture-Command 'rustc' @('--version'))
            windows = $verifyInfo.windows
            machineWebView2 = $verifyInfo.machineWebView2
        }
        volumes = $volumes
        entries = $entryManifest
    }
    $manifestJson = ($manifest | ConvertTo-Json -Depth 6) + "`n"
    [IO.File]::WriteAllText("$dest.manifest.json", $manifestJson, [Text.UTF8Encoding]::new($false))
    Write-Output $dest
} finally {
    if ($tempZip -and (Test-Path -LiteralPath $tempZip)) {
        Remove-Item -LiteralPath $tempZip -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $staging) {
        Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
    }
    Set-Location $origLoc
}
