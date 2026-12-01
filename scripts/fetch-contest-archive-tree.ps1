<#
.SYNOPSIS
Recursively downloads problem archives served as directory indexes.

.DESCRIPTION
Given a base URL with Apache/Gatsby-style directory indexes, walks every child
directory and downloads files whose extension is in -Extensions. Existing files
with a matching size are skipped, so the script is safe to rerun. A JSON
manifest of every download is written to the destination root.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File scripts/fetch-contest-archive-tree.ps1 `
  -BaseUrl https://archive.algo.is/icpc/nwerc/ncpc/ `
  -Destination examples/contest-archives/algosis/ncpc
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$BaseUrl,
    [Parameter(Mandatory)] [string]$Destination,
    [string[]]$Extensions = @('.pdf', '.pptx', '.ppt', '.zip', '.tar.gz', '.tgz', '.tar.bz2', '.tar.xz', '.tar', '.gz', '.bz2', '.xz', '.rar', '.tex', '.txt', '.json', '.yaml', '.ini', '.c', '.cc', '.cpp', '.java', '.sh', '.dat'),
    [string[]]$ExcludeNamePatterns = @('*.in.gz', '*.out.gz', '*.wmv', '*.ps', '*.html', '*.css', '*.js', '*.png', '*.class'),
    [string[]]$ExcludeDirectories = @('Standings_files', 'scoreboard'),
    [double]$MaxFileMb = 512,
    [int]$MaxDepth = 8,
    [string]$TempDirectory = (Join-Path $env:TEMP 'opencode')
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Destination, $TempDirectory | Out-Null
$manifestPath = Join-Path $Destination 'download-manifest.json'
$manifest = New-Object 'System.Collections.Generic.List[object]'
if (Test-Path -LiteralPath $manifestPath) {
    foreach ($entry in (Get-Content -Raw $manifestPath | ConvertFrom-Json)) {
        $manifest.Add($entry)
    }
}
$indexFile = Join-Path $TempDirectory 'archive-index.html'
$stats = [pscustomobject]@{ downloaded = 0; cached = 0; skipped = 0; bytes = 0L }

function Get-Index([string]$url) {
    & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $indexFile $url
    if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE) for $url" }
    return Get-Content -Raw -LiteralPath $indexFile
}

function Get-Links([string]$html) {
    $result = @()
    foreach ($match in [regex]::Matches($html, '<a\s+href="([^"]+)"')) {
        $href = [System.Net.WebUtility]::HtmlDecode($match.Groups[1].Value)
        if ($href -eq '../' -or $href -eq '/' -or $href.StartsWith('?') -or $href.StartsWith('#')) { continue }
        if ($href -match '^[a-z]+://' -or $href.StartsWith('//')) { continue }
        $result += $href
    }
    return $result | Select-Object -Unique
}

function Get-LinkSize([string]$html, [string]$href) {
    $escaped = [regex]::Escape($href)
    $match = [regex]::Match($html, '<a\s+href="' + $escaped + '">[\s\S]*?</a>\s*([\s\S]*?)(?=<a\s+href=|</pre>|$)')
    if (-not $match.Success) { return 0L }
    $numbers = [regex]::Matches($match.Groups[1].Value, '\d{4,}', 'RightToLeft')
    if ($numbers.Count) { return [int64]$numbers[0].Value }
    return 0L
}

function Get-RelativeUrl([string]$segment) {
    # Preserve directory separators but encode spaces and other unsafe characters.
    return ($segment -split '/' | ForEach-Object { if ($_) { [uri]::EscapeDataString($_) } }) -join '/'
}

function Crawl([string]$url, [string]$localDir, [int]$depth) {
    if ($depth -gt $MaxDepth) { return }
    New-Item -ItemType Directory -Force -Path $localDir | Out-Null
    $html = Get-Index $url
    foreach ($href in Get-Links $html) {
        $isDir = $href.EndsWith('/')
        $name = $href.TrimEnd('/')
        if (-not $name) { continue }
        $childUrl = $url.TrimEnd('/') + '/' + (Get-RelativeUrl $href)
        if ($isDir) {
            $skipDir = $ExcludeDirectories | Where-Object { $name -eq $_ }
            if ($skipDir) { continue }
            Crawl $childUrl (Join-Path $localDir $name) ($depth + 1)
            continue
        }
        $skipName = $ExcludeNamePatterns | Where-Object { $name -like $_ }
        if ($skipName) { $stats.skipped++; continue }
        $lower = $name.ToLowerInvariant()
        $wanted = $Extensions | Where-Object { $lower.EndsWith($_) }
        if (-not $wanted) { $stats.skipped++; continue }
        $size = Get-LinkSize $html $href
        if ($size -gt $MaxFileMb * 1MB) {
            Write-Host "skip big   $name ($([math]::Round($size / 1MB, 1)) MB)"
            $stats.skipped++
            continue
        }
        $target = Join-Path $localDir $name
        if ((Test-Path -LiteralPath $target) -and $size -gt 0 -and ((Get-Item -LiteralPath $target).Length -eq $size)) {
            $stats.cached++
            continue
        }
        Write-Host "download  $($childUrl.Replace($BaseUrl, ''))"
        & curl.exe -fL --retry 3 --connect-timeout 20 -sS -o $target $childUrl
        if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE) for $childUrl" }
        $actual = (Get-Item -LiteralPath $target).Length
        if ($actual -lt 512) {
            $head = Get-Content -LiteralPath $target -Raw -ErrorAction SilentlyContinue
            if ($head -match '^\s*<') {
                Write-Host "skip 404  $name"
                Remove-Item -LiteralPath $target -Force
                $stats.skipped++
                continue
            }
        }
        $stats.downloaded++
        $stats.bytes += $actual
        $manifest.Add([pscustomobject]@{ url = $childUrl; file = (Resolve-Path -Relative $target); bytes = $actual })
    }
}

try {
    Crawl $BaseUrl $Destination 0
} catch {
    Write-Error "Crawl failed at line $($_.InvocationInfo.ScriptLineNumber), column $($_.InvocationInfo.OffsetInLine): $($_.Exception.Message)"
    throw
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
Write-Host "Done: $($stats.downloaded) downloaded, $($stats.cached) cached, $($stats.skipped) skipped, $([math]::Round($stats.bytes / 1MB, 1)) MB - $Destination"
