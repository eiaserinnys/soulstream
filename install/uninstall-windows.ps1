# Removes what install-windows.ps1 installed: the logon task, the processes it recorded, the soulstream and atom
# databases and the soulstream role, and the install folder. PostgreSQL and the coding agent CLIs stay.
# Only a folder with the installer's marker file is touched; anything else stops before a change.
#
# Usage, from an elevated PowerShell:
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/eiaserinnys/soulstream/beta/install/uninstall-windows.ps1)))
#   options: [-InstallRoot <folder>] [-PostgresPassword <password>] [-NonInteractive]

param(
    [string]$InstallRoot = "",
    [string]$PostgresPassword = "",
    [switch]$NonInteractive
)

$ErrorActionPreference = "Stop"
$TASK_NAME = "SoulstreamServer"
$INSTALL_MARKER = ".soulstream-windows-install"
$PG_SERVICE = "postgresql-x64-17"

function Write-Step { param([string]$Message) Write-Host ""; Write-Host "== $Message" -ForegroundColor Cyan }

# Windows PowerShell 5.1 turns native stderr into error records that stop the script under "Stop"; the exit code decides.
function Invoke-Native {
    param([string]$File, [string[]]$Arguments)
    $ErrorActionPreference = "Continue"
    & $File @Arguments 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE." }
}

function Get-NativeOutput {
    param([string]$File, [string[]]$Arguments)
    $ErrorActionPreference = "Continue"
    & $File @Arguments 2>$null
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Run this script from an elevated PowerShell (Run as administrator)."
}
if ([string]::IsNullOrWhiteSpace($InstallRoot)) { $InstallRoot = Join-Path $env:LOCALAPPDATA "SoulstreamServer" }
$InstallRoot = [System.IO.Path]::GetFullPath($InstallRoot)
if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot $INSTALL_MARKER))) {
    throw "$InstallRoot has no $INSTALL_MARKER file, so it is not a folder install-windows.ps1 created. Nothing was removed."
}

Write-Step "Stopping Soulstream"
if (Get-ScheduledTask -TaskName $TASK_NAME -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TASK_NAME -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TASK_NAME -Confirm:$false
}
foreach ($name in @("haniel.pid", "runner.pid")) {
    $file = Join-Path $InstallRoot $name
    if (-not (Test-Path $file)) { continue }
    $recorded = (Get-Content -LiteralPath $file | Select-Object -First 1)
    if ($recorded -match "^\d+$") {
        # A recorded PID can be reused after a reboot: only a process that was started from this folder is stopped.
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$recorded" -ErrorAction SilentlyContinue
        if ($owner -and $owner.CommandLine -and $owner.CommandLine.Contains($InstallRoot)) {
            $null = Get-NativeOutput "taskkill.exe" @("/PID", $recorded, "/T", "/F")
        }
    }
}

Write-Step "Removing the databases"
$passwordFile = Join-Path $InstallRoot ".postgres-superuser-password"
$savedPasswordFile = Join-Path $env:USERPROFILE ".soulstream-postgres-superuser-password"
$keptPassword = $null
if (Test-Path $passwordFile) { $keptPassword = "$(Get-Content -LiteralPath $passwordFile | Select-Object -First 1)" }
if ([string]::IsNullOrEmpty($PostgresPassword)) { $PostgresPassword = $keptPassword }
$service = Get-Service -Name $PG_SERVICE -ErrorAction SilentlyContinue
if ($null -eq $service) {
    Write-Host "   PostgreSQL service $PG_SERVICE not found; no database to remove."
} else {
    if ($service.Status -ne "Running") { Start-Service -Name $PG_SERVICE }
    if ([string]::IsNullOrEmpty($PostgresPassword)) {
        if ($NonInteractive) { throw "Pass the PostgreSQL superuser password with -PostgresPassword." }
        $secure = Read-Host "PostgreSQL superuser (postgres) password" -AsSecureString
        $PostgresPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    }
    $pathName = (Get-CimInstance Win32_Service -Filter "Name='$PG_SERVICE'").PathName
    if ($pathName -notmatch '^"?([^"]+)\\pg_ctl\.exe') { throw "Cannot find the PostgreSQL bin folder from the $PG_SERVICE service." }
    $psql = Join-Path $Matches[1] "psql.exe"
    $env:PGPASSWORD = $PostgresPassword
    try {
        foreach ($sql in @("DROP DATABASE IF EXISTS soulstream WITH (FORCE)", "DROP DATABASE IF EXISTS atom WITH (FORCE)", "DROP ROLE IF EXISTS soulstream")) {
            Invoke-Native $psql @("-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-c", $sql)
        }
    } finally {
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    }
    Write-Host "   Removed the soulstream and atom databases and the soulstream role."
}

Write-Step "Removing the install folder"
# PostgreSQL stays installed, and the install folder holds the only copy of its superuser password. Keep it outside the
# folder, readable only by this user, so the next install finds it.
$passwordKept = $false
if ($keptPassword -and $service) {
    Remove-Item -LiteralPath $savedPasswordFile -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $passwordFile -Destination $savedPasswordFile -Force
    $null = Get-NativeOutput "icacls.exe" @($savedPasswordFile, "/inheritance:r", "/grant:r", "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):F")
    $passwordKept = $true
}
if (Test-Path $InstallRoot) {
    # Windows PowerShell 5.1's Remove-Item -Recurse walks into junctions and symbolic links (pnpm makes junctions, and
    # agents can leave links in the workspace) and deletes what they point to. rmdir /s removes only the link.
    # rmdir's exit code does not say whether everything went, so the folder's presence decides.
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        $lastError = $null
        try { Invoke-Native "cmd.exe" @("/d", "/c", "rmdir", "/s", "/q", $InstallRoot) } catch { $lastError = $_.Exception.Message }
        if (-not (Test-Path -LiteralPath $InstallRoot)) { break }
        if ($attempt -eq 5) { throw "Could not remove $InstallRoot ($lastError). Close programs that use files in it and run this script again." }
        Start-Sleep -Seconds 2
    }
}
Write-Host ""
Write-Host "Soulstream is removed. PostgreSQL and the coding agent CLIs are still installed." -ForegroundColor Green
if ($passwordKept) { Write-Host "The PostgreSQL superuser password the installer set is saved in $savedPasswordFile. The next install reads it from there." }
