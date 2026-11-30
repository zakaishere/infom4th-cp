<#
.SYNOPSIS
Downloads GCPC problem sets, solutions, sample and data archives from the
per-year gcpc.nwerc.eu hosts into examples/contest-archives/gcpc.

.DESCRIPTION
The URLs below were discovered by probing each year host's homepage links and
the common direct-file patterns. Zero-length placeholders are ignored. Existing
files are reused when their size matches the remote Content-Length.
#>
[CmdletBinding()]
param([string]$Destination = '')

$ErrorActionPreference = 'Stop'
if (-not $Destination) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $Destination = Join-Path $scriptDir '..\examples\contest-archives\gcpc'
}

$files = @(
    @{ Year = 2010; Path = '/problemset_2010.pdf' }, @{ Year = 2010; Path = '/solution_2010.pdf' }, @{ Year = 2010; Path = '/data_2010.zip' },
    @{ Year = 2011; Path = '/problemset_2011.pdf' }, @{ Year = 2011; Path = '/solution_2011.pdf' }, @{ Year = 2011; Path = '/data_2011.zip' },
    @{ Year = 2012; Path = '/problemset_2012.pdf' }, @{ Year = 2012; Path = '/solution_2012.pdf' }, @{ Year = 2012; Path = '/data_2012.zip' }, @{ Year = 2012; Path = '/jury_2012.zip' },
    @{ Year = 2013; Path = '/problemset_2013.pdf' }, @{ Year = 2013; Path = '/solution_2013.pdf' }, @{ Year = 2013; Path = '/data_2013.zip' }, @{ Year = 2013; Path = '/sample_2013.zip' }, @{ Year = 2013; Path = '/solutions_2013.zip' },
    @{ Year = 2014; Path = '/problemset_2014.pdf' }, @{ Year = 2014; Path = '/solution_2014.pdf' },
    @{ Year = 2015; Path = '/problemset_2015.pdf' }, @{ Year = 2015; Path = '/solution_2015.pdf' }, @{ Year = 2015; Path = '/data_2015.zip' }, @{ Year = 2015; Path = '/jury_2015.zip' },
    @{ Year = 2016; Path = '/problemset_2016.pdf' }, @{ Year = 2016; Path = '/solution_2016.pdf' }, @{ Year = 2016; Path = '/data_2016.zip' },
    @{ Year = 2017; Path = '/problemset_2017.pdf' }, @{ Year = 2017; Path = '/solution_2017.pdf' }, @{ Year = 2017; Path = '/data_2017.zip' }, @{ Year = 2017; Path = '/jury_2017.zip' },
    @{ Year = 2018; Path = '/problemset_2018.pdf' }, @{ Year = 2018; Path = '/solution_2018.pdf' }, @{ Year = 2018; Path = '/data_2018.zip' }, @{ Year = 2018; Path = '/jury_2018.zip' },
    @{ Year = 2019; Path = '/problemset_2019.pdf' }, @{ Year = 2019; Path = '/solution_2019.pdf' }, @{ Year = 2019; Path = '/data_2019.zip' },
    @{ Year = 2020; Path = '/problemset_2020.pdf' }, @{ Year = 2020; Path = '/solution_2020.pdf' }, @{ Year = 2020; Path = '/data_2020.zip' },
    @{ Year = 2021; Path = '/problemset_2021.pdf' }, @{ Year = 2021; Path = '/solution_2021.pdf' }, @{ Year = 2021; Path = '/data_2021.zip' },
    @{ Year = 2022; Path = '/problemset.pdf' }, @{ Year = 2022; Path = '/solutions.pdf' }, @{ Year = 2022; Path = '/samples.zip' }, @{ Year = 2022; Path = '/gcpc2022.zip' }, @{ Year = 2022; Path = '/gcpc2022domjudge.zip' },
    @{ Year = 2023; Path = '/problemset.pdf' }, @{ Year = 2023; Path = '/solutions.pdf' }, @{ Year = 2023; Path = '/samples.zip' }, @{ Year = 2023; Path = '/problems.zip' },
    @{ Year = 2024; Path = '/problemset.pdf' }, @{ Year = 2024; Path = '/solutions.pdf' }, @{ Year = 2024; Path = '/samples.zip' }, @{ Year = 2024; Path = '/problems.zip' },
    @{ Year = 2025; Path = '/contest.pdf' }, @{ Year = 2025; Path = '/solutions.pdf' }, @{ Year = 2025; Path = '/samples.zip' }, @{ Year = 2025; Path = '/problems.zip' }
)

$tempDir = Join-Path $env:TEMP 'opencode'
New-Item -ItemType Directory -Force -Path $Destination, $tempDir | Out-Null
$headerFile = Join-Path $tempDir 'gcpc-headers.txt'
$tempDownload = Join-Path $tempDir 'gcpc-download.bin'

function Get-RemoteSize([string]$url) {
    & curl.exe -sSIL --retry 2 --connect-timeout 20 -o $headerFile $url | Out-Null
    if ($LASTEXITCODE -ne 0) { return 0L }
    $lengths = @(Get-Content -LiteralPath $headerFile -ErrorAction SilentlyContinue |
        Where-Object { $_ -match '(?i)^content-length:\s*(\d+)' } |
        ForEach-Object { [int64]$Matches[1] })
    if ($lengths.Count) { return $lengths[-1] }
    return 0L
}

$manifest = @()
foreach ($file in $files) {
    $url = "https://$($file.Year).gcpc.nwerc.eu$($file.Path)"
    $name = [System.IO.Path]::GetFileName($file.Path)
    $yearDir = Join-Path $Destination $file.Year
    New-Item -ItemType Directory -Force -Path $yearDir | Out-Null
    $target = Join-Path $yearDir $name
    $expected = Get-RemoteSize $url
    if ($expected -le 0) {
        Write-Host "skip      $($file.Year)/$name (not available or empty)"
        continue
    }

    if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -eq $expected)) {
        Write-Host "cached   $($file.Year)/$name"
    } else {
        Write-Host "download $($file.Year)/$name ($([math]::Round($expected / 1MB, 1)) MB)"
        & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $tempDownload $url
        if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE) for $url" }
        $actual = (Get-Item -LiteralPath $tempDownload).Length
        if ($actual -ne $expected) { throw "size mismatch for $url (expected $expected, got $actual)" }
        Move-Item -LiteralPath $tempDownload -Destination $target -Force
    }

    $manifest += [pscustomobject]@{
        year = $file.Year
        name = $name
        bytes = $expected
        url = $url
    }
}

$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Destination 'manifest.json') -Encoding UTF8
Write-Host "Done: $($manifest.Count) files, $([math]::Round((($manifest | Measure-Object bytes -Sum).Sum) / 1MB, 1)) MB - $Destination"
