#Requires -Version 5.1
<#
.SYNOPSIS
    Whole-repository verification gate for Friend Slop Game Studio.

.DESCRIPTION
    Validates studio JSON manifests/contracts, runs the Cloudflare Workers
    Studio A2A MCP Hub test suite (if present), executes the Godot 4.7 headless
    smoke test (if godot and game/tests/smoke_test.gd exist), prints a clear
    pass/fail summary table, and exits non-zero if any check fails.

.PARAMETER Strict
    Treat skipped checks (such as missing godot binary, unmerged optional
    manifests, or absent subprojects) as hard failures for strict CI gates.
#>
[CmdletBinding()]
param(
    [switch]$Strict
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$Results = New-Object System.Collections.Generic.List[object]

function Get-RepoRelativePath {
    param([Parameter(Mandatory = $true)][string]$FullPath)

    $resolved = [System.IO.Path]::GetFullPath($FullPath)
    $rootNormalized = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
    if ($resolved.StartsWith($rootNormalized, [System.StringComparison]::OrdinalIgnoreCase)) {
        return ($resolved.Substring($rootNormalized.Length).TrimStart('\', '/') -replace '\\', '/')
    }
    return ($resolved -replace '\\', '/')
}

function Add-CheckResult {
    param(
        [Parameter(Mandatory = $true)][string]$Check,
        [Parameter(Mandatory = $true)][ValidateSet("PASS", "FAIL", "WARN (SKIP)")][string]$Status,
        [Parameter(Mandatory = $true)][long]$DurationMs,
        [Parameter(Mandatory = $true)][string]$Details
    )

    $Results.Add([PSCustomObject]@{
        Check    = $Check
        Status   = $Status
        Duration = ("{0} ms" -f $DurationMs)
        Details  = $Details
    }) | Out-Null
}

function Invoke-NativeProcess {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [int]$TimeoutSeconds = 0
    )

    $capturedLines = New-Object System.Collections.Generic.List[string]
    if ($TimeoutSeconds -gt 0) {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $FilePath
        $psi.WorkingDirectory = $WorkingDirectory
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $quotedArgs = $Arguments | ForEach-Object {
            if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
        }
        $psi.Arguments = ($quotedArgs -join ' ')

        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        $null = $proc.Start()

        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $exited = $proc.WaitForExit($TimeoutSeconds * 1000)

        if (-not $exited) {
            try { $proc.Kill() } catch { }
            $proc.WaitForExit(3000) | Out-Null
            return [PSCustomObject]@{
                ExitCode = 124
                TimedOut = $true
                Output   = @("Process timed out after $TimeoutSeconds second(s) and was terminated.")
            }
        }

        $proc.WaitForExit()
        $combined = @()
        if (-not [string]::IsNullOrEmpty($stdoutTask.Result)) {
            $combined += ($stdoutTask.Result -split "\r?\n")
        }
        if (-not [string]::IsNullOrEmpty($stderrTask.Result)) {
            $combined += ($stderrTask.Result -split "\r?\n")
        }
        foreach ($line in $combined) {
            if ($null -ne $line -and $line -ne "") {
                $capturedLines.Add($line) | Out-Null
                Write-Host ("    {0}" -f $line)
            }
        }
        return [PSCustomObject]@{
            ExitCode = [int]$proc.ExitCode
            TimedOut = $false
            Output   = $capturedLines.ToArray()
        }
    }

    $prevEap = $ErrorActionPreference
    Push-Location -LiteralPath $WorkingDirectory
    try {
        # Temporarily relax ErrorActionPreference so native stderr lines (e.g.
        # Godot engine banners) do not become terminating NativeCommandErrors
        # under Windows PowerShell 5.1 when merged via 2>&1.
        $ErrorActionPreference = "Continue"
        $global:LASTEXITCODE = 0

        & $FilePath @Arguments 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord] -and
                $_.FullyQualifiedErrorId -notlike "NativeCommandError*") {
                throw $_
            }
            $line = $_.ToString()
            $capturedLines.Add($line) | Out-Null
            Write-Host ("    {0}" -f $line)
        }

        $exitCode = 0
        if ($null -ne $LASTEXITCODE) {
            $exitCode = [int]$LASTEXITCODE
        }

        return [PSCustomObject]@{
            ExitCode = $exitCode
            TimedOut = $false
            Output   = $capturedLines.ToArray()
        }
    }
    finally {
        $ErrorActionPreference = $prevEap
        Pop-Location
    }
}

