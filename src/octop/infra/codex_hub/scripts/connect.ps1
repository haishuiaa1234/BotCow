# Workspace Bot: connect this machine's Codex CLI (Windows PowerShell 5.1+).
#
#   $env:OCTOP_CODEX_SERVER='<server>'; $env:OCTOP_CODEX_TOKEN='<token>'; irm <server>/api/codex/connect.ps1 | iex
#
# Installs Node.js / Codex CLI / Python with winget if missing, signs in if
# needed, then runs the connector in the background (no console window) as a
# per-user scheduled task that starts at logon and restarts on failure.
# Afterwards: %USERPROFILE%\.octop-codex\restart.cmd / stop.cmd / connector.log

param([switch]$Installer, [switch]$Uninstall, [switch]$ShowSetupSite, [string]$SetupFile)

& {
    param([scriptblock]$install)

    function Read-InstallerConnection {
        $footer = New-Object byte[] 1024
        $file = [IO.File]::OpenRead($SetupFile)
        try {
            [void]$file.Seek(-$footer.Length, [IO.SeekOrigin]::End)
            if ($file.Read($footer, 0, $footer.Length) -ne $footer.Length) {
                throw 'Could not read the Workspace installer connection details.'
            }
        } finally {
            $file.Dispose()
        }
        $parts = [Text.Encoding]::UTF8.GetString($footer).TrimEnd() -split '\n', 2
        if ($parts.Count -ne 2 -or $parts[0] -cne 'OCTOP-CODEX-SETUP-3') {
            throw 'Download a new installer from Connect this computer in Workspace.'
        }
        $setup = $parts[1] | ConvertFrom-Json -ErrorAction Stop
        if ($setup.credential -cnotmatch '^cx[en]_[A-Za-z0-9_-]{43}$' -or
            ($setup.credential.StartsWith('cxe_') -and $setup.enrollment_id -cnotmatch '^[A-Za-z0-9_-]+$')) {
            throw 'Invalid Workspace installer connection details.'
        }
        $uri = $null
        if (-not [uri]::TryCreate([string]$setup.server, [UriKind]::Absolute, [ref]$uri) -or
            $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.Scheme -notin @('http', 'https')) {
            throw 'The Workspace site must be a valid HTTP or HTTPS URL.'
        }
        return @{
            server = $uri.GetLeftPart([UriPartial]::Path).TrimEnd('/')
            credential = $setup.credential
            enrollment_id = $setup.enrollment_id
        }
    }

    if ($ShowSetupSite) {
        (Read-InstallerConnection).server
        return
    }

    $server = $env:OCTOP_CODEX_SERVER
    $token = $env:OCTOP_CODEX_TOKEN
    $code = $env:OCTOP_CODEX_ENROLLMENT
    $setupId = $null
    if ($Installer) {
        $connection = Read-InstallerConnection
        if ($connection.server -cne $env:OCTOP_CODEX_SETUP_SITE) {
            throw 'The Workspace site changed. Reopen the installer after downloading it from the workbench.'
        }
        $server = $connection.server
        $token = if ($connection.credential.StartsWith('cxn_')) { $connection.credential }
        $code = if (-not $token) { $connection.credential }
        $setupId = $connection.enrollment_id
    }
    if (-not $Uninstall -and (-not $server -or (-not $token -and $code -notmatch '^cxe_[A-Za-z0-9_-]{43}$'))) {
        throw 'Workspace server and a valid enrollment code or connector token are required.'
    }
    if (-not $Uninstall) {
        $server = $server.TrimEnd('/')
        $uri = [uri]$server
        if (-not $uri.IsAbsoluteUri -or $uri.UserInfo -or
            ($uri.Scheme -ne 'https' -and -not ($uri.Scheme -eq 'http' -and ($Installer -or $token -or $uri.IsLoopback)))) {
            throw 'Workspace setup requires HTTPS. Plain HTTP is allowed for localhost or manual token setup.'
        }
    }
    $dir = Join-Path $env:USERPROFILE '.octop-codex'
    New-Item -ItemType Directory -Force -Path $dir -ErrorAction Stop | Out-Null
    $installLock = $null
    $waiting = $false
    $lockDeadline = [DateTime]::UtcNow.AddMinutes(10)
    do {
        try {
            $installLock = [IO.File]::Open((Join-Path $dir 'install.lock'), 'OpenOrCreate', 'Write', 'None')
        } catch {
            $lockError = $_.Exception.GetBaseException().HResult -band 0xffff
            if (-not $Installer -or $lockError -notin @(32, 33) -or [DateTime]::UtcNow -ge $lockDeadline) {
                throw "Could not lock the Codex connector installation. $_"
            }
            if (-not $waiting) { Write-Host 'Waiting for the other Workspace setup to finish' }
            $waiting = $true
            Start-Sleep -Seconds 1
        }
    } until ($installLock)
    try {
        if (-not $Installer -and -not $Uninstall -and -not $token -and
            (Test-Path -LiteralPath (Join-Path $dir 'connector.json'))) {
            $choice = Read-Host 'Replace the existing Workspace Codex connection on this computer? [y/N]'
            if ($choice -notmatch '^y(es)?$') { throw 'Workspace Codex setup cancelled.' }
        }
        & $install
    } finally {
        $installLock.Dispose()
    }
} {
    # Native tools write progress to stderr; under 'Stop' PowerShell 5.1 would
    # turn that into terminating errors, so exit codes are checked explicitly.
    $ErrorActionPreference = 'Continue'
    if ($Installer) { $ProgressPreference = 'SilentlyContinue' }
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
        $mode = @()
        if ($Installer) { $mode = @('--silent', '--disable-interactivity', '--scope', 'user') }
        winget install -e --id $id --accept-source-agreements --accept-package-agreements @mode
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

    function Stop-Connector {
        param($dir, $taskName)

        # This install's connector (matched by its full path) and the codex
        # app-server it spawned, so their files are not in use. Children are
        # collected first: ending the task does not end them.
        $target = Join-Path $dir 'octop_codex_connector.py'
        $pattern = '^\s*(?:"[^"]+"|\S+)\s+"?' + [regex]::Escape($target) + '"?(?=\s|$)'
        $all = @(Get-CimInstance Win32_Process -ErrorAction Stop)
        $ids = @($all | Where-Object { $_.Name -like 'python*' -and $_.CommandLine -match $pattern } |
            ForEach-Object { $_.ProcessId })
        for ($i = 0; $i -lt $ids.Count; $i++) {
            $ids += @($all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $_.ProcessId -notin $ids } |
                ForEach-Object { $_.ProcessId })
        }
        $processes = if ($ids.Count) { @(Get-Process -Id $ids -ErrorAction SilentlyContinue) }
        schtasks /End /TN $taskName *> $null
        if ($processes) {
            Stop-Process -InputObject $processes -Force -ErrorAction SilentlyContinue
            try {
                Wait-Process -InputObject $processes -Timeout 10 -ErrorAction Stop
            } catch {
                throw "Could not stop the previous Codex connector. $_"
            }
        }
    }
    function Version-Of($text) {
        if ("$text" -match '(\d+)\.(\d+)\.(\d+)') { return [version]$Matches[0] }
        return $null
    }

    $taskName = 'OctopCodexConnector'
    $startupDir = [Environment]::GetFolderPath('Startup')
    if (-not $startupDir) { $startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup' }
    $startup = Join-Path $startupDir 'Octop Codex Connector.lnk'
    if ($Uninstall) {
        Stop-Connector $dir $taskName
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        if ($task) { $task | Unregister-ScheduledTask -Confirm:$false -ErrorAction Stop }
        if (Test-Path -LiteralPath $startup) { Remove-Item -LiteralPath $startup -ErrorAction Stop }
        $installedFiles = @('connector.json', 'connector.json.installing', 'octop_codex_connector.py', 'octop_codex_connector.py.download',
            'kill-connector.ps1', 'restart.cmd', 'stop.cmd', 'venv')
        $installedFiles += @('connector.log', 'connector.log.1', 'connector.log.2', 'connector.log.3')
        foreach ($name in $installedFiles) {
            $path = Join-Path $dir $name
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop }
        }
        return
    }

    $script = Join-Path $dir 'octop_codex_connector.py'
    $download = "$script.download"
    # Fetch the replacement before stopping the old copy, even for a CLI upgrade.
    Say 'Downloading the Workspace connector'
    Invoke-WebRequest -UseBasicParsing -Uri "$server/api/codex/connector.py" -OutFile $download -ErrorAction Stop

    # 1. Codex CLI
    if ($Installer -and -not (Have codex)) {
        Say 'Installing Codex CLI for the current Windows user'
        $codexSetup = Join-Path $PSScriptRoot 'install-codex.ps1'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://chatgpt.com/codex/install.ps1' -OutFile $codexSetup -ErrorAction Stop
        $env:CODEX_NON_INTERACTIVE = '1'
        & (Join-Path $PSHOME 'powershell.exe') -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $codexSetup
        if ($LASTEXITCODE -ne 0) { Fail 'Codex CLI installation failed.' }
        Refresh-Path
        if (-not (Have codex)) { Fail 'The installed Codex CLI was not found on PATH.' }
    } elseif (-not (Have codex)) {
        if (-not (Have npm)) {
            if (-not (Winget-Install 'OpenJS.NodeJS.LTS') -or -not (Have npm)) {
                Fail 'Node.js not found. Install it from https://nodejs.org, then run this again.'
            }
        }
        Say 'Installing Codex CLI: npm install -g @openai/codex'
        npm install -g @openai/codex
        Refresh-Path
        if (-not (Have codex)) { Fail 'codex is installed but not on PATH; open a new window and run this again.' }
    } elseif (Have npm) {
        # Keep an npm-installed CLI current: an old one cannot open threads
        # written by the Codex desktop app ("paginated_threads is not supported yet").
        cmd /c "npm ls -g @openai/codex --depth=0 >nul 2>&1"
        if ($LASTEXITCODE -eq 0) {
            $current = Version-Of (cmd /c "codex --version 2>nul")
            $latest = Version-Of (cmd /c "npm view @openai/codex version 2>nul")
            if ($current -and $latest -and $current -lt $latest) {
                Say "Updating Codex CLI $current -> $latest"
                Stop-Connector $dir $taskName
                npm install -g @openai/codex@latest
                if ($LASTEXITCODE -ne 0) { Say "Could not update Codex CLI (close any running codex and run this again); continuing with $current." }
                Refresh-Path
            }
        }
    }

    # 2. Sign in (ChatGPT account) if needed
    cmd /c "codex login status >nul 2>&1"
    if ($LASTEXITCODE -ne 0) {
        if ($Installer) {
            Say 'Sign in to Codex before sending Codex tasks from Workspace.'
        } else {
            Say 'Signing in to Codex (a browser window will open)'
            codex login
            if ($LASTEXITCODE -ne 0) { Fail 'Codex sign-in did not complete.' }
        }
    }

    # 3. Python + websockets in a private venv
    Say 'Preparing the connector runtime'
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

    # 4. Background service. The token lives in connector.json (only this
    #    user can read it), never on the process command line.
    $config = Join-Path $dir 'connector.json'
    $log = Join-Path $dir 'connector.log'
    $pythonw = Join-Path $dir 'venv\Scripts\pythonw.exe'
    if (-not (Test-Path -LiteralPath $pythonw)) { Fail 'pythonw.exe was not found in the connector environment.' }

    $previous = $null
    if ($Installer -and (Test-Path -LiteralPath $config)) {
        try {
            $saved = Get-Content -LiteralPath $config -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
            if (([string]$saved.server).TrimEnd('/') -ceq $server -and
                $saved.token -cmatch '^cxn_[A-Za-z0-9_-]{43}$') {
                $previous = $saved
            }
        } catch {
            Say 'Reading a fresh connection from the installer'
        }
    }
    if ($previous -and $setupId -and $setupId -cin @($previous.setup_ids)) {
        $token = $previous.token
        Say 'Reusing the existing Workspace connection'
    }
    if (-not $token) {
        Say 'Connecting this computer to Workspace'
        $body = @{code = $code}
        if ($previous) { $body.existing_token = $previous.token }
        try {
            $credential = Invoke-RestMethod -Method Post -Uri "$server/api/codex/enrollments/redeem" `
                -ContentType 'application/json' -Body ($body | ConvertTo-Json -Compress) `
                -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction Stop
            $token = $credential.token
        } catch {
            Fail 'Workspace enrollment failed. Download a new installer from the workbench and try again.'
        }
        if ($token -notmatch '^cxn_[A-Za-z0-9_-]{43}$') { Fail 'Invalid Workspace enrollment response.' }
    }

    # npm also installs codex.ps1, which PowerShell prefers; Python needs codex.cmd/.exe.
    $codexBin = (Get-Command codex -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1).Source
    $settings = [ordered]@{ server = $server; token = $token; codex_bin = $codexBin }
    $setupIds = @()
    if ($previous -and $previous.token -ceq $token) {
        $setupIds = @($previous.setup_ids)
        if ($previous.workspace_roots) { $settings.workspace_roots = $previous.workspace_roots }
    }
    if ($setupId) { $setupIds += $setupId }
    if ($setupIds.Count) { $settings.setup_ids = @($setupIds | Where-Object { $_ } | Select-Object -Unique) }
    $configDraft = "$config.installing"
    $settings | ConvertTo-Json | Set-Content -LiteralPath $configDraft -Encoding UTF8 -ErrorAction Stop
    $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    icacls $configDraft /inheritance:r /grant:r "*${ownerSid}:F" *> $null
    if ($LASTEXITCODE -ne 0) { Fail 'Could not restrict access to the connector configuration.' }
    Move-Item -LiteralPath $configDraft -Destination $config -Force -ErrorAction Stop
    Stop-Connector $dir $taskName
    Move-Item -LiteralPath $download -Destination $script -Force -ErrorAction Stop
    Remove-Item Env:OCTOP_CODEX_TOKEN, Env:OCTOP_CODEX_ENROLLMENT -ErrorAction SilentlyContinue
    Remove-Item $log -ErrorAction SilentlyContinue

    $argLine = "`"$script`" --config `"$config`" --log-file `"$log`""
    Say 'Registering automatic startup'
    $registered = $false
    $task = $null
    try {
        $action = New-ScheduledTaskAction -Execute $pythonw -Argument $argLine -WorkingDirectory $dir
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
            -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
        $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
        $task = Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
            -Principal $principal -Description 'Octop Bot connector' -Force -ErrorAction Stop
        Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
        $registered = $true
    } catch {
        # Task Scheduler blocked by policy: fall back to a Startup-folder shortcut.
        if ($task) { $task | Unregister-ScheduledTask -Confirm:$false -ErrorAction Stop }
        $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($startup)
        $lnk.TargetPath = $pythonw
        $lnk.Arguments = $argLine
        $lnk.WorkingDirectory = $dir
        $lnk.Save()
        $backgroundProcess = Start-Process -FilePath $pythonw -ArgumentList $argLine -WorkingDirectory $dir `
            -WindowStyle Hidden -PassThru -ErrorAction Stop
    }
    if ($registered) { Remove-Item -LiteralPath $startup -ErrorAction SilentlyContinue }

    $killPs1 = Join-Path $dir 'kill-connector.ps1'
    Set-Content -Path $killPs1 -Encoding UTF8 -Value @(
        "function Stop-Connector { ${function:Stop-Connector} }",
        "Stop-Connector `$PSScriptRoot '$taskName'"
    )
    $kill = "powershell -NoProfile -ExecutionPolicy Bypass -File `"$killPs1`""
    Set-Content -Path (Join-Path $dir 'restart.cmd') -Encoding ASCII -Value @(
        '@echo off',
        "$kill || exit /b 1",
        "schtasks /Run /TN $taskName >nul 2>&1 || start `"`" `"$pythonw`" $argLine",
        'echo Octop Codex connector restarted in the background.',
        'ping -n 4 127.0.0.1 >nul'
    )
    Set-Content -Path (Join-Path $dir 'stop.cmd') -Encoding ASCII -Value @(
        '@echo off',
        "$kill || exit /b 1",
        "schtasks /Delete /TN $taskName /F >nul 2>&1",
        "del `"$startup`" >nul 2>&1",
        'echo Octop Codex connector stopped and removed from startup.',
        'pause'
    )
    Remove-Item (Join-Path $dir 'connect.cmd') -ErrorAction SilentlyContinue

    # 5. Wait for the first connection so the user knows it worked.
    Say 'Starting the background connector...'
    $state = 'waiting'
    foreach ($i in 1..30) {
        Start-Sleep -Seconds 1
        $text = Get-Content $log -Raw -ErrorAction SilentlyContinue
        if ($text -match 'connected to ws') { $state = 'ok'; break }
        if ($text -match 'rejected|not found|Traceback' -or
            ($backgroundProcess -and $backgroundProcess.HasExited)) { $state = 'error'; break }
    }
    if ($state -eq 'waiting' -and $registered -and
        (Get-ScheduledTask -TaskName $taskName -ErrorAction Stop).State -ne 'Running') {
        $state = 'error'
    }
    if ($state -eq 'error') { Fail "Connector failed to start. See $log" }
    if ($state -eq 'ok') {
        Say 'Connected. Codex on this computer is now online and runs in the background.'
    } else {
        Say "Still connecting in the background; check the page in a moment (log: $log)."
    }
    $how = if ($registered) { 'starts automatically when you sign in to Windows' } else { 'starts from the Startup folder' }
    Say "It $how. You can close this window."
    Say "Stop: $dir\stop.cmd    Restart: $dir\restart.cmd"

    if ($Installer) { return }

    # The connector is running. Another launch may replace it while the dialog is open.
    $installLock.Dispose()

    # Confirm in a dialog; the launcher window closes once it is dismissed.
    # Chinese is \u-escaped: PowerShell 5.1 reads a BOM-less file as ANSI.
    $stopCmd = Join-Path $dir 'stop.cmd'
    $restartCmd = Join-Path $dir 'restart.cmd'
    if ((Get-UICulture).Name -like 'zh*') {
        $head = if ($state -eq 'ok') {
            'Codex \u5df2\u63a5\u5165\uff0c\u6b63\u5728\u540e\u53f0\u8fd0\u884c\uff0c\u5f00\u673a\u540e\u4f1a\u81ea\u52a8\u542f\u52a8\u3002'
        } else {
            '\u63a5\u5165\u7a0b\u5e8f\u5df2\u5728\u540e\u53f0\u542f\u52a8\uff0c\u6b63\u5728\u8fde\u63a5\uff0c\u8bf7\u7a0d\u540e\u5728\u7f51\u9875\u4e0a\u67e5\u770b\u3002'
        }
        $msg = [regex]::Unescape($head + '\n\n\u505c\u6b62\uff1a') + $stopCmd +
            [regex]::Unescape('\n\u91cd\u542f\uff1a') + $restartCmd +
            [regex]::Unescape('\n\n\u70b9\u51fb\u201c\u786e\u5b9a\u201d\u5173\u95ed\u6b64\u7a97\u53e3\uff0c\u4e0d\u5f71\u54cd\u540e\u53f0\u8fd0\u884c\u3002')
    } else {
        $head = if ($state -eq 'ok') {
            "Codex on this computer is connected and runs in the background. It $how."
        } else {
            'The connector is starting in the background; check the page in a moment.'
        }
        $msg = "$head`n`nStop: $stopCmd`nRestart: $restartCmd`n`nClick OK to close this window; the connector keeps running."
    }
    try {
        # 64 = information icon, 4096 = keep the dialog on top.
        (New-Object -ComObject WScript.Shell).Popup($msg, 0, 'Octop Codex', 64 + 4096) | Out-Null
    } catch { }
}
