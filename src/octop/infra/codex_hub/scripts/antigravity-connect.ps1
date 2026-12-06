# Workspace Antigravity Bot: one-click installer (Windows PowerShell 5.1+).
#
#   $env:OCTOP_CODEX_SERVER='<server>'; $env:OCTOP_CODEX_TOKEN='<token>'; irm <server>/api/codex/antigravity-connect.ps1 | iex
#
# Installs the connector in %USERPROFILE%\.octop-antigravity and registers it
# as a Sidecar in the signed-in Antigravity desktop app.

param([switch]$Installer, [switch]$Uninstall, [switch]$ShowSetupSite, [string]$SetupFile)

$ErrorActionPreference = 'Stop'

function Read-InstallerConnection {
    if ($SetupFile -and $SetupFile.ToLower().EndsWith('.json')) {
        $setup = Get-Content -Path $SetupFile -Raw -Encoding UTF8 | ConvertFrom-Json -ErrorAction Stop
    } else {
        $footer = New-Object byte[] 1024
        $file = [IO.File]::OpenRead($SetupFile)
        try {
            [void]$file.Seek(-$footer.Length, [IO.SeekOrigin]::End)
            if ($file.Read($footer, 0, $footer.Length) -ne $footer.Length) {
                throw 'Could not read the Antigravity installer connection details.'
            }
        } finally {
            $file.Dispose()
        }
        $parts = [Text.Encoding]::UTF8.GetString($footer).TrimEnd() -split "`n", 2
        if ($parts.Count -ne 2 -or $parts[0] -cne 'OCTOP-ANTIGRAVITY-SETUP-1') {
            throw 'Download a new installer from Connect this computer in Workspace.'
        }
        $setup = $parts[1] | ConvertFrom-Json -ErrorAction Stop
    }
    if ($setup.credential -cnotmatch '^cx[en]_[A-Za-z0-9_-]{43}$' -or
        ($setup.credential.StartsWith('cxe_') -and $setup.enrollment_id -cnotmatch '^[A-Za-z0-9_-]+$')) {
        throw 'Invalid Workspace installer connection details.'
    }
    $uri = $null
    if (-not [uri]::TryCreate([string]$setup.server, [UriKind]::Absolute, [ref]$uri) -or
        $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.Scheme -notin @('http', 'https')) {
        throw 'The Workspace site must be a valid HTTP or HTTPS URL.'
    }
    $hasFullAccess = $setup.PSObject.Properties.Name -contains 'full_access'
    return @{
        server = $uri.GetLeftPart([UriPartial]::Path).TrimEnd('/')
        credential = $setup.credential
        enrollment_id = $setup.enrollment_id
        full_access = if ($hasFullAccess) { [bool]$setup.full_access } else { $true }
    }
}

if ($ShowSetupSite) {
    (Read-InstallerConnection).server
    exit 0
}

$dir = Join-Path $env:USERPROFILE '.octop-antigravity'
$taskName = 'OctopAntigravityConnector'

