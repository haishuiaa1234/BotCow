# Workspace Claude Bot: one-click installer (Windows PowerShell 5.1+).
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
                throw 'Could not read the Claude installer connection details.'
            }
        } finally {
            $file.Dispose()
        }
        $parts = [Text.Encoding]::UTF8.GetString($footer).TrimEnd() -split "`n", 2
        if ($parts.Count -ne 2 -or $parts[0] -cne 'OCTOP-CLAUDE-SETUP-1') {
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

$dir = Join-Path $env:USERPROFILE '.octop-claude'
$taskName = 'OctopClaudeConnector'

if ($Uninstall) {
    $stopCmd = Join-Path $dir 'stop.cmd'
    if (Test-Path $stopCmd) { & cmd.exe /c $stopCmd | Out-Null }
    schtasks /Delete /TN $taskName /F 2>$null | Out-Null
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

if (-not $token -and $code) {
    $existingToken = $null
    if (Test-Path $configPath) {
        try {
            $old = Get-Content $configPath -Raw | ConvertFrom-Json
            if ($old.token -and $old.token -cmatch '^cxn_[A-Za-z0-9_-]{43}$') {
                $existingToken = $old.token
            }
        } catch {}
    }
    $bodyObj = @{ code = $code }
    if ($existingToken) { $bodyObj.existing_token = $existingToken }
    $redeem = Invoke-RestMethod -Method Post -Uri "$server/api/codex/enrollments/redeem" -ContentType 'application/json' -Body ($bodyObj | ConvertTo-Json)
    $token = $redeem.token
    if (-not $token) { throw 'Enrollment redeem returned no connector token.' }
}

$py = (Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
if (-not $py) {
    $py = (Get-Command py -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
}
if (-not $py) {
    throw 'Python 3 is required. Please install Python 3 and retry.'
}

$venvDir = Join-Path $dir 'venv'
$venvPy = Join-Path $venvDir 'Scripts\python.exe'
$venvPyw = Join-Path $venvDir 'Scripts\pythonw.exe'
if (-not (Test-Path $venvPy)) {
    & $py -m venv $venvDir
}
& $venvPy -m pip install --quiet --upgrade pip websockets

$connectorPy = Join-Path $dir 'claude_connector.py'
Invoke-WebRequest -UseBasicParsing -Uri "$server/api/codex/claude-connector.py" -OutFile $connectorPy

$cfgJson = @{
    server = $server
    token = $token
    workspace_roots = @($env:USERPROFILE)
    dangerously_skip_permissions = $fullAccess
} | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText($configPath, $cfgJson, (New-Object Text.UTF8Encoding($false)))

$launcher = if (Test-Path $venvPyw) { $venvPyw } else { $venvPy }
$stopCmd = Join-Path $dir 'stop.cmd'
$restartCmd = Join-Path $dir 'restart.cmd'
$startCmd = Join-Path $dir 'start.cmd'

@"
@echo off
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { `$_.CommandLine -like '*claude_connector.py*' } | ForEach-Object { Stop-Process -Id `$_.ProcessId -Force -ErrorAction SilentlyContinue }"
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
    Copy-Item -Force $startCmd (Join-Path $startup 'OctopClaudeConnector.cmd')
}

& cmd.exe /c $restartCmd
Write-Output 'Claude Bot connector installed and started.'
