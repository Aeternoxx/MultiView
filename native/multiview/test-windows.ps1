param(
    [Parameter(Mandatory)][string]$Sdk,
    [Parameter(Mandatory)][string]$MediaMtx,
    [switch]$Software
)
$ErrorActionPreference='Stop'
$env:PATH="$Sdk\bin;$env:PATH"
$env:PKG_CONFIG_PATH="$Sdk\lib\pkgconfig"
$env:MTX_RTSPADDRESS='127.0.0.1:18554'
$env:MTX_RTSPTRANSPORTS='tcp'
$env:MTX_WEBRTCADDRESS='127.0.0.1:18889'
$env:MTX_WEBRTCLOCALUDPADDRESS='127.0.0.1:18189'
$env:MTX_WEBRTCIPSFROMINTERFACES='no'
$env:MTX_WEBRTCADDITIONALHOSTS='127.0.0.1'
$env:MTX_RTMP='no'
$env:MTX_SRT='no'
$env:MTX_HLS='no'
$env:MTX_MOQ='no'
$env:MTX_UI='no'
$env:MV_COMPAT=$null
$env:MV_CPU=if($Software){'1'}else{$null}
$log=New-TemporaryFile
$children=@()
try {
    $server=Start-Process "$MediaMtx\mediamtx.exe" -WorkingDirectory $MediaMtx -ArgumentList 'mediamtx.yml' -WindowStyle Hidden -PassThru -RedirectStandardOutput $log.FullName
    $children+=$server
    function Wait-MediaEvent([string]$Pattern) {
        for ($i=0;$i -lt 100;$i++){
            if ($server.HasExited){throw "MediaMTX stopped"}
            if (Select-String -Quiet -Path $log.FullName -Pattern $Pattern){return}
            Start-Sleep -Milliseconds 200
        }
        throw "Timeout waiting for $Pattern"
    }
    Wait-MediaEvent 'WebRTC.*started'
    foreach ($codec in '265','264'){
        $format=if($codec -eq '265'){'I420_10LE'}else{'I420'}
        $pipeline="rtspclientsink name=s protocols=tcp location=rtsp://127.0.0.1:18554/h$codec videotestsrc pattern=ball is-live=true ! video/x-raw,width=640,height=360,framerate=30/1,format=$format ! x${codec}enc tune=zerolatency speed-preset=ultrafast key-int-max=30 ! h${codec}parse ! s. audiotestsrc is-live=true volume=0 ! opusenc ! s."
        $children+=Start-Process "$Sdk\bin\gst-launch-1.0.exe" -WindowStyle Hidden -PassThru -ArgumentList $pipeline
        Wait-MediaEvent "h$codec.*stream is available"
    }
    cargo test --release --locked --offline --manifest-path "$PSScriptRoot\Cargo.toml" -- --ignored --nocapture --test-threads=1
    if($LASTEXITCODE){throw "Rendering test failed"}
} finally {
    foreach ($proc in $children){if(!$proc.HasExited){$proc.Kill();$proc.WaitForExit()}}
    Remove-Item -LiteralPath $log.FullName
}
