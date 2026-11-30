<#
.SYNOPSIS
Downloads the UKIEPC problem archive from archive.algo.is and extracts the data tarballs.

.DESCRIPTION
Raw downloads go to examples/ukiepc/archive/<year>/, extracted tarballs go to
examples/ukiepc/extracted/<year>/. Existing files are skipped, so the script is safe to rerun.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File scripts/fetch-ukiepc-archive.ps1
#>
[CmdletBinding()]
param(
    [string]$BaseUrl = 'https://archive.algo.is/icpc/nwerc/ukiepc',
    [string]$Root = '',
    [switch]$SkipExtract
)

$ErrorActionPreference = 'Stop'
if (-not $Root) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    if (-not $scriptDir) { $scriptDir = (Get-Location).Path }
    $Root = Join-Path $scriptDir '..\examples\ukiepc'
}

$files = @(
    @{ Year = '2015'; Name = 'UKIEPC 2015 Solutions Slides.pptx'; Size = 21254570 },
    @{ Year = '2015'; Name = 'UKIEPC-2015-problem-set.pdf'; Size = 13339070 },
    @{ Year = '2015'; Name = 'ukiepc-2015-data.tar.gz'; Size = 28967135 },
    @{ Year = '2016'; Name = 'UKIEPC 2016 solutions slides.pptx'; Size = 18263633 },
    @{ Year = '2016'; Name = 'ukiepc-2016.tar.gz'; Size = 12916272 },
    @{ Year = '2016'; Name = 'ukiepc-statements.pdf'; Size = 7797569 },
    @{ Year = '2017'; Name = 'UKIEPC 2017 Problems.pdf'; Size = 1561354 },
    @{ Year = '2017'; Name = 'UKIEPC 2017 Solutions.pptx'; Size = 16722817 },
    @{ Year = '2017'; Name = 'ukiepc2017problems.tar.gz'; Size = 32411608 },
    @{ Year = '2018'; Name = 'UKIEPC 2018 Problems.pdf'; Size = 2689096 },
    @{ Year = '2018'; Name = 'UKIEPC 2018 Solutions.pptx'; Size = 20010474 },
    @{ Year = '2018'; Name = 'ukiepc2018problems.tar.gz'; Size = 24277928 },
    @{ Year = '2019'; Name = 'UKIEPC 2019 Problems.pdf'; Size = 2544166 },
    @{ Year = '2019'; Name = 'UKIEPC 2019 Solutions.pptx'; Size = 13931722 },
    @{ Year = '2019'; Name = 'ukiepc2019problems.tar.gz'; Size = 73440264 },
    @{ Year = '2020'; Name = 'UKIEPC 2020 Problems.pdf'; Size = 2109605 },
    @{ Year = '2020'; Name = 'UKIEPC 2020 Solutions.pptx'; Size = 12250277 },
    @{ Year = '2020'; Name = 'ukiepc2020problems.tar.gz'; Size = 56629110 },
    @{ Year = '2021'; Name = 'UKIEPC 2021 Problems.pdf'; Size = 3855378 },
    @{ Year = '2022'; Name = 'UKIEPC 2022 Problems.pdf'; Size = 3157048 },
    @{ Year = '2022'; Name = 'UKIEPC 2022 Solutions.pptx'; Size = 2419023 }
)

$archiveRoot = Join-Path $Root 'archive'
$extractRoot = Join-Path $Root 'extracted'
New-Item -ItemType Directory -Force -Path $archiveRoot, $extractRoot | Out-Null

foreach ($f in $files) {
    $yearDir = Join-Path $archiveRoot $f.Year
    New-Item -ItemType Directory -Force -Path $yearDir | Out-Null
    $target = Join-Path $yearDir $f.Name

    if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -eq $f.Size)) {
        Write-Host "cached   $($f.Year)/$($f.Name)"
    } else {
        $url = "$BaseUrl/$($f.Year)/" + [uri]::EscapeDataString($f.Name)
        Write-Host "download $($f.Year)/$($f.Name)"
        & curl.exe -fL --retry 3 --connect-timeout 20 -sS -o $target $url
        if ($LASTEXITCODE -ne 0) { throw "curl failed ($LASTEXITCODE) for $url" }
        if ((Get-Item -LiteralPath $target).Length -ne $f.Size) {
            throw "unexpected size for $($f.Name): $((Get-Item -LiteralPath $target).Length) != $($f.Size)"
        }
    }

    if (-not $SkipExtract -and $f.Name.EndsWith('.tar.gz')) {
        $out = Join-Path $extractRoot $f.Year
        New-Item -ItemType Directory -Force -Path $out | Out-Null
        Write-Host "extract  $($f.Year)/$($f.Name)"
        # A previous run materialised the 2020 symlinks as directories; remove
        # those copies so tar can process the archive again from scratch.
        Get-ChildItem -Directory -Recurse -LiteralPath $out -Filter input_validator -ErrorAction SilentlyContinue |
            Where-Object { $_.Parent.Name -eq 'generators' } |
            ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
        $previousEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $tarErrors = & tar.exe -xzf $target -C $out 2>&1
        $tarExit = $LASTEXITCODE
        $ErrorActionPreference = $previousEap
        if ($tarExit -ne 0) {
            # Windows tar cannot create Unix symlinks. The 2020 archive contains ten
            # generators/input_validator symlinks; every other member still extracts.
            $lines = (@($tarErrors) | ForEach-Object { [string]$_ }) -join "`n" -split "`r?`n"
            $unexpected = @($lines | Where-Object { $_.Trim() -and $_ -notmatch "Can't create|Invalid argument|Directory not empty|Error exit delayed" })
            if ($unexpected.Count) { throw "tar failed ($tarExit) for $($f.Name): $($unexpected -join "`n")" }
            Write-Host "         materialising $($f.Year) symlinks as copies (Windows cannot create them)"
            foreach ($line in $lines) {
                if ($line -notmatch "^([^:]+): Can't create ") { continue }
                $linkPath = Join-Path $out ($Matches[1].Replace('/', '\'))
                $problemDir = Split-Path (Split-Path $linkPath -Parent) -Parent
                $source = Join-Path $problemDir 'input_validators\input_validator'
                if (-not (Test-Path -LiteralPath $source)) {
                    $source = Join-Path $problemDir 'input_format_validators\input_validator'
                }
                if (Test-Path -LiteralPath $source) {
                    Copy-Item -LiteralPath $source -Destination $linkPath -Recurse -Force
                }
            }
        }
    }
}

Write-Host "Done. $($files.Count) files in $archiveRoot"
