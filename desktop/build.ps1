param([switch]$Release)
$ErrorActionPreference='Stop'
$origLocation = Get-Location
try {
Set-Location $PSScriptRoot
if(Test-Path '.tools\toolchain\bin\cargo.exe'){
    $env:Path="$PSScriptRoot\.tools\toolchain\bin;$env:Path"
    $env:CARGO_HOME="$PSScriptRoot\.tools\mirror"
}
if(Test-Path '.tools\node_modules\node-win-x64\bin\node.exe'){
    $env:Path="$PSScriptRoot\.tools\node_modules\node-win-x64\bin;$env:Path"
}
if(!(Test-Path 'node_modules\vite')){
    npm.cmd ci
    if($LASTEXITCODE){throw 'npm ci failed'}
}
if($Release){
    node ../app/check-version.cjs
    if($LASTEXITCODE){throw 'Version mismatch'}
    node ../app/pdf-assets.cjs
    if($LASTEXITCODE){throw 'Offline PDF assets failed validation'}
}
node catalog.mjs
if($LASTEXITCODE){throw "Missing book submodules"}
node node_modules/vue-tsc/bin/vue-tsc.js --noEmit
if($LASTEXITCODE){throw 'Type check failed'}
node node_modules/vite/bin/vite.js build
if($LASTEXITCODE){throw 'Vite build failed'}
Set-Location src-tauri
if($Release){
    cargo build --release --locked --features custom-protocol -j 6
    if($LASTEXITCODE){throw 'Cargo release build failed'}
    Write-Output (Resolve-Path 'target\release\study-desktop.exe').Path
    return
}
cargo build --locked --features custom-protocol -j 6
if($LASTEXITCODE){throw 'Cargo build failed'}
Set-Location ..
$out=if(Get-Process StudyReader -ErrorAction SilentlyContinue){'StudyReader-next.exe'}else{'StudyReader.exe'}
Copy-Item -LiteralPath 'src-tauri\target\debug\study-desktop.exe' -Destination $out -Force
Write-Output $out
Write-Output 'Desktop build complete.'
} finally {
    Set-Location $origLocation
}

