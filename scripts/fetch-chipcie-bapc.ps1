<#
.SYNOPSIS
Downloads BAPC/NKP problem sets, solution slides, and data archives from the
CHipCie archive table at https://chipcie.wisv.ch/archive/bapc/.

.DESCRIPTION
The archive index is an HTML table. For every row we keep the "description"
(problem set PDF), "co_present" (solution presentation), and "folder_zip"
(all data and solutions) links. Website, scoreboard, and photo links are
ignored. Downloads are cached by remote Content-Length when available.
#>
[CmdletBinding()]
param([string]$Destination = '')

$ErrorActionPreference = 'Stop'
if (-not $Destination) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $Destination = Join-Path $scriptDir '..\examples\contest-archives\chipcie-bapc'
}

$base = 'https://chipcie.wisv.ch'
$indexUrl = "$base/archive/bapc/"
$tempDir = Join-Path $env:TEMP 'opencode'
New-Item -ItemType Directory -Force -Path $Destination, $tempDir | Out-Null
$indexFile = Join-Path $tempDir 'bapc-index.html'
$headerFile = Join-Path $tempDir 'bapc-headers.txt'
$tempDownload = Join-Path $tempDir 'bapc-download.bin'

& curl.exe -fsSL --retry 3 --connect-timeout 20 -o $indexFile $indexUrl
if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE) for $indexUrl" }
$html = Get-Content -Raw -LiteralPath $indexFile

function Get-RemoteSize([string]$url) {
    & curl.exe -sSIL --retry 2 --connect-timeout 20 -o $headerFile $url | Out-Null
    if ($LASTEXITCODE -ne 0) { return 0L }
    $lines = Get-Content -LiteralPath $headerFile -ErrorAction SilentlyContinue
    $lengths = @($lines | Where-Object { $_ -match '(?i)^content-length:\s*(\d+)' } | ForEach-Object { [int64]$Matches[1] })
    if ($lengths.Count) { return $lengths[-1] }
    return 0L
}

$manifest = @()
foreach ($rowMatch in [regex]::Matches($html, '<tr>([\s\S]*?)</tr>')) {
    $row = $rowMatch.Groups[1].Value
    $nameMatch = [regex]::Match($row, '<strong>([^<]+)</strong>')
    if (-not $nameMatch.Success -or $nameMatch.Groups[1].Value -notmatch '(BAPC|NKP)\s+(\d{4})') { continue }
    $contest = $Matches[1]
    $year = $Matches[2]
    $yearDir = Join-Path $Destination $year
    New-Item -ItemType Directory -Force -Path $yearDir | Out-Null

    foreach ($link in [regex]::Matches($row, '<a\s+href=([^\s>]+)[^>]*>\s*<span[^>]*>([^<]+)</span>')) {
        $href = $link.Groups[1].Value.Trim('"', "'")
        $kind = $link.Groups[2].Value.Trim()
        if ($kind -notin @('description', 'co_present', 'folder_zip')) { continue }

        $url = $href
        if ($href.StartsWith('/')) { $url = $base + $href }
        elseif ($href -notmatch '^[a-z]+://') { $url = $base + '/' + $href }

        $fileName = [System.IO.Path]::GetFileName(([uri]$url).AbsolutePath)
        if (-not $fileName) { continue }
        $target = Join-Path $yearDir $fileName
        $expected = Get-RemoteSize $url

        if ((Test-Path -LiteralPath $target) -and $expected -gt 0 -and ((Get-Item -LiteralPath $target).Length -eq $expected)) {
            Write-Host "cached   $year/$fileName"
        } else {
            Write-Host "download $year/$fileName"
            & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $tempDownload $url
            if ($LASTEXITCODE -ne 0) {
                Write-Host "skip missing $year/$fileName (curl $LASTEXITCODE)"
                Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
                continue
            }
            $actual = (Get-Item -LiteralPath $tempDownload).Length
            if ($expected -gt 0 -and $actual -ne $expected) { throw "size mismatch for $url (expected $expected, got $actual)" }
            if ($actual -lt 512) {
                $head = Get-Content -Raw -LiteralPath $tempDownload -ErrorAction SilentlyContinue
                if ($head -match '^\s*<') {
                    Write-Host "skip 404  $year/$fileName"
                    continue
                }
            }
            Move-Item -LiteralPath $tempDownload -Destination $target -Force
            $actual = (Get-Item -LiteralPath $target).Length
        }

        $manifest += [pscustomobject]@{
            contest = $contest
            year = $year
            kind = $kind
            name = $fileName
            bytes = if ($expected -gt 0) { $expected } else { (Get-Item -LiteralPath $target).Length }
            url = $url
        }
    }
}

$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Destination 'manifest.json') -Encoding UTF8
Write-Host "Done: $($manifest.Count) files, $([math]::Round((($manifest | Measure-Object bytes -Sum).Sum) / 1MB, 1)) MB - $Destination"