function Resolve-GodotExecutable {
    if (-not [string]::IsNullOrWhiteSpace($env:GODOT_BIN)) {
        if (Test-Path -LiteralPath $env:GODOT_BIN -PathType Leaf) {
            return (Resolve-Path -LiteralPath $env:GODOT_BIN).Path
        }
        $envCmd = Get-Command -Name $env:GODOT_BIN -ErrorAction SilentlyContinue
        if ($null -ne $envCmd) {
            return $envCmd.Source
        }
        Write-Host ("  [WARN] GODOT_BIN is set to '{0}' but was not found." -f $env:GODOT_BIN) -ForegroundColor Yellow
    }

    $pathCmd = Get-Command -Name "godot" -ErrorAction SilentlyContinue
    if ($null -ne $pathCmd) {
        return $pathCmd.Source
    }

    return $null
}

Write-Host ""
Write-Host "==============================================================================" -ForegroundColor Cyan
Write-Host "Friend Slop Game Studio - Repository Verification" -ForegroundColor Cyan
Write-Host ("Root: {0}" -f $RepoRoot) -ForegroundColor DarkCyan
Write-Host "==============================================================================" -ForegroundColor Cyan

# ==============================================================================
# Check 1: Validate all JSON files under studio/
#          (roster.json, comms/channels.json, contracts/*.json, and any others)
# ==============================================================================
Write-Host ""
Write-Host "[1/3] Validating studio/ JSON manifests and contracts..." -ForegroundColor Cyan
$sw1 = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $studioDir = Join-Path $RepoRoot "studio"
    if (-not (Test-Path -LiteralPath $studioDir -PathType Container)) {
        $sw1.Stop()
        Write-Host "  [FAIL] Missing studio/ directory." -ForegroundColor Red
        Add-CheckResult -Check "1. Studio JSON Configs" -Status "FAIL" -DurationMs $sw1.ElapsedMilliseconds -Details "Missing studio/ directory"
    }
    else {
        $rosterPath = Join-Path $studioDir "roster.json"
        $channelsPath = Join-Path (Join-Path $studioDir "comms") "channels.json"
        $contractsDir = Join-Path $studioDir "contracts"

        $missingRequired = New-Object System.Collections.Generic.List[string]
        $missingOptional = New-Object System.Collections.Generic.List[string]

        if (-not (Test-Path -LiteralPath $rosterPath -PathType Leaf)) {
            $missingRequired.Add("studio/roster.json") | Out-Null
        }
        if (-not (Test-Path -LiteralPath $channelsPath -PathType Leaf)) {
            $missingOptional.Add("studio/comms/channels.json") | Out-Null
        }
        $contractFiles = @()
        if (Test-Path -LiteralPath $contractsDir -PathType Container) {
            $contractFiles = @(Get-ChildItem -LiteralPath $contractsDir -Filter "*.json" -File)
        }
        if ($contractFiles.Count -eq 0) {
            $missingOptional.Add("studio/contracts/*.json") | Out-Null
        }

        $jsonFiles = @(Get-ChildItem -LiteralPath $studioDir -Filter "*.json" -File -Recurse | Sort-Object FullName)
        $invalidFiles = New-Object System.Collections.Generic.List[string]
        $nodeForJson = Get-Command -Name "node" -ErrorAction SilentlyContinue

        foreach ($file in $jsonFiles) {
            $relPath = Get-RepoRelativePath -FullPath $file.FullName
            try {
                $rawJson = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8
                if ([string]::IsNullOrWhiteSpace($rawJson)) {
                    throw "JSON file is empty."
                }
                if ($null -ne $nodeForJson) {
                    $jsonCheck = & $nodeForJson.Source -e "const fs=require('node:fs'); const v=JSON.parse(fs.readFileSync(process.argv[1],'utf8')); if(v===null) process.exit(2);" $file.FullName 2>&1
                    if ($LASTEXITCODE -ne 0) {
                        throw ($jsonCheck -join ' ')
                    }
                }
                else {
                    $parsed = $rawJson | ConvertFrom-Json
                    if ($null -eq $parsed) {
                        throw "JSON parsed to null."
                    }
                }
                Write-Host ("  [OK]   {0}" -f $relPath) -ForegroundColor Green
            }
            catch {
                $errMsg = $_.Exception.Message -replace '[\r\n]+', ' '
                Write-Host ("  [FAIL] {0}: {1}" -f $relPath, $errMsg) -ForegroundColor Red
                $invalidFiles.Add($relPath) | Out-Null
            }
        }

        foreach ($opt in $missingOptional) {
            if ($Strict) {
                Write-Host ("  [FAIL] Missing expected manifest (-Strict): {0}" -f $opt) -ForegroundColor Red
                $missingRequired.Add($opt) | Out-Null
            }
            else {
                Write-Host ("  [WARN] Optional/pending manifest not found yet: {0}" -f $opt) -ForegroundColor Yellow
            }
        }

        $sw1.Stop()
        if ($invalidFiles.Count -gt 0) {
            $detail = ("Invalid JSON ({0}): {1}" -f $invalidFiles.Count, ($invalidFiles -join ", "))
            Add-CheckResult -Check "1. Studio JSON Configs" -Status "FAIL" -DurationMs $sw1.ElapsedMilliseconds -Details $detail
        }
        elseif ($missingRequired.Count -gt 0) {
            $detail = ("Missing required ({0}): {1}" -f $missingRequired.Count, ($missingRequired -join ", "))
            Add-CheckResult -Check "1. Studio JSON Configs" -Status "FAIL" -DurationMs $sw1.ElapsedMilliseconds -Details $detail
        }
        elseif ($jsonFiles.Count -eq 0) {
            Add-CheckResult -Check "1. Studio JSON Configs" -Status "FAIL" -DurationMs $sw1.ElapsedMilliseconds -Details "No JSON files found under studio/"
        }
        else {
            $detail = ("{0} JSON file(s) valid" -f $jsonFiles.Count)
            if ($missingOptional.Count -gt 0) {
                $detail = ("{0} valid ({1} pending)" -f $jsonFiles.Count, ($missingOptional -join ", "))
            }
            Add-CheckResult -Check "1. Studio JSON Configs" -Status "PASS" -DurationMs $sw1.ElapsedMilliseconds -Details $detail
        }
    }
}
catch {
    $sw1.Stop()
    $errText = $_.Exception.Message -replace '[\r\n]+', ' '
    Write-Host ("  [FAIL] Unexpected error validating studio/ JSON: {0}" -f $errText) -ForegroundColor Red
    Add-CheckResult -Check "1. Studio JSON Configs" -Status "FAIL" -DurationMs $sw1.ElapsedMilliseconds -Details $errText
}

