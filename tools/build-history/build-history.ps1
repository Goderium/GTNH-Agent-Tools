<#
.SYNOPSIS
Saves, lists or restores build snapshots.
.EXAMPLE
.\build-history.ps1 Save example -Branch main -Files .\build\example.jar
.EXAMPLE
.\build-history.ps1 List example -Branch main
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position=0)]
    [ValidateSet('Save', 'List', 'Restore')][string]$Action,
    [Parameter(Mandatory, Position=1)][string]$Project,
    [string]$Branch,
    [string[]]$Files,
    [string]$Snapshot,
    [string]$Destination,
    [string]$ArchiveRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$actionOptions = @{
    Save = @('Branch','Files')
    List = @('Branch')
    Restore = @('Branch','Snapshot','Destination')
}
foreach ($key in @('Branch','Files','Snapshot','Destination')) {
    if ($PSBoundParameters.ContainsKey($key) -and $actionOptions[$Action] -notcontains $key) {
        throw "-$key is not an option for $Action."
    }
}
foreach ($key in @('Branch','ArchiveRoot','Destination')) {
    if ($PSBoundParameters.ContainsKey($key) -and [string]::IsNullOrWhiteSpace($PSBoundParameters[$key])) {
        throw "$key must not be empty."
    }
}

Import-Module (Join-Path $PSScriptRoot 'BuildHistory.psm1') -ErrorAction Stop
$common = @{ Project = $Project }
if ($ArchiveRoot) { $common.ArchiveRoot = $ArchiveRoot }
if ($Branch) { $common.Branch = $Branch }
switch ($Action) {
    'Save' {
        if (-not $Branch -or -not $Files) { throw 'Save requires -Branch and -Files.' }
        Save-GtnhBuildSnapshot @common -Files $Files
    }
    'List' {
        Get-GtnhBuildSnapshot @common
    }
    'Restore' {
        if (-not $Branch -or -not $Snapshot -or -not $Destination) { throw 'Restore requires -Branch, -Snapshot and -Destination.' }
        Restore-GtnhBuildSnapshot @common -Snapshot $Snapshot -Destination $Destination
    }
}
