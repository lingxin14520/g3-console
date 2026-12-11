param([string]$ElectronDist = "node_modules/electron/dist")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = (Resolve-Path "$PSScriptRoot/..").Path
if (!(Test-Path -LiteralPath "$ElectronDist/electron.exe")) {
  $installer = Join-Path (Split-Path -Parent $ElectronDist) "install.js"
  & node $installer
  if ($LASTEXITCODE -ne 0) {throw "Electron installation failed."}
}
$dist = (Resolve-Path $ElectronDist).Path
if (!(Test-Path -LiteralPath "$dist/electron.exe")) { throw "Windows x64 Electron distribution required." }
$tinker = Test-Path -LiteralPath "$root/host/web/build/index.html"
$name = if ($tinker) { "Tinkerglass-G3" } else { "G3-Console" }
$site = if ($tinker) { "host/web/build" } else { "dist/site" }
if (!(Test-Path -LiteralPath "$root/$site/index.html")) { throw "Build the site first." }
$stage = "$root/release/$name-" + [Guid]::NewGuid().ToString("N")
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Get-ChildItem -LiteralPath $dist | Copy-Item -Destination $stage -Recurse
Rename-Item -LiteralPath "$stage/electron.exe" -NewName "$name.exe"
$app = "$stage/resources/app"
New-Item -ItemType Directory -Path "$app/$site" -Force | Out-Null
Copy-Item -LiteralPath "$root/desktop" -Destination $app -Recurse
Get-ChildItem -LiteralPath "$root/$site" -Force | Copy-Item -Destination "$app/$site" -Recurse
foreach ($file in "LICENSE","NOTICE","THIRD-PARTY-NOTICES") {
  if (Test-Path -LiteralPath "$root/$file") { Copy-Item -LiteralPath "$root/$file" -Destination $app }
}
$version = (Get-Content -LiteralPath "$root/package.json" -Raw | ConvertFrom-Json).version
$meta = @{name=$name.ToLowerInvariant();version=$version;main="desktop/main.cjs"} | ConvertTo-Json
[IO.File]::WriteAllText("$app/package.json",$meta)
$report = Join-Path ([IO.Path]::GetTempPath()) ("g3-smoke-" + [Guid]::NewGuid().ToString("N") + ".txt")
$p = Start-Process -FilePath "$stage/$name.exe" -ArgumentList "--smoke-check","`"--smoke-output=$report`"" -Wait -PassThru -WindowStyle Hidden
if ($p.ExitCode -ne 0 -or !(Test-Path -LiteralPath $report)) {throw "Desktop startup failed."}
$result = Get-Content -LiteralPath $report -Raw
if ($result -notmatch "tray background active|Tinkerglass ready") { throw $result }
$zip = "$root/release/$name-Windows-x64.zip"
if (Test-Path -LiteralPath $zip) {Remove-Item -LiteralPath $zip}
[IO.Compression.ZipFile]::CreateFromDirectory($stage,$zip)
Get-FileHash -Algorithm SHA256 -LiteralPath $zip