# ==============================================================================
# Check 2: Run Studio A2A Hub test suite
#          (node --test tests/hub.test.js inside tools/studio-a2a-hub if present)
# ==============================================================================
Write-Host ""
Write-Host "[2/3] Checking Studio A2A MCP Hub test suite..." -ForegroundColor Cyan
$sw2 = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $hubDir = Join-Path (Join-Path $RepoRoot "tools") "studio-a2a-hub"
    $hubTestsDir = Join-Path $hubDir "tests"
    $hubTestFiles = @()
    if (Test-Path -LiteralPath $hubTestsDir -PathType Container) {
        $hubTestFiles = @(Get-ChildItem -LiteralPath $hubTestsDir -Filter "*.test.js" -File | Sort-Object Name)
    }

    if ($hubTestFiles.Count -eq 0) {
        $sw2.Stop()
        $skipMsg = "tools/studio-a2a-hub/tests/*.test.js not present"
        if ($Strict) {
            Write-Host ("  [FAIL] {0} (-Strict)." -f $skipMsg) -ForegroundColor Red
            Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "FAIL" -DurationMs $sw2.ElapsedMilliseconds -Details $skipMsg
        }
        else {
            Write-Host ("  [WARN] {0}; skipping A2A Hub tests." -f $skipMsg) -ForegroundColor Yellow
            Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "WARN (SKIP)" -DurationMs $sw2.ElapsedMilliseconds -Details $skipMsg
        }
    }
    else {
        $nodeCmd = Get-Command -Name "node" -ErrorAction SilentlyContinue
        if ($null -eq $nodeCmd) {
            $sw2.Stop()
            $noNodeMsg = "Node.js ('node') not found on PATH"
            Write-Host ("  [FAIL] {0}; cannot run A2A Hub tests." -f $noNodeMsg) -ForegroundColor Red
            Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "FAIL" -DurationMs $sw2.ElapsedMilliseconds -Details $noNodeMsg
        }
        else {
            $relTests = @($hubTestFiles | ForEach-Object { "tests/" + $_.Name })
            Write-Host ("  Running: node --test {0} (in tools/studio-a2a-hub)" -f ($relTests -join " ")) -ForegroundColor Gray
            $hubRun = Invoke-NativeProcess -FilePath $nodeCmd.Source -Arguments (@("--test") + $relTests) -WorkingDirectory $hubDir -TimeoutSeconds 60
            $sw2.Stop()

            if ($hubRun.TimedOut) {
                Write-Host "  [FAIL] Studio A2A Hub tests timed out." -ForegroundColor Red
                Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "FAIL" -DurationMs $sw2.ElapsedMilliseconds -Details "node --test timed out after 60s"
            }
            elseif ($hubRun.ExitCode -eq 0) {
                Write-Host "  [OK]   Studio A2A Hub tests passed." -ForegroundColor Green
                Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "PASS" -DurationMs $sw2.ElapsedMilliseconds -Details ("node --test ({0} file(s)) passed" -f $relTests.Count)
            }
            else {
                $failMsg = ("node --test failed (exit code {0})" -f $hubRun.ExitCode)
                Write-Host ("  [FAIL] {0}" -f $failMsg) -ForegroundColor Red
                Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "FAIL" -DurationMs $sw2.ElapsedMilliseconds -Details $failMsg
            }
        }
    }
}
catch {
    $sw2.Stop()
    $errText = $_.Exception.Message -replace '[\r\n]+', ' '
    Write-Host ("  [FAIL] Unexpected error running A2A Hub tests: {0}" -f $errText) -ForegroundColor Red
    Add-CheckResult -Check "2. Studio A2A Hub Tests" -Status "FAIL" -DurationMs $sw2.ElapsedMilliseconds -Details $errText
}

