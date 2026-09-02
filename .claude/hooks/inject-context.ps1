# UserPromptSubmit: puts the two facts that are most often wrong into every prompt.
#   1. git branch + how many files are uncommitted
#   2. which migrations are NOT in the live DB, from the last `npm run db:check` report
# Written in English on purpose: this text is read by Claude, and ASCII avoids any
# Windows PowerShell console-encoding problem.
# Stays silent when there is nothing worth saying, so it does not tax every prompt.
# Contract: stdout is added to Claude's context. Any internal failure exits 0 with no output.

$ErrorActionPreference = 'Stop'
try {
    $repo = 'C:\Users\1\birkat shmuel'
    $lines = @()

    # --- git ---
    try {
        $branch = (& git -C $repo rev-parse --abbrev-ref HEAD 2>$null)
        $dirty = @(& git -C $repo status --porcelain 2>$null)
        if ($branch) {
            $n = $dirty.Count
            $lines += if ($n -gt 0) { "git: branch $branch, $n uncommitted file(s)" } else { "git: branch $branch, clean" }
        }
    } catch { }

    # --- schema drift ---
    $stateFile = Join-Path $repo '.claude\db-state.json'
    if (Test-Path -LiteralPath $stateFile) {
        $state = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $checked = [datetime]$state.checkedAt
        $ageDays = [int]((Get-Date) - $checked).TotalDays
        $missing = @($state.summary.missing)

        if ($missing.Count -gt 0) {
            $ids = ($missing | ForEach-Object { $_.number }) -join ', '
            $lines += "DB DRIFT: migration(s) $ids are NOT in the live database. Do not assume a feature works end to end until they are run in the Supabase SQL editor."
        }
        if ($ageDays -ge 7) {
            $lines += "DB schema report is $ageDays days old (run: cd server; npm run db:check)."
        }
    } else {
        $lines += "No DB schema report yet. Run 'cd server; npm run db:check' before trusting any claim about what is in the live database."
    }

    if ($lines.Count -gt 0) {
        [Console]::Out.WriteLine("<project-state>")
        foreach ($l in $lines) { [Console]::Out.WriteLine($l) }
        [Console]::Out.WriteLine("</project-state>")
    }
    exit 0
}
catch {
    exit 0
}