function Remove-LegacyScheduledTask([string]$Name) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & cmd.exe /c "schtasks /Delete /TN `"$Name`" /F >nul 2>&1"
    } catch {
    } finally {
        $ErrorActionPreference = $prev
    }
}

if ($Uninstall) {
    $stopCmd = Join-Path $dir 'stop.cmd'
    if (Test-Path $stopCmd) { & cmd.exe /c $stopCmd | Out-Null }
    Remove-LegacyScheduledTask $taskName
    exit 0
}

$server = $env:OCTOP_CODEX_SERVER
$token = $env:OCTOP_CODEX_TOKEN
$code = $env:OCTOP_CODEX_ENROLLMENT
$fullAccess = $true
if ($env:OCTOP_BOT_FULL_ACCESS -and $env:OCTOP_BOT_FULL_ACCESS.Trim().ToLower() -in @('0', 'false', 'no', 'off')) {
    $fullAccess = $false
}
if ($Installer) {
    $connection = Read-InstallerConnection
    $server = $connection.server
    $token = if ($connection.credential.StartsWith('cxn_')) { $connection.credential } else { $null }
    $code = if (-not $token) { $connection.credential } else { $null }
    $fullAccess = [bool]$connection.full_access
}
if (-not $server -or (-not $token -and $code -cnotmatch '^cxe_[A-Za-z0-9_-]{43}$')) {
    throw 'Workspace server and a valid enrollment code or connector token are required.'
}
$server = $server.TrimEnd('/')

New-Item -ItemType Directory -Force -Path $dir | Out-Null
$configPath = Join-Path $dir 'connector.json'

# Ensure TLS 1.2 on Windows PowerShell 5.1
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

# Read existing installation config so re-running the installer performs a clean update
$existingToken = $null
$existingServer = $null
$existingRoots = $null
if (Test-Path $configPath) {
    try {
        $old = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($old.token -and $old.token -cmatch '^cxn_[A-Za-z0-9_-]{43}$') {
            $existingToken = $old.token
        }
        if ($old.server) {
            $existingServer = ([string]$old.server).TrimEnd('/')
        }
        if ($old.workspace_roots -and @($old.workspace_roots).Count -gt 0) {
            $existingRoots = @($old.workspace_roots)
        }
    } catch {}
}

# Redeem short-lived enrollment code if needed (fall back to existing token on same-server re-run)
if (-not $token -and $code) {
    $bodyObj = @{ code = $code }
    if ($existingToken -and ($existingServer -eq $server -or -not $existingServer)) {
        $bodyObj.existing_token = $existingToken
    }
    try {
        $redeem = Invoke-RestMethod -Method Post -Uri "$server/api/codex/enrollments/redeem" -ContentType 'application/json' -Body ($bodyObj | ConvertTo-Json)
        $token = $redeem.token
    } catch {
        if ($existingToken -and $existingServer -eq $server) {
            $token = $existingToken
        } else {
            throw
        }
    }
    if (-not $token) { throw 'Enrollment redeem returned no connector token.' }
}

# Stop any running connector before updating files/venv to avoid file locks
$stopCmd = Join-Path $dir 'stop.cmd'
if (Test-Path $stopCmd) {
    try { & cmd.exe /c $stopCmd | Out-Null } catch {}
} else {
    try {
        Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*antigravity_connector.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch {}
}

# Find Python 3
$py = (Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
if (-not $py) {
    $py = (Get-Command py -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
}
if (-not $py) {
    throw 'Python 3 is required. Please install Python 3 from python.org or Microsoft Store and retry.'
}

$venvDir = Join-Path $dir 'venv'
$venvPy = Join-Path $venvDir 'Scripts\python.exe'
if (-not (Test-Path $venvPy)) {
    & $py -m venv $venvDir
}
& $venvPy -m pip install --quiet --upgrade pip websockets

# Download latest standalone Antigravity connector
$connectorPy = Join-Path $dir 'antigravity_connector.py'
Invoke-WebRequest -UseBasicParsing -Uri "$server/api/codex/antigravity-connector.py" -OutFile $connectorPy

# Persist config (keeps token out of process command line and preserves custom workspace_roots on update)
$roots = @($existingRoots | Where-Object { $_ })
if ($roots.Count -eq 1 -and $roots[0] -eq $env:USERPROFILE) { $roots = @() }
$cfgJson = @{
    server = $server
    token = $token
    workspace_roots = $roots
    turbo = $fullAccess
} | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText($configPath, $cfgJson, (New-Object Text.UTF8Encoding($false)))

$venvPyw = Join-Path $venvDir 'Scripts\pythonw.exe'
$launcher = if (Test-Path $venvPyw) { $venvPyw } else { $venvPy }
$restartCmd = Join-Path $dir 'restart.cmd'
$startCmd = Join-Path $dir 'start.cmd'
$agyBin = (Get-Command agy -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)

if ($fullAccess -and $agyBin) {
    # Disable desktop Sidecar so it does not compete with the standalone full-access CLI connector.
    try { & $venvPy $connectorPy --config $configPath --disable-sidecar | Out-Null } catch {}

    @"
@echo off
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { `$_.CommandLine -like '*antigravity_connector.py*' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }"
"@ | Set-Content -Encoding ASCII $stopCmd

    @"
@echo off
start "" /B "$launcher" "$connectorPy" --config "$configPath"
"@ | Set-Content -Encoding ASCII $startCmd

    @"
@echo off
call "$stopCmd"
call "$startCmd"
"@ | Set-Content -Encoding ASCII $restartCmd

    try {
        schtasks /Create /F /SC ONLOGON /TN $taskName /TR "`"$launcher`" `"$connectorPy`" --config `"$configPath`"" | Out-Null
    } catch {
        $startup = [Environment]::GetFolderPath('Startup')
        Copy-Item -Force $startCmd (Join-Path $startup 'OctopAntigravityConnector.cmd')
    }
    & cmd.exe /c $restartCmd
    Write-Output 'Antigravity Bot CLI connector installed and started (full-access turbo mode).'
} else {
    @"
@echo off
"$venvPy" "$connectorPy" --config "$configPath" --disable-sidecar
"@ | Set-Content -Encoding ASCII $stopCmd

    @"
@echo off
"$venvPy" "$connectorPy" --config "$configPath" --register-sidecar
"@ | Set-Content -Encoding ASCII $startCmd

    @"
@echo off
call "$startCmd"
"@ | Set-Content -Encoding ASCII $restartCmd

    # Retire the old standalone connector. The desktop now manages its lifecycle.
    Remove-LegacyScheduledTask $taskName
    $oldStartup = Join-Path ([Environment]::GetFolderPath('Startup')) 'OctopAntigravityConnector.cmd'
    if (Test-Path -LiteralPath $oldStartup) { Remove-Item -LiteralPath $oldStartup }

    & $venvPy $connectorPy --config $configPath --register-sidecar
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not register the Antigravity Sidecar.'
    }
    if ($fullAccess) {
        Write-Output 'Antigravity CLI (agy) not found on PATH; installed Desktop Sidecar mode. To avoid prompts in Antigravity Desktop, set Tool Execution Policy to Always Proceed.'
    } else {
        Write-Output 'Antigravity Bot Sidecar installed. Open Antigravity App and stay signed in.'
    }
}
