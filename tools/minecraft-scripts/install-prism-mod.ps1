[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$InstanceRoot,
    [Parameter(Mandatory)][string]$Artifact
)
$ErrorActionPreference = 'Stop'

function Get-ModId([string]$Path) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $info = $zip.GetEntry('mcmod.info')
        if (!$info -or $info.Length -gt 1MB) { return }
        $reader = [IO.StreamReader]::new($info.Open())
        try { $data = $reader.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop }
        catch { return }
        finally { $reader.Dispose() }
        if ($data.modList) { $data = $data.modList }
        foreach ($entry in $data) { if ($entry.modid) { [string]$entry.modid } }
    } finally { $zip.Dispose() }
}

function Assert-LocalPath([string]$Path) {
    if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
        throw "Linked path: $Path"
    }
}

$root = (Get-Item -LiteralPath $InstanceRoot).FullName
$jar = Get-Item -LiteralPath $Artifact
if ($jar.Extension -ine '.jar' -or $jar.BaseName -match '-(dev|sources|api|javadoc|tests|deobf)$') {
    throw 'Select a runtime mod JAR.'
}
if (!(Test-Path -LiteralPath (Join-Path $root 'instance.cfg') -PathType Leaf)) { throw 'Missing instance.cfg.' }
$dirs = @(foreach ($game in '.minecraft','minecraft') {
    $base = Join-Path $root $game
    $dir = Join-Path $base 'mods'
    if (Test-Path -LiteralPath $dir -PathType Container) {
        Assert-LocalPath $base
        Assert-LocalPath $dir
        $dir
    }
})
if ($dirs.Count -ne 1) { throw 'Expected exactly one mods directory.' }
$mods = $dirs[0]
$ids = @(Get-ModId $jar.FullName)
if ($ids.Count -ne 1 -or !$ids[0].Trim()) { throw 'Expected one mod ID in mcmod.info.' }
$old = $null
foreach ($dir in $mods,(Join-Path $mods '1.7.10')) {
    if (!(Test-Path -LiteralPath $dir -PathType Container)) { continue }
    Assert-LocalPath $dir
    foreach ($file in Get-ChildItem -LiteralPath $dir -Filter '*.jar' -File -Force) {
        Assert-LocalPath $file.FullName
        $installed = @(Get-ModId $file.FullName)
        if ($installed -contains $ids[0]) {
            if ($old -or $installed.Count -ne 1) { throw "Ambiguous installed mod: $($ids[0])" }
            $old = $file
        } elseif ($file.Name -eq $jar.Name) { throw "Filename conflict: $($file.FullName)" }
    }
}
$destination = if ($old) { $old.DirectoryName } else { $mods }
$target = Join-Path $destination $jar.Name
$hash = (Get-FileHash -LiteralPath $jar.FullName).Hash
if ($old -and (Get-FileHash -LiteralPath $old.FullName).Hash -eq $hash) {
    return [pscustomobject]@{State='Unchanged'; InstalledFile=$old.FullName; Backup=$null}
}
$action = if ($old) { "Back up and replace $($old.FullName)" } else { 'Install mod' }
if (!$PSCmdlet.ShouldProcess($target, $action)) { return }
$key = [guid]::NewGuid().ToString('N')
$stage = Join-Path $destination "$key.tmp"
$backup = $null
try {
    [IO.File]::Copy($jar.FullName, $stage)
    if ((Get-FileHash -LiteralPath $stage).Hash -ne $hash) { throw 'Copy verification failed.' }
    if ($old) {
        $archive = Join-Path $root 'mod-backups'
        [void][IO.Directory]::CreateDirectory($archive)
        Assert-LocalPath $archive
        $folder = [IO.Directory]::CreateDirectory((Join-Path $archive $key))
        $backup = Join-Path $folder.FullName $old.Name
        [IO.File]::Replace($stage, $old.FullName, $backup)
        if ($old.FullName -ine $target) {
            try { [IO.File]::Move($old.FullName, $target) }
            catch {
                [IO.File]::Replace($backup, $old.FullName, $stage)
                throw
            }
        }
    } else { [IO.File]::Move($stage, $target) }
    [pscustomobject]@{State='Installed'; InstalledFile=$target; Backup=$backup}
} finally { [IO.File]::Delete($stage) }
