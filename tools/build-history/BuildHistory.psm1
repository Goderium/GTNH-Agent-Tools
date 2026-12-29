# Build snapshots for Windows PowerShell 5.1 and PowerShell 7.
$defaultRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\archives\builds'))
$marker = '.gtnh-build.json'
$stampFormat = 'yyyyMMdd-HHmmss'
$ErrorActionPreference = 'Stop'

function Assert-RegularPath([string]$Path) {
    $here = [IO.Path]::GetFullPath($Path)
    while ($here) {
        try { $attributes = [IO.File]::GetAttributes($here) }
        catch [IO.FileNotFoundException] { $attributes = 0 }
        catch [IO.DirectoryNotFoundException] { $attributes = 0 }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked path: $here" }
        $here = [IO.Path]::GetDirectoryName($here)
    }
}

function Get-HistoryRoot([string]$Project,[string]$ArchiveRoot) {
    if ($Project -cnotmatch '\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z' -or -not (Test-HistoryLeaf $Project)) {
        throw "Invalid project name: $Project"
    }
    if (-not $ArchiveRoot) { $ArchiveRoot = $defaultRoot }
    $path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ArchiveRoot)
    $root = [IO.Path]::GetFullPath((Join-Path $path ($Project+'\by-branch')))
    Assert-RegularPath $root
    return $root
}

function Get-BranchKey([string]$Branch) {
    if ([string]::IsNullOrWhiteSpace($Branch)) { throw 'Specify the original branch name.' }
    $key = [Uri]::EscapeDataString($Branch)
    if (-not (Test-HistoryLeaf $key) -or $key -eq '.history.lock' -or $key.Length -gt 230) { throw "Unsupported branch directory name: $Branch" }
    return $key
}

function Test-HistoryLeaf([string]$Name) {
    return ($Name -and $Name -notin @('.','..',$marker) -and $Name -eq [IO.Path]::GetFileName($Name) -and
        $Name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -lt 0 -and $Name -notmatch '[. ]$' -and
        $Name -notmatch '^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)')
}

function Get-SnapshotTime([string]$Name) {
    if ($Name -notmatch '^(\d{8}-\d{6})(?:-(\d{3}))?$') { throw "Invalid snapshot name: $Name" }
    return [datetime]::ParseExact($Matches[1],$stampFormat,[cultureinfo]::InvariantCulture)
}

