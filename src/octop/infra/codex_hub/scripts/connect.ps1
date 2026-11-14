# Octop Codex Hub: connect this machine's Codex CLI (Windows PowerShell 5.1+).
#
#   $env:OCTOP_CODEX_SERVER='<server>'; $env:OCTOP_CODEX_TOKEN='<token>'; irm <server>/api/codex/connect.ps1 | iex
#
# Installs Node.js / Codex CLI / Python with winget if missing, signs in if
# needed, then keeps a connector running in this window.
# Re-run later with %USERPROFILE%\.octop-codex\connect.cmd

& {
    # Native tools write progress to stderr; under 'Stop' PowerShell 5.1 would
    # turn that into terminating errors, so exit codes are checked explicitly.
    $ErrorActionPreference = 'Continue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    function Say($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
    function Fail($msg) { Write-Host "xx $msg" -ForegroundColor Red; throw $msg }
    function Have($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }
    function Refresh-Path {
        $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
            [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    function Winget-Install($id) {
        if (-not (Have winget)) { return $false }
        Say "Installing $id with winget"
        winget install -e --id $id --accept-source-agreements --accept-package-agreements
        Refresh-Path
        return $true
    }
    function Find-Python {
        foreach ($cand in @('py -3', 'python', 'python3')) {
            $parts = @($cand -split ' ')
            if (-not (Have $parts[0])) { continue }
            $rest = @($parts | Select-Object -Skip 1)
            $ok = & $parts[0] @rest -c "import sys; print(sys.version_info >= (3, 10))" 2>$null
            if ("$ok".Trim() -eq 'True') { return $cand }
        }
        return $null
    }

    $server = $env:OCTOP_CODEX_SERVER
    $token = $env:OCTOP_CODEX_TOKEN
    if (-not $server -or -not $token) { Fail 'OCTOP_CODEX_SERVER and OCTOP_CODEX_TOKEN are required' }
    $server = $server.TrimEnd('/')
    $dir = Join-Path $env:USERPROFILE '.octop-codex'
    New-Item -ItemType Directory -Force -Path $dir -ErrorAction Stop | Out-Null

    # 1. Codex CLI
    if (-not (Have codex)) {
        if (-not (Have npm)) {
            if (-not (Winget-Install 'OpenJS.NodeJS.LTS') -or -not (Have npm)) {
                Fail 'Node.js not found. Install it from https://nodejs.org, then run this again.'
            }
        }
        Say 'Installing Codex CLI: npm install -g @openai/codex'
        npm install -g @openai/codex
        Refresh-Path
        if (-not (Have codex)) { Fail 'codex is installed but not on PATH; open a new window and run this again.' }
    }

    # 2. Sign in (ChatGPT account) if needed
    cmd /c "codex login status >nul 2>&1"
    if ($LASTEXITCODE -ne 0) {
        Say 'Signing in to Codex (a browser window will open)'
        codex login
        if ($LASTEXITCODE -ne 0) { Fail 'Codex sign-in did not complete.' }
    }

    # 3. Python + websockets in a private venv
    $py = Find-Python
    if (-not $py) {
        Winget-Install 'Python.Python.3.12' | Out-Null
        $py = Find-Python
        if (-not $py) { Fail 'Python 3.10+ not found. Install it from https://www.python.org, then run this again.' }
    }
    $venvPy = Join-Path $dir 'venv\Scripts\python.exe'
    if (-not (Test-Path $venvPy)) {
        Say "Preparing connector environment in $dir"
        $parts = @($py -split ' ')
        $pyArgs = @($parts | Select-Object -Skip 1)
        & $parts[0] @pyArgs -m venv (Join-Path $dir 'venv')
        if ($LASTEXITCODE -ne 0) { Fail 'python -m venv failed.' }
    }
    & $venvPy -m pip install -q --disable-pip-version-check --upgrade websockets
    if ($LASTEXITCODE -ne 0) { Fail 'pip install websockets failed.' }

    # 4. Connector + launcher for next time
    $script = Join-Path $dir 'octop_codex_connector.py'
    Invoke-WebRequest -UseBasicParsing -Uri "$server/api/codex/connector.py" -OutFile $script -ErrorAction Stop
    $launcher = Join-Path $dir 'connect.cmd'
    Set-Content -Path $launcher -Encoding ASCII -Value @(
        '@echo off',
        "`"$venvPy`" `"$script`" --server `"$server`" --token `"$token`" %*",
        'pause'
    )

    Say "This machine stays online while this window is open. Next time run: $launcher"
    & $venvPy $script --server $server --token $token
}
