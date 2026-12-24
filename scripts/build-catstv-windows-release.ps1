#Requires -Version 5.1
<#
.SYNOPSIS
    Build the native Windows CatsTV payload, NSIS installer, and portable ZIP.

.DESCRIPTION
    This is the CatsTV Windows release entrypoint. It reuses the tested native
    payload builder with the CatsTV product profile, then verifies that all
    three artifacts were produced before copying them to the output directory.

    The installer is per-user and defaults to:
      %LOCALAPPDATA%\Programs\CatsTV

    Application data stays isolated at:
      %APPDATA%\CatsTV

    The script does not install Go, Bun, Python, a C compiler, WebView2, or
    NSIS. Native launch and installed-app acceptance still have to run on a
    Windows machine.

.PARAMETER OutputDir
    Directory for the installer and portable ZIP. Relative paths are resolved
    from the repository root. The default is the repository's dist folder.
#>
[CmdletBinding()]
param(
    [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

if ($env:OS -ne "Windows_NT") {
    throw "scripts/build-catstv-windows-release.ps1 is the native Windows entrypoint. Cross-compiling from another OS is not native acceptance."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $outputRoot = Join-Path $repoRoot "dist"
}
elseif ([IO.Path]::IsPathRooted($OutputDir)) {
    $outputRoot = [IO.Path]::GetFullPath($OutputDir)
}
else {
    $outputRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot $OutputDir))
}

$versionFile = Join-Path $repoRoot "VERSION"
if (-not (Test-Path -LiteralPath $versionFile -PathType Leaf)) {
    throw "VERSION file is required"
}
$version = (Get-Content -LiteralPath $versionFile -Raw).Trim()

$pythonCommand = Get-Command "python" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $pythonCommand) {
    throw "Python 3 is required to build the CatsTV NSIS installer"
}

$builder = Join-Path $PSScriptRoot "build-beeftv-windows-release.ps1"
& $builder -Product "CatsTV"

$goCommand = Get-Command "go" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $goCommand) {
    throw "Go is required to create the CatsTV portable ZIP"
}

# Build both packages in isolation. A failed second package must not leave a
# new installer in dist/ that looks like a complete Windows release.
$stagingRoot = Join-Path ([IO.Path]::GetTempPath()) ("catstv-windows-release-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $stagingRoot | Out-Null
try {
    $installerName = "CatsTV-$version-windows-amd64-setup.exe"
    $portableName = "CatsTV-$version-windows-amd64.zip"
    $installerPath = Join-Path $stagingRoot $installerName
    $portablePath = Join-Path $stagingRoot $portableName

    Write-Host "Packaging $installerName"
    & $pythonCommand.Source (Join-Path $repoRoot "scripts\package-desktop-installer.py") `
        "--platform" "windows-amd64" `
        "--product" "catstv" `
        "--version" $version `
        "--input" (Join-Path $repoRoot "backend\cmd\desktop\build\bin") `
        "--output-dir" $stagingRoot
    if ($LASTEXITCODE -ne 0) {
        throw "CatsTV NSIS packaging failed with exit code $LASTEXITCODE"
    }

    Write-Host "Packaging $portableName"
    Push-Location (Join-Path $repoRoot "backend")
    try {
        & $goCommand.Source "run" "./cmd/update-release" "package" `
            "--product" "catstv" `
            "--platform" "windows-amd64" `
            "--input" "cmd/desktop/build/bin" `
            "--output" $portablePath
        if ($LASTEXITCODE -ne 0) {
            throw "CatsTV portable ZIP packaging failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }

    foreach ($artifact in @($installerPath, $portablePath)) {
        $item = Get-Item -LiteralPath $artifact -ErrorAction SilentlyContinue
        if (-not $item -or $item.Length -le 0) {
            throw "Expected CatsTV release artifact was not created: $artifact"
        }
    }

    New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
    Move-Item -LiteralPath $installerPath -Destination (Join-Path $outputRoot $installerName) -Force
    Move-Item -LiteralPath $portablePath -Destination (Join-Path $outputRoot $portableName) -Force

    Write-Host "CatsTV installer: $(Join-Path $outputRoot $installerName)"
    Write-Host "CatsTV portable ZIP: $(Join-Path $outputRoot $portableName)"
}
finally {
    if (Test-Path -LiteralPath $stagingRoot) {
        Remove-Item -LiteralPath $stagingRoot -Recurse -Force
    }
}

Write-Host "Launch CatsTV.exe and run the installed-app acceptance before publishing these artifacts."
