param(
    [ValidateSet('Publish', 'Scan', 'Sample')]
    [string] $Mode = 'Publish',
    [string] $Date
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$job = Join-Path $repo '.production-job'
$log = Join-Path $job 'daily.log'
$node = 'C:\Program Files\nodejs\node.exe'
$mutex = [Threading.Mutex]::new($false, 'Local\ArticulatedAssetsDailyProduction')

try {
    try { $acquired = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { exit 0 }

    $passwords = @{}
    foreach ($category in @('code', 'high')) {
        $secure = Get-Content -LiteralPath (Join-Path $job "$category.dpapi") | ConvertTo-SecureString
        $passwords[$category] = [Net.NetworkCredential]::new('', $secure).Password
    }
    $arguments = @(Join-Path $PSScriptRoot 'daily-production.mjs')
    if ($Mode -ne 'Publish') {
        $arguments += '--' + $Mode.ToLowerInvariant()
        if ($Date) { $arguments += $Date }
    }
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $gitDirectory = Join-Path $env:ProgramFiles 'Git\cmd'
    $env:Path = "$gitDirectory;$env:Path"
    Push-Location -LiteralPath $repo
    try {
        $ErrorActionPreference = 'Continue'
        $stamp = Get-Date -Format o
        Add-Content -LiteralPath $log -Encoding UTF8 -Value "$stamp $Mode"
        $passwords | ConvertTo-Json -Compress | & $node @arguments 2>&1 | ForEach-Object {
            $_.ToString() | Tee-Object -FilePath $log -Append
        }
        exit $LASTEXITCODE
    } finally {
        Pop-Location
    }
} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
