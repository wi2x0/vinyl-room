# Rebuilds VinylRoom.exe with the C# compiler that is already part of Windows.
$fw  = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$gac = "$env:WINDIR\Microsoft.NET\assembly\GAC_MSIL"
$md  = "$env:WINDIR\System32\WinMetadata"
function Get-Facade($name) { (Get-ChildItem "$gac\$name" -Recurse -Filter "$name.dll" | Select-Object -First 1).FullName }
$refs = @(
    "$md\Windows.Foundation.winmd", "$md\Windows.Media.winmd", "$md\Windows.Storage.winmd",
    "$fw\System.Runtime.WindowsRuntime.dll",
    (Get-Facade 'System.Runtime'), (Get-Facade 'System.Threading.Tasks'), (Get-Facade 'System.Runtime.InteropServices.WindowsRuntime'),
    'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll',
    'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll'
) | ForEach-Object { "/r:$_" }
& "$fw\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ "/out:$PSScriptRoot\VinylRoom.exe" "/win32icon:$PSScriptRoot\src\icon.ico" "/resource:$PSScriptRoot\src\icon.ico,icon.ico" $refs "$PSScriptRoot\src\VinylRoom.cs"
if ($LASTEXITCODE -eq 0) { "Built $PSScriptRoot\VinylRoom.exe" }
