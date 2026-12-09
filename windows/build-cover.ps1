param([string]$OutputFile = (Join-Path $PSScriptRoot 'PrivacyCover.exe'))

$ErrorActionPreference = 'Stop'
$compiler = @(
    (Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe')
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$compiler) { throw 'The Windows .NET Framework C# compiler is required.' }
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile)
& $compiler /nologo /target:winexe /optimize+ /codepage:65001 "/out:$output" /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'PrivacyCover.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the Windows privacy cover.' }
