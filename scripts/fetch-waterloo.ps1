<#
.SYNOPSIS
Downloads Waterloo local contest statements, solutions, and judge data from the
migrated ICPC archive at https://icpc.student.cs.uwaterloo.ca/~acm00/.

.DESCRIPTION
The archive root is a hand-written HTML index rather than a directory listing.
This script parses that index, crawls contest/data directories, and keeps
problem HTML/PDF statements, PDF/PPT solution material, archives, and raw
.dat/.diff/.in/.out test files. Scoreboard, standings, icons, and web assets
are ignored. Downloads are cached by remote Content-Length when available.
#>
[CmdletBinding()]
param(
    [string]$Destination = '',
    [int]$MaxDepth = 8
)

$ErrorActionPreference = 'Stop'
if (-not $Destination) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $Destination = Join-Path $scriptDir '..\examples\contest-archives\waterloo'
}

$base = 'https://icpc.student.cs.uwaterloo.ca/~acm00/'
$tempDir = Join-Path $env:TEMP 'opencode'
New-Item -ItemType Directory -Force -Path $Destination, $tempDir | Out-Null
$pageFile = Join-Path $tempDir 'waterloo-page.html'
$headerFile = Join-Path $tempDir 'waterloo-headers.txt'
$tempDownload = Join-Path $tempDir 'waterloo-download.bin'

$fileExtensions = @('.html', '.pdf', '.ppt', '.pptx', '.tar.gz', '.tgz', '.tar.bz2', '.tar.xz', '.zip', '.dat', '.diff', '.in', '.out', '.tex', '.c', '.cc', '.cpp', '.java', '.sh', '.txt')
$excludedFilePatterns = @('*score*', '*standings*', '*results*', '*names*', '*icons*', '*.gif', '*.png', '*.jpg', '*.css', '*.js', '*.ps', '*.aux', '*.log', '*.dvi')
$excludedDirPatterns = @('*score*', '*standings*', '*results*', '*names*', 'icons')

$manifest = New-Object 'System.Collections.Generic.List[object]'
$seenDirs = [System.Collections.Generic.HashSet[string]]::new()
$stats = [pscustomobject]@{ downloaded = 0; cached = 0; skipped = 0; bytes = 0L }

function Test-UnderRoot([string]$url) {
    return $url.StartsWith($base, [System.StringComparison]::OrdinalIgnoreCase)
}

function Resolve-Url([string]$pageUrl, [string]$href) {
    if (-not $href -or $href.StartsWith('#') -or $href.StartsWith('?')) { return $null }
    try {
        $uri = [uri]::new([uri]$pageUrl, $href)
    } catch { return $null }
    if ($uri.Scheme -notin @('http', 'https')) { return $null }
    $url = $uri.AbsoluteUri
    if (-not (Test-UnderRoot $url)) { return $null }
    return $url
}

function Normalize-DirUrl([string]$url) {
    if ($url.EndsWith('/')) { return $url }
    return $url + '/'
}

function Get-LocalRelative([string]$url) {
    $path = ([uri]$url).AbsolutePath
    if (-not $path.StartsWith('/~acm00/')) { return $null }
    $relative = [System.Net.WebUtility]::UrlDecode($path.Substring('/~acm00/'.Length))
    $parts = @($relative -split '/' | Where-Object { $_ } | ForEach-Object {
        $invalid = [System.IO.Path]::GetInvalidFileNameChars() | Where-Object { $_.ToString() -and $_.ToString() -ne '/' }
        foreach ($ch in $invalid) { $_ = $_.Replace($ch, '_') }
        $_
    })
    if (-not $parts.Count) { return $null }
    return ($parts -join [System.IO.Path]::DirectorySeparatorChar)
}

function Get-RemoteSize([string]$url) {
    & curl.exe -sSIL --retry 2 --connect-timeout 20 -o $headerFile $url | Out-Null
    if ($LASTEXITCODE -ne 0) { return -1L }
    $lengths = @(Get-Content -LiteralPath $headerFile -ErrorAction SilentlyContinue |
        Where-Object { $_ -match '(?i)^content-length:\s*(\d+)' } |
        ForEach-Object { [int64]$Matches[1] })
    if ($lengths.Count) { return $lengths[-1] }
    return 0L
}

