param([Parameter(Mandatory = $true)][string]$NdkRoot)

$ErrorActionPreference = 'Stop'
$clang = Join-Path $NdkRoot 'toolchains/llvm/prebuilt/windows-x86_64/bin/clang.exe'
$public = Join-Path $PSScriptRoot '../site/public'
New-Item -ItemType Directory -Force -Path $public | Out-Null
$output = Join-Path $public 'eyepiece-headtrack-arm64'
$sources = @((Join-Path $PSScriptRoot 'pose-stdio.c'), (Join-Path $PSScriptRoot 'headtrack.c'))
& $clang '--target=aarch64-linux-android21' -std=gnu11 -O2 -Wall -Wextra -Werror -o $output @sources -ldl -lm '-Wl,--strip-all'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$hash = Get-FileHash -LiteralPath $output -Algorithm SHA256
$manifest = Join-Path $PSScriptRoot '../src/headtrack-binary.ts'
Set-Content -LiteralPath $manifest -Encoding utf8 -Value ('export const headtrackSha256 = "{0}";' -f $hash.Hash.ToLowerInvariant())
$hash
