<#
.SYNOPSIS
Downloads every NCPC release asset from github.com/icpc/ncpc-web into examples/contest-archives/nordic-ncpc.
#>
[CmdletBinding()]
param([string]$Destination = '')

$ErrorActionPreference = 'Stop'
if (-not $Destination) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $Destination = Join-Path $scriptDir '..\examples\contest-archives\nordic-ncpc'
}
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$releases = curl.exe -fsSL 'https://api.github.com/repos/icpc/ncpc-web/releases?per_page=100' | ConvertFrom-Json
$manifest = @()
foreach ($release in $releases) {
    if ($release.tag_name -notmatch 'ncpc(\d{4})-data') { continue }
    $year = $Matches[1]
    $yearDir = Join-Path $Destination $year
    New-Item -ItemType Directory -Force -Path $yearDir | Out-Null
    foreach ($asset in $release.assets) {
        $target = Join-Path $yearDir $asset.name
        if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -eq $asset.size)) {
            Write-Host "cached   $year/$($asset.name)"
        } else {
            Write-Host "download $year/$($asset.name) ($([math]::Round($asset.size / 1MB, 1)) MB)"
            & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $target $asset.browser_download_url
            if ($LASTEXITCODE -ne 0) { throw "curl failed for $($asset.browser_download_url)" }
            if ((Get-Item -LiteralPath $target).Length -ne $asset.size) { throw "size mismatch for $($asset.name)" }
        }
        $manifest += [pscustomobject]@{ year = $year; name = $asset.name; bytes = $asset.size; url = $asset.browser_download_url }
    }
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Destination 'manifest.json') -Encoding UTF8
Write-Host "Done: $($manifest.Count) assets, $([math]::Round(($manifest | Measure-Object bytes -Sum).Sum / 1GB, 2)) GB"
