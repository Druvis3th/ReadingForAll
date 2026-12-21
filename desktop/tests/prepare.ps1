$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$fixture = Join-Path $PWD '.tools\check2'
if(Test-Path $fixture){throw 'Use a fresh fixture directory.'}
New-Item -ItemType Directory "$fixture\desktop" | Out-Null
Copy-Item study-root "$fixture\desktop"
Copy-Item StudyReader.exe "$fixture\desktop\study-desktop.exe"
