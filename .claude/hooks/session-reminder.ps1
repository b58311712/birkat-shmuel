# Stop hook: a short end-of-turn reminder about loose ends in this repo.
# Deliberately non-blocking (exit 0). A blocking Stop hook can trap the session in a
# loop, and none of these findings justify that.
# Contract: stdout is shown in the transcript. Any internal failure exits 0.

$ErrorActionPreference = 'Stop'
try {
    $repo = 'C:\Users\1\birkat shmuel'
    $notes = @()

    # A migration file that was written but never run is the single most common
    # loose end in this project, so it is checked first.
    try {
        $untracked = @(& git -C $repo status --porcelain 2>$null |
                       Where-Object { $_ -match 'supabase/migrations/.+\.sql' })
        if ($untracked.Count -gt 0) {
            $notes += "- $($untracked.Count) migration file(s) changed or added. Run them in the Supabase SQL editor, then: cd server; npm run db:check"
        }
    } catch { }

    $stateFile = Join-Path $repo '.claude\db-state.json'
    if (Test-Path -LiteralPath $stateFile) {
        $state = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $missing = @($state.summary.missing)
        if ($missing.Count -gt 0) {
            $ids = ($missing | ForEach-Object { $_.number }) -join ', '
            $notes += "- migration(s) $ids are still not in the live DB"
        }
    }

    # A stale footer date is only worth mentioning when there is something to ship.
    try {
        $dirty = @(& git -C $repo status --porcelain 2>$null)
        if ($dirty.Count -gt 0) {
            $versionFile = Join-Path $repo 'client\src\lib\version.js'
            if (Test-Path -LiteralPath $versionFile) {
                $m = [regex]::Match((Get-Content -LiteralPath $versionFile -Raw -Encoding UTF8), "LAST_UPDATED\s*=\s*'([^']+)'")
                if ($m.Success -and -not $m.Groups[1].Value.StartsWith((Get-Date).ToString('dd.MM.yyyy'))) {
                    $notes += "- LAST_UPDATED in client/src/lib/version.js still says $($m.Groups[1].Value); refresh it before any push"
                }
            }
        }
    } catch { }

    if ($notes.Count -gt 0) {
        [Console]::Out.WriteLine("open loose ends:")
        foreach ($n in $notes) { [Console]::Out.WriteLine($n) }
    }
    exit 0
}
catch {
    exit 0
}
