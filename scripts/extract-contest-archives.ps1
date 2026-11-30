<#
.SYNOPSIS
Extracts downloaded contest archives into a parallel `extracted/` tree.

.DESCRIPTION
Finds .zip, .tar, .tar.gz/.tgz, .tar.bz2, and .tar.xz files below -Root and
unpacks each into a directory that mirrors its original relative path. A
`.extracted` marker records the source size so reruns skip completed archives.
Use -SourceFilter to extract only selected sources, e.g. nordic-ncpc, gcpc.
#>
[CmdletBinding()]
param(
    [string]$Root = '',
    [string[]]$SourceFilter = @(),
    [double]$MaxArchiveMb = 4096
)

$ErrorActionPreference = 'Stop'
if (-not $Root) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $Root = Join-Path $scriptDir '..\examples\contest-archives'
}
$Root = (Resolve-Path -LiteralPath $Root).Path
$extractRoot = Join-Path $Root 'extracted'
New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null

$archives = Get-ChildItem -LiteralPath $Root -Recurse -File |
    Where-Object { $_.FullName -notmatch '[\\/]extracted[\\/]' } |
    Where-Object { $_.Name -match '(?i)\.(zip|tar|tar\.gz|tgz|tar\.bz2|tar\.xz)$' } |
    Where-Object { $_.Length -le $MaxArchiveMb * 1MB }

if ($SourceFilter.Count) {
    $archives = $archives | Where-Object {
        $relative = $_.FullName.Substring($Root.Length).TrimStart('\', '/')
        $first = ($relative -split '[\\/]')[0]
        $SourceFilter -contains $first
    }
}

$stats = [pscustomobject]@{ extracted = 0; cached = 0; failed = 0; bytes = 0L }
foreach ($archive in $archives) {
    $relativeDir = $archive.Directory.FullName.Substring($Root.Length).TrimStart('\', '/')
    $baseName = $archive.Name -replace '(?i)\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar|zip)$', ''
    $target = Join-Path $extractRoot (Join-Path $relativeDir $baseName)
    $marker = Join-Path $target '.extracted'
    if ((Test-Path -LiteralPath $marker) -and ((Get-Content -Raw $marker).Trim() -eq "$($archive.Length)")) {
        $stats.cached++
        continue
    }

    New-Item -ItemType Directory -Force -Path $target | Out-Null
    Write-Host "extract  $($archive.FullName.Substring($Root.Length).TrimStart('\', '/'))"
    & tar.exe -xf $archive.FullName -C $target
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "tar failed ($LASTEXITCODE) for $($archive.FullName)"
        $stats.failed++
        continue
    }
    "$($archive.Length)" | Set-Content -LiteralPath $marker -Encoding ASCII
    $stats.extracted++
    $stats.bytes += $archive.Length
}

Write-Host "Done: $($stats.extracted) extracted, $($stats.cached) cached, $($stats.failed) failed, $([math]::Round($stats.bytes / 1MB, 1)) MB - $extractRoot"