function Open-HistoryLock([string]$Root) {
    Assert-RegularPath $Root
    [void][IO.Directory]::CreateDirectory($Root)
    $lockPath=Join-Path $Root '.history.lock'
    Assert-RegularPath $lockPath
    $limit=[datetime]::UtcNow.AddSeconds(90)
    while ($true) {
        try { return [IO.File]::Open($lockPath,'OpenOrCreate','ReadWrite','None') }
        catch [IO.IOException] {
            if (($_.Exception.GetBaseException().HResult -band 65535) -notin @(32,33) -or [datetime]::UtcNow -ge $limit) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}

function Get-BranchDirectory([string]$Root,[string]$Branch) {
    $key=Get-BranchKey $Branch
    $p=Join-Path $Root $key
    Assert-RegularPath $p
    # Case-sensitive Git refs can otherwise collide on Windows or SMB.
    if ([IO.Directory]::Exists($p)) {
        $actual=@([IO.Directory]::EnumerateDirectories($Root) | Where-Object { [IO.Path]::GetFileName($_) -ieq $key })
        if ($actual.Count -ne 1 -or [IO.Path]::GetFileName($actual[0]) -cne $key) { throw "Branch path collision: $key" }
    }
    return $p
}

function Read-Snapshot([string]$Path,[string]$Project,[switch]$Verify) {
    Assert-RegularPath $Path
    $snapshotName=[IO.Path]::GetFileName($Path)
    [void](Get-SnapshotTime $snapshotName)
    $header=Join-Path $Path $marker
    Assert-RegularPath $header
    $data=[IO.File]::ReadAllText($header) | ConvertFrom-Json
    $key=[IO.Path]::GetFileName([IO.Path]::GetDirectoryName($Path))
    if ($data.schema -ne 1 -or $data.project -isnot [string] -or $data.project -ine $Project -or
        $data.branch -isnot [string] -or $data.snapshot -isnot [string] -or
        (Get-BranchKey $data.branch) -cne $key -or $data.snapshot -cne $snapshotName -or
        $data.files -isnot [array] -or $data.files.Count -lt 1) { throw "Invalid snapshot manifest: $header" }
    $seen=@{}
    foreach ($f in $data.files) {
        if ($f.name -isnot [string] -or -not (Test-HistoryLeaf $f.name) -or $seen.ContainsKey($f.name) -or
            $f.sha256 -isnot [string] -or $f.sha256 -notmatch '\A[0-9a-f]{64}\z' -or
            ($f.bytes -isnot [int] -and $f.bytes -isnot [long]) -or $f.bytes -lt 0) {
            throw "Invalid file record in $header"
        }
        $seen[$f.name]=$true
        if ($Verify) {
            $file=Get-Item -Force -LiteralPath (Join-Path $Path $f.name)
            if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -ne $f.bytes -or
                (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $f.sha256) { throw "Changed snapshot file: $($file.FullName)" }
        }
    }
    if ($Verify) {
        foreach ($entry in (Get-ChildItem -Force -LiteralPath $Path)) {
            if ($entry.PSIsContainer -or ($entry.Name -ne $marker -and -not $seen.ContainsKey($entry.Name))) {throw "Unmanaged content in $Path"}
        }
    }
    return $data
}

function Remove-OwnedFiles([string]$Directory,[string[]]$Names,[string]$Parent) {
    $resolved=[IO.Path]::GetFullPath($Directory)
    if ([IO.Path]::GetDirectoryName($resolved) -ine [IO.Path]::GetFullPath($Parent)) { throw "Unexpected removal scope: $resolved" }
    Assert-RegularPath $resolved
    foreach($name in $Names) {
        if ($name -ne $marker -and -not (Test-HistoryLeaf $name)) { throw "Invalid file name: $name" }
        $p=Join-Path $resolved $name
        if ([IO.File]::Exists($p)) {
            Assert-RegularPath $p
            Remove-Item -LiteralPath $p -Force -ErrorAction Stop
        }
    }
    [IO.Directory]::Delete($resolved,$false)
}

function Save-GtnhBuildSnapshot {
    [CmdletBinding()]param([Parameter(Mandatory)][string]$Project,[Parameter(Mandatory)][string]$Branch,
        [Parameter(Mandatory)][string[]]$Files,[string]$ArchiveRoot)
    $root=Get-HistoryRoot $Project $ArchiveRoot
    $lock=Open-HistoryLock $root
    try {
        $bd=Get-BranchDirectory $root $Branch
        [void][IO.Directory]::CreateDirectory($bd)
        $inputs=@{}
        foreach($p in $Files) {
            $item=Get-Item -LiteralPath $p -Force -ErrorAction Stop
            if ($item -isnot [IO.FileInfo] -or -not (Test-HistoryLeaf $item.Name) -or $inputs.ContainsKey($item.Name)) { throw "Expected uniquely named regular artifacts: $p" }
            Assert-RegularPath $item.FullName
            $inputs[$item.Name]=$item
        }
        if (-not $inputs.Count) { throw 'No artifacts selected.' }
        $stage=Join-Path $bd ('.pending-'+[guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($stage)
        try {
            $records=@(foreach($item in ($inputs.Values|Sort-Object Name)) {
                $out=Join-Path $stage $item.Name
                # Hold the source read-only from hashing through copying.
                $stream=[IO.File]::Open($item.FullName,'Open','Read','Read')
                try {
                    $sha=[Security.Cryptography.SHA256]::Create()
                    try { $hash=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
                    $length=$stream.Length; $stream.Position=0
                    $dest=[IO.File]::Open($out,'CreateNew','Write','None')
                    try { $stream.CopyTo($dest); $dest.Flush() } finally { $dest.Dispose() }
                } finally { $stream.Dispose() }
                if ((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash -ne $hash) { throw "Archive read-back mismatch: $out" }
                [ordered]@{name=$item.Name;bytes=$length;sha256=$hash}
            })
            $ts=[datetime]::Now.ToString($stampFormat,[cultureinfo]::InvariantCulture)
            $seq=0
            do {
                $name=if ($seq -eq 0) {$ts} else {'{0}-{1:D3}' -f $ts,$seq}
                $final=Join-Path $bd $name
                if (-not (Test-Path -LiteralPath $final)) { break }
                $seq++
                if ($seq -gt 999) { throw "Snapshot namespace exhausted for $ts" }
            } while ($true)
            $data=[ordered]@{schema=1;project=$Project;branch=$Branch;snapshot=$name;files=$records}
            $json=ConvertTo-Json -InputObject $data -Depth 6
            $header=Join-Path $stage $marker
            [IO.File]::WriteAllText($header,$json,(New-Object Text.UTF8Encoding($false)))
            if ([IO.File]::ReadAllText($header) -cne $json) { throw 'Archive manifest read-back mismatch.' }
            [IO.Directory]::Move($stage,$final)
            return (Get-Item -LiteralPath $final)
        } finally {
            if ([IO.Directory]::Exists($stage)) { Remove-OwnedFiles $stage (@($inputs.Keys)+@($marker)) $bd }
        }
    } finally { $lock.Dispose() }
}

function Get-GtnhBuildSnapshot {
    [CmdletBinding()]param([Parameter(Mandatory)][string]$Project,[string]$Branch,[string]$ArchiveRoot)
    $root=Get-HistoryRoot $Project $ArchiveRoot
    if (-not [IO.Directory]::Exists($root)) { return }
    if ($Branch) {
        $p=Get-BranchDirectory $root $Branch
        if (-not [IO.Directory]::Exists($p)) { return }
        $branches=@(Get-Item -LiteralPath $p)
    } else { $branches=@(Get-ChildItem -LiteralPath $root -Directory) }
    foreach($bd in $branches) {
        if ($bd.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        foreach($dir in (Get-ChildItem -LiteralPath $bd.FullName -Directory | Sort-Object Name -Descending)) {
            if ($dir.Name -notmatch '^\d{8}-\d{6}(-\d{3})?$' -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
            if ([IO.File]::Exists((Join-Path $dir.FullName $marker))) {
                [void](Read-Snapshot $dir.FullName $Project)
                $dir
            }
        }
    }
}

function Restore-GtnhBuildSnapshot {
    [CmdletBinding()]param([Parameter(Mandatory)][string]$Project,[Parameter(Mandatory)][string]$Branch,
        [Parameter(Mandatory)][string]$Snapshot,[Parameter(Mandatory)][string]$Destination,[string]$ArchiveRoot)
    [void](Get-SnapshotTime $Snapshot)
    $root=Get-HistoryRoot $Project $ArchiveRoot
    $path=Join-Path (Get-BranchDirectory $root $Branch) $Snapshot
    if (-not [IO.Directory]::Exists($path)) { throw "Unknown snapshot: $path" }
    $target=[IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination))
    Assert-RegularPath $target
    $store=[IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($root))
    if ($target -ieq $store -or $target.StartsWith($store+'\',[StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $target)) { throw "Choose a new destination outside the archive: $target" }
    $parent=[IO.Path]::GetDirectoryName($target)
    if (-not [IO.Directory]::Exists($parent)) { throw "Restore parent does not exist: $parent" }
    $lock=Open-HistoryLock $root
    try {
        $data=Read-Snapshot $path $Project -Verify
        if ($data.branch -cne $Branch) {throw "Snapshot is from a different branch: $($data.branch)"}
        $staging=Join-Path $parent ('.restore-'+[guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($staging)
        try {
            foreach($f in $data.files) {
                $out=Join-Path $staging $f.name
                [IO.File]::Copy((Join-Path $path $f.name),$out,$false)
                if ((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash -ne $f.sha256) { throw "Restored hash differs: $out" }
            }
            [IO.Directory]::Move($staging,$target)
            return (Get-Item -LiteralPath $target)
        } finally { if ([IO.Directory]::Exists($staging)) { Remove-OwnedFiles $staging @($data.files|ForEach-Object name) $parent } }
    } finally { $lock.Dispose() }
}

Export-ModuleMember -Function Save-GtnhBuildSnapshot,Get-GtnhBuildSnapshot,Restore-GtnhBuildSnapshot
