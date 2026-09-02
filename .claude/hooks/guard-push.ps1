# PreToolUse guard for "git push" in this repo.
# Turns two standing user rules into mechanical enforcement:
#   1. LAST_UPDATED in client/src/lib/version.js must be refreshed before every push
#      (it is shown in the admin footer, and a stale value misleads the user in production).
#   2. A push updates LIVE production on Render, so it needs a deliberate, current decision.
# Contract: exit 2 + stderr blocks the tool call. Any internal failure exits 0.

$ErrorActionPreference = 'Stop'
try {
    $raw = [Console]::In.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }
    $payload = $raw | ConvertFrom-Json

    $cmd = [string]$payload.tool_input.command
    if ([string]::IsNullOrWhiteSpace($cmd)) { exit 0 }

    # Match "git push" only where it is actually invoked: at the start of the command or
    # right after a separator. Matching it anywhere in the string also fires on a command
    # that merely quotes the words (a commit message, a grep, a test harness).
    if ($cmd -notmatch "(?im)(?:^|[;&|`n]|\(\s*)\s*(?:sudo\s+)?git\s+(?:-C\s+(?:`"[^`"]*`"|'[^']*'|\S+)\s+)?push\b") { exit 0 }
    # "git push --dry-run" changes nothing, let it through.
    if ($cmd -match '(?i)--dry-run') { exit 0 }

    $repo = 'C:\Users\1\birkat shmuel'
    $versionFile = Join-Path $repo 'client\src\lib\version.js'
    if (-not (Test-Path -LiteralPath $versionFile)) { exit 0 }

    $content = Get-Content -LiteralPath $versionFile -Raw -Encoding UTF8
    $m = [regex]::Match($content, "LAST_UPDATED\s*=\s*'([^']+)'")
    if (-not $m.Success) { exit 0 }
    $stamp = $m.Groups[1].Value

    $today = (Get-Date).ToString('dd.MM.yyyy')
    if ($stamp.StartsWith($today)) { exit 0 }

    $now = (Get-Date).ToString('dd.MM.yyyy HH:mm')
    $msg = @()
    $msg += "BLOCKED: LAST_UPDATED is stale, so this push would ship a wrong date to the live footer."
    $msg += "  client/src/lib/version.js currently says: $stamp"
    $msg += "  today is: $today"
    $msg += "Set it to '$now' (or the real current time), then push again."
    $msg += "Also confirm the user asked for this push in THIS session: pushing deploys to production on Render."
    [Console]::Error.WriteLine(($msg -join "`n"))
    exit 2
}
catch {
    exit 0
}