# ==============================================================================
# Check 3: Run Godot 4.7 headless smoke test
#          (godot --headless --path game --script res://tests/smoke_test.gd
#           if godot and game/tests/smoke_test.gd exist)
# ==============================================================================
Write-Host ""
Write-Host "[3/3] Checking Godot 4.7 headless smoke test..." -ForegroundColor Cyan
$sw3 = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $godotExe = Resolve-GodotExecutable
    $smokeScript = Join-Path (Join-Path (Join-Path $RepoRoot "game") "tests") "smoke_test.gd"
    $hasSmokeScript = Test-Path -LiteralPath $smokeScript -PathType Leaf

    if (($null -eq $godotExe) -or (-not $hasSmokeScript)) {
        $reasons = New-Object System.Collections.Generic.List[string]
        if ($null -eq $godotExe) {
            $reasons.Add("godot executable not found on PATH/GODOT_BIN") | Out-Null
        }
        if (-not $hasSmokeScript) {
            $reasons.Add("game/tests/smoke_test.gd not present") | Out-Null
        }
        $reasonText = $reasons -join "; "
        $sw3.Stop()

        if ($Strict) {
            Write-Host ("  [FAIL] Cannot run Godot smoke test (-Strict): {0}" -f $reasonText) -ForegroundColor Red
            Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "FAIL" -DurationMs $sw3.ElapsedMilliseconds -Details $reasonText
        }
        else {
            Write-Host ("  [WARN] Skipping Godot headless smoke test: {0}" -f $reasonText) -ForegroundColor Yellow
            Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "WARN (SKIP)" -DurationMs $sw3.ElapsedMilliseconds -Details $reasonText
        }
    }
    else {
        # 3a. Verify Godot version is 4.7.2 or a later 4.7.x patch (never 4.8+ or 4.6)
        $verRun = Invoke-NativeProcess -FilePath $godotExe -Arguments @("--version") -WorkingDirectory $RepoRoot -TimeoutSeconds 15
        $verLine = ($verRun.Output | Select-Object -First 1)
        $versionOk = $false
        if ($verRun.ExitCode -eq 0 -and $verLine -match '^4\.7\.(\d+)') {
            if ([int]$Matches[1] -ge 2) {
                $versionOk = $true
            }
        }
        if (-not $versionOk) {
            $sw3.Stop()
            $verDetail = ("Unsupported Godot version '{0}' (requires 4.7.2 or later 4.7.x patch)" -f $verLine)
            Write-Host ("  [FAIL] {0}" -f $verDetail) -ForegroundColor Red
            Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "FAIL" -DurationMs $sw3.ElapsedMilliseconds -Details $verDetail
        }
        else {
            # 3b. Ensure fresh clones build .godot/ class cache before running smoke_test.gd
            $godotCacheDir = Join-Path (Join-Path $RepoRoot "game") ".godot"
            $importFailed = $false
            $importDetail = ""
            if (-not (Test-Path -LiteralPath $godotCacheDir -PathType Container)) {
                Write-Host ("  Running: {0} --headless --path game --import" -f $godotExe) -ForegroundColor Gray
                $importRun = Invoke-NativeProcess -FilePath $godotExe -Arguments @("--headless", "--path", "game", "--import") -WorkingDirectory $RepoRoot -TimeoutSeconds 60
                if ($importRun.TimedOut) {
                    $importFailed = $true
                    $importDetail = "Godot --import timed out after 60s"
                }
                elseif ($importRun.ExitCode -ne 0) {
                    $importFailed = $true
                    $importDetail = ("Godot --import failed (exit code {0})" -f $importRun.ExitCode)
                }
            }

            if ($importFailed) {
                $sw3.Stop()
                Write-Host ("  [FAIL] {0}" -f $importDetail) -ForegroundColor Red
                Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "FAIL" -DurationMs $sw3.ElapsedMilliseconds -Details $importDetail
            }
            else {
                Write-Host ("  Running: {0} --headless --path game --script res://tests/smoke_test.gd" -f $godotExe) -ForegroundColor Gray
                $godotArgs = @("--headless", "--path", "game", "--script", "res://tests/smoke_test.gd")
                $godotRun = Invoke-NativeProcess -FilePath $godotExe -Arguments $godotArgs -WorkingDirectory $RepoRoot -TimeoutSeconds 60
                $sw3.Stop()

                $matchedErrorLine = $null
                foreach ($line in $godotRun.Output) {
                    if ($line -match '^\s*SCRIPT ERROR:' -or $line -match '^\s*ERROR:\s*(Failed loading resource|Failed to load|Cannot open file)') {
                        $matchedErrorLine = $line.Trim()
                        break
                    }
                }

                if ($godotRun.TimedOut) {
                    $failDetail = "Godot smoke test timed out after 60s (possible missing quit() or hang)"
                    Write-Host ("  [FAIL] {0}" -f $failDetail) -ForegroundColor Red
                    Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "FAIL" -DurationMs $sw3.ElapsedMilliseconds -Details $failDetail
                }
                elseif (($godotRun.ExitCode -ne 0) -or ($null -ne $matchedErrorLine)) {
                    $codeDisplay = $godotRun.ExitCode
                    $failDetail = ("Godot smoke test failed (exit code {0})" -f $codeDisplay)
                    if ($null -ne $matchedErrorLine) {
                        $shortErr = if ($matchedErrorLine.Length -gt 110) { $matchedErrorLine.Substring(0, 107) + "..." } else { $matchedErrorLine }
                        $failDetail = ("Godot error (exit {0}): {1}" -f $codeDisplay, $shortErr)
                    }
                    Write-Host ("  [WARN] Godot 4.7 smoke test detected an engine/script failure (exit code {0})!" -f $codeDisplay) -ForegroundColor Yellow
                    Write-Host ("  [FAIL] {0}" -f $failDetail) -ForegroundColor Red
                    Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "FAIL" -DurationMs $sw3.ElapsedMilliseconds -Details $failDetail
                }
                else {
                    Write-Host "  [OK]   Godot 4.7 headless smoke test passed." -ForegroundColor Green
                    Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "PASS" -DurationMs $sw3.ElapsedMilliseconds -Details ("Godot {0} smoke_test.gd exited 0" -f (($verLine.Split('.')[0..2]) -join '.'))
                }
            }
        }
    }
}
catch {
    $sw3.Stop()
    $errText = $_.Exception.Message -replace '[\r\n]+', ' '
    Write-Host "  [WARN] Godot headless verification threw an exception." -ForegroundColor Yellow
    Write-Host ("  [FAIL] {0}" -f $errText) -ForegroundColor Red
    Add-CheckResult -Check "3. Godot 4.7 Smoke Test" -Status "FAIL" -DurationMs $sw3.ElapsedMilliseconds -Details $errText
}

