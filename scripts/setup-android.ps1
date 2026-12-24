# Setup helper for the Dr Doom Android build on a new device.
# Run from the project root in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts/setup-android.ps1

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$androidDir = Join-Path $root "android"
$localProps = Join-Path $androidDir "local.properties"

# 1. Find a JDK 17 or newer.
$jdk = $null
if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME "bin\java.exe"))) {
    $jdk = $env:JAVA_HOME
} else {
    $candidates = @(
        "$env:ProgramFiles\Java",
        "$env:ProgramFiles\Eclipse Adoptium",
        "$env:LocalAppData\Programs\Eclipse Adoptium"
    )
    foreach ($base in $candidates) {
        if (Test-Path $base) {
            $found = Get-ChildItem $base -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match "jdk" } |
                Sort-Object Name -Descending | Select-Object -First 1
            if ($found) { $jdk = $found.FullName; break }
        }
    }
}

if (-not $jdk) {
    Write-Host "No JDK found. Install JDK 17 or newer (Android Studio JBR 21 works)."
    Write-Host "Then set JAVA_HOME and re-run this script."
    exit 1
}

$javaExe = Join-Path $jdk "bin\java.exe"
$prev = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$versionLine = (& $javaExe -version 2>&1 | Select-Object -First 1)
$ErrorActionPreference = $prev
if (-not $versionLine) { $versionLine = "java (version check skipped)" }

Write-Host "JDK: $jdk"
Write-Host "     $versionLine"

# 2. Find the Android SDK.
$sdk = $null
if ($env:ANDROID_HOME -and (Test-Path $env:ANDROID_HOME)) { $sdk = $env:ANDROID_HOME }
elseif ($env:ANDROID_SDK_ROOT -and (Test-Path $env:ANDROID_SDK_ROOT)) { $sdk = $env:ANDROID_SDK_ROOT }
elseif (Test-Path "$env:LOCALAPPDATA\Android\Sdk") { $sdk = "$env:LOCALAPPDATA\Android\Sdk" }

if (-not $sdk) {
    Write-Host "No Android SDK found."
    Write-Host "Install Android Studio, then set ANDROID_HOME to the SDK folder."
    Write-Host "Example: $env:LOCALAPPDATA\Android\Sdk"
    exit 1
}
Write-Host "SDK: $sdk"

# 3. Create local.properties if it is missing.
if (-not (Test-Path $localProps)) {
    $sdkPath = $sdk -replace "\\", "/"
    "sdk.dir=$sdkPath" | Set-Content -Path $localProps -Encoding ASCII
    Write-Host "Created $localProps"
} else {
    Write-Host "local.properties already exists, left unchanged."
}

Write-Host ""
Write-Host "Build commands (run from android\):"
Write-Host "  .\gradlew.bat :app:assembleDebug"
Write-Host "  .\gradlew.bat :app:assembleRelease   (needs ~/.drdoom-keys/signing.properties)"
Write-Host ""
Write-Host "Make sure JAVA_HOME points at the JDK above before building:"
Write-Host "  `$env:JAVA_HOME = `"$jdk`""
