# PreToolUse guard for new files in supabase/migrations.
# The whole system is ordered by the numeric prefix, and a duplicate or skipped number
# silently changes the order in which the schema is rebuilt. Catch it at write time.
# Contract: exit 2 + stderr blocks the tool call. Any internal failure exits 0.

$ErrorActionPreference = 'Stop'
try {
    $raw = [Console]::In.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }
    $payload = $raw | ConvertFrom-Json

    $path = [string]$payload.tool_input.file_path
    if ([string]::IsNullOrWhiteSpace($path)) { exit 0 }
    if ($path -notmatch '(?i)supabase[\\/]migrations[\\/].+\.sql$') { exit 0 }

    # Editing an existing migration is a different decision, handled by the migration skill.
    if (Test-Path -LiteralPath $path) { exit 0 }

    $dir  = [System.IO.Path]::GetDirectoryName($path)
    $name = [System.IO.Path]::GetFileName($path)

    $m = [regex]::Match($name, '^(\d{14})_[a-z0-9_]+\.sql$')
    if (-not $m.Success) {
        [Console]::Error.WriteLine(
            "BLOCKED: migration filename does not follow the convention.`n" +
            "  got:      $name`n" +
            "  expected: 00000000000064_short_snake_case_name.sql`n" +
            "  (14 digits, underscore, lowercase ascii name, .sql)")
        exit 2
    }
    $num = [int64]$m.Groups[1].Value

    $max = 0
    Get-ChildItem -LiteralPath $dir -Filter '*.sql' -ErrorAction SilentlyContinue | ForEach-Object {
        $mm = [regex]::Match($_.Name, '^(\d{14})_')
        if ($mm.Success) {
            $n = [int64]$mm.Groups[1].Value
            if ($n -gt $max) { $max = $n }
        }
    }
    $expected = $max + 1

    if ($num -ne $expected) {
        $expectedName = ('{0:D14}' -f $expected)
        [Console]::Error.WriteLine(
            "BLOCKED: migration number is out of sequence.`n" +
            "  highest existing: $max`n" +
            "  you wrote:        $num`n" +
            "  expected:         $expected  (filename prefix $expectedName)`n" +
            "If you deliberately need a different number, say so to the user first.")
        exit 2
    }
    exit 0
}
catch {
    exit 0
}