# ==============================================================================
# Summary Table & Exit Code
# ==============================================================================
$checkWidth = "Check".Length
$statusWidth = "Status".Length
$durationWidth = "Duration".Length
$detailsWidth = "Details".Length

foreach ($row in $Results) {
    if ($row.Check.Length -gt $checkWidth) { $checkWidth = $row.Check.Length }
    if ($row.Status.Length -gt $statusWidth) { $statusWidth = $row.Status.Length }
    if ($row.Duration.Length -gt $durationWidth) { $durationWidth = $row.Duration.Length }
    if ($row.Details.Length -gt $detailsWidth) { $detailsWidth = $row.Details.Length }
}

$separator = ("-{0}-+-{1}-+-{2}-+-{3}-" -f ("-" * $checkWidth), ("-" * $statusWidth), ("-" * $durationWidth), ("-" * $detailsWidth))
$banner = "=" * $separator.Length

Write-Host ""
Write-Host $banner -ForegroundColor Cyan
Write-Host "Friend Slop Studio Verification Summary" -ForegroundColor Cyan
Write-Host $banner -ForegroundColor Cyan
Write-Host (" {0} | {1} | {2} | {3} " -f `
    "Check".PadRight($checkWidth), `
    "Status".PadRight($statusWidth), `
    "Duration".PadLeft($durationWidth), `
    "Details".PadRight($detailsWidth))
