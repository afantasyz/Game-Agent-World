# Only the current release files listed in the manifest enter
# the import ZIP, with mod.json at the root and portable forward-slash names.
$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot)
$packs=Join-Path $root 'packs'
$dir=Join-Path $packs 'chibi-star-cabin'
$target=Join-Path $packs 'chibi-star-cabin.zip'
$temp=Join-Path $packs ('chibi-star-cabin.'+[guid]::NewGuid().ToString('N')+'.partial')
$mod=Get-Content -Raw -Encoding utf8 -LiteralPath "$dir/mod.json" | ConvertFrom-Json
$files=@('mod.json')+@($mod.skins)+@($mod.credits.target)
$zip=[IO.Compression.ZipFile]::Open($temp,[IO.Compression.ZipArchiveMode]::Create)
try {
  foreach($rel in $files){
    $src=Join-Path $dir $rel
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$src,$rel,[IO.Compression.CompressionLevel]::Optimal)
  }
} finally {
  $zip.Dispose()
}
Move-Item -LiteralPath $temp -Destination $target -Force
Get-Item -LiteralPath $target | Select-Object FullName,Length