function Save-File([string]$url, [string]$relative) {
    $target = Join-Path $Destination $relative
    $parent = Split-Path -Parent $target
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
    $expected = Get-RemoteSize $url
    if ($expected -lt 0) {
        Write-Host "skip head  $relative"
        $stats.skipped++
        return
    }
    if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -eq $expected)) {
        $stats.cached++
        return
    }

    & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $tempDownload $url
    if ($LASTEXITCODE -ne 0) {
        Write-Host "skip 404  $relative"
        $stats.skipped++
        Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
        return
    }
    $actual = (Get-Item -LiteralPath $tempDownload).Length
    if ($expected -gt 0 -and $actual -ne $expected) {
        Write-Host "skip size $relative (expected $expected, got $actual)"
        $stats.skipped++
        Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
        return
    }
    if ($actual -lt 512) {
        $head = Get-Content -Raw -LiteralPath $tempDownload -ErrorAction SilentlyContinue
        if ($head -match '^\s*<(!|html|HTML)') {
            Write-Host "skip html $relative"
            $stats.skipped++
            Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
            return
        }
    }
    Move-Item -LiteralPath $tempDownload -Destination $target -Force
    Write-Host "download  $relative ($([math]::Round($actual / 1KB, 1)) KB)"
    $stats.downloaded++
    $stats.bytes += $actual
    $manifest.Add([pscustomobject]@{ url = $url; file = $relative; bytes = $actual })
}

function Get-PageLinks([string]$pageUrl) {
    & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $pageFile $pageUrl
    if ($LASTEXITCODE -ne 0) { return @() }
    $html = Get-Content -Raw -LiteralPath $pageFile
    $links = @()
    foreach ($match in [regex]::Matches($html, '<a\s+href=([^\s>]+)', 'IgnoreCase')) {
        $href = $match.Groups[1].Value.Trim('"', "'")
        $url = Resolve-Url $pageUrl $href
        if ($url) { $links += $url }
    }
    return $links | Select-Object -Unique
}

function Test-ExcludedName([string]$name, [string[]]$patterns) {
    foreach ($pattern in $patterns) { if ($name -like $pattern) { return $true } }
    return $false
}

function Crawl-Dir([string]$url, [int]$depth) {
    if ($depth -gt $MaxDepth) { return }
    $url = Normalize-DirUrl $url
    if (-not $seenDirs.Add($url)) { return }
    foreach ($link in Get-PageLinks $url) {
        $name = [System.IO.Path]::GetFileName(([uri]$link).AbsolutePath.TrimEnd('/'))
        if (-not $name) { continue }
        $isDir = $link.EndsWith('/') -or ([System.IO.Path]::GetExtension($name) -eq '')
        if ($isDir) {
            if (Test-ExcludedName $name $excludedDirPatterns) { continue }
            Crawl-Dir $link ($depth + 1)
            continue
        }
        if (Test-ExcludedName $name $excludedFilePatterns) { continue }
        $lower = $name.ToLowerInvariant()
        $wanted = $fileExtensions | Where-Object { $lower.EndsWith($_) }
        if (-not $wanted) { continue }
        $relative = Get-LocalRelative $link
        if ($relative) { Save-File $link $relative }
    }
}

# Root index: download direct files and crawl every contest/data directory.
foreach ($link in Get-PageLinks $base) {
    $path = ([uri]$link).AbsolutePath.TrimEnd('/')
    $name = [System.IO.Path]::GetFileName($path)
    if (-not $name) { continue }
    $isDir = $link.EndsWith('/') -or ([System.IO.Path]::GetExtension($name) -eq '')
    if ($isDir) {
        if (Test-ExcludedName $name $excludedDirPatterns) { continue }
        Crawl-Dir $link 1
        continue
    }
    if (Test-ExcludedName $name $excludedFilePatterns) { continue }
    $lower = $name.ToLowerInvariant()
    $wanted = $fileExtensions | Where-Object { $lower.EndsWith($_) }
    if (-not $wanted) { continue }
    $relative = Get-LocalRelative $link
    if ($relative) { Save-File $link $relative }
}

$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Destination 'manifest.json') -Encoding UTF8
Write-Host "Done: $($stats.downloaded) downloaded, $($stats.cached) cached, $($stats.skipped) skipped, $([math]::Round($stats.bytes / 1MB, 1)) MB - $Destination"
