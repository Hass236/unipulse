param([switch]$Presentation)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$siteUrl = 'http://127.0.0.1:4183'
if ($Presentation) {
  $ports = (Get-NetTCPConnection -State Listen).LocalPort
  $available = 4184..4230 | Where-Object { $_ -notin $ports } | Select-Object -First 1
  if (-not $available) { throw 'No free presentation port.' }
  $env:PORT = [string]$available
  $env:UNIPULSE_DATA = Join-Path $PSScriptRoot ('private/sessions/' + [guid]::NewGuid().ToString('N'))
  $siteUrl = 'http://127.0.0.1:' + $available
} else {
  $env:PORT = '4183'
  $env:UNIPULSE_DATA = Join-Path $PSScriptRoot 'private/workspace-v2'
}
function Test-UniPulse {
  try {
    $reply = Invoke-RestMethod "$siteUrl/api/config" -TimeoutSec 2
    return ($null -ne $reply.roles.owner)
  } catch { return $false }
}
if (-not (Test-UniPulse)) {
  $nodePath = (Get-Command node).Source
  if (!(Test-Path 'node_modules/@huggingface/transformers/package.json') -or !(Test-Path 'node_modules/sip/package.json') -or !(Test-Path 'node_modules/alawmulaw/package.json')) {
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
  }
  New-Item -ItemType Directory -Force private | Out-Null
  $voiceDir=Join-Path $PSScriptRoot 'private/model-cache/Xenova/whisper-base'
  $voiceFiles=@('config.json','generation_config.json','preprocessor_config.json','tokenizer_config.json','tokenizer.json','onnx/encoder_model_quantized.onnx','onnx/decoder_model_merged_quantized.onnx')
  foreach($asset in $voiceFiles){
    $destination=Join-Path $voiceDir $asset
    if (!(Test-Path -LiteralPath $destination)){
      New-Item -ItemType Directory -Force (Split-Path -Parent $destination) | Out-Null
      $download=$destination+'.'+[guid]::NewGuid().ToString('N')+'.part'
      Invoke-WebRequest -UseBasicParsing -Uri ('https://huggingface.co/Xenova/whisper-base/resolve/64da57285918e20ea79ea5c88eed7197933abaa8/'+$asset) -OutFile $download
      Move-Item -LiteralPath $download -Destination $destination -Force
    }
  }
  $serverArgs = @('server.cjs','--showcase')
  if (-not $Presentation) { $serverArgs += '--seed' }
  New-Item -ItemType Directory -Force $env:UNIPULSE_DATA | Out-Null
  $logPath = Join-Path $env:UNIPULSE_DATA 'server.log'
  $errorPath = Join-Path $env:UNIPULSE_DATA 'error.log'
  $process = Start-Process -FilePath $nodePath -ArgumentList $serverArgs -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $logPath -RedirectStandardError $errorPath
  do {
    Start-Sleep -Seconds 1
    if ($process.HasExited) { throw (Get-Content $errorPath -Tail 4 | Out-String) }
  } until (Test-UniPulse)
}
if ($Presentation) {
  Start-Process ($siteUrl + '/?role=student')
  Start-Process ($siteUrl + '/?role=owner&section=import')
} else {
  Start-Process $siteUrl
}