Write-Host $separator

$failCount = 0
$skipCount = 0
foreach ($row in $Results) {
    $lineText = (" {0} | {1} | {2} | {3} " -f `
        $row.Check.PadRight($checkWidth), `
        $row.Status.PadRight($statusWidth), `
        $row.Duration.PadLeft($durationWidth), `
        $row.Details.PadRight($detailsWidth))

    if ($row.Status -eq "FAIL") {
        $failCount++
        Write-Host $lineText -ForegroundColor Red
    }
    elseif ($row.Status -eq "WARN (SKIP)") {
        $skipCount++
        Write-Host $lineText -ForegroundColor Yellow
    }
    else {
        Write-Host $lineText -ForegroundColor Green
    }
}

Write-Host $banner -ForegroundColor Cyan

if ($failCount -gt 0) {
    Write-Host ("OVERALL RESULT: FAIL ({0} check(s) failed)" -f $failCount) -ForegroundColor Red
    exit 1
}
elseif ($skipCount -gt 0) {
    Write-Host ("OVERALL RESULT: PASS (INCOMPLETE - {0} optional check(s) skipped; use -Strict for CI/PRs)" -f $skipCount) -ForegroundColor Yellow
    exit 0
}
else {
    Write-Host "OVERALL RESULT: PASS (all checks succeeded)" -ForegroundColor Green
    exit 0
}
