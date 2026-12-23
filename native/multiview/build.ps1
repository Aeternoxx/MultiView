param(
    [string]$Sdk = "$env:LOCALAPPDATA\Programs\gstreamer\1.0\msvc_x86_64",
    [switch]$Run,
    [switch]$Portable
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path "$Sdk\bin\pkg-config.exe")) { throw "SDK GStreamer MSVC x64 introuvable dans $Sdk" }
$env:PATH = "$Sdk\bin;$env:PATH"
$env:PKG_CONFIG_PATH = "$Sdk\lib\pkgconfig"
foreach ($plugin in 'whepsrc','rtph265depay','h265parse','avdec_h265','avdec_h264','opusdec','appsink') {
    & "$Sdk\bin\gst-inspect-1.0.exe" $plugin | Out-Null
    if ($LASTEXITCODE) { throw "Module manquant : $plugin" }
}
cargo build --manifest-path "$PSScriptRoot\Cargo.toml" --locked --release
if ($LASTEXITCODE) {throw 'Compilation MultiView échouée'}
cargo build --manifest-path "$PSScriptRoot\..\miniobs\Cargo.toml" --locked --release
if ($LASTEXITCODE) {throw 'Compilation MiniOBS échouée'}
$bin = "$PSScriptRoot\target\release"
$workerBin = "$bin\miniobs"
New-Item -ItemType Directory -Force -Path $workerBin | Out-Null
Copy-Item "$PSScriptRoot\..\miniobs\target\release\miniobs-worker.exe" $workerBin -Force
if ($Portable) {
    $version = (Get-Content "$PSScriptRoot\Cargo.toml" | Select-String '^version = "(.+)"').Matches.Groups[1].Value
    $bundle = "$PSScriptRoot\..\..\dist\MultiView-$version-win64"
    $plugins = "$bundle\lib\gstreamer-1.0"
    $helpers = "$bundle\libexec\gstreamer-1.0"
    New-Item -ItemType Directory -Force -Path "$bundle\bin","$bundle\bin\miniobs",$plugins,$helpers | Out-Null
    Copy-Item "$bin\multiview.exe","$Sdk\bin\*.dll" "$bundle\bin" -Force
    Copy-Item "$workerBin\miniobs-worker.exe" "$bundle\bin\miniobs" -Force
    Copy-Item "$Sdk\libexec\gstreamer-1.0\gst-plugin-scanner.exe" $helpers -Force
    Copy-Item "$Sdk\share\licenses" $bundle -Recurse -Force
    Copy-Item "$PSScriptRoot\..\..\LICENSE","$PSScriptRoot\README.md" $bundle -Force
    Copy-Item "$PSScriptRoot\..\..\public\fonts\selawik\LICENSE.txt" "$bundle\licenses\selawik-LICENSE.txt" -Force
    $modules = @(
        'app','audioconvert','audioresample','autodetect','coreelements','d3d11',
        'dtls','libav','mulaw','nice','opus','playback','rtp','rtpmanager','srtp','tcp',
        'typefindfunctions','udp','videoconvertscale','videoparsersbad','volume',
        'wasapi','wasapi2','webrtc','webrtchttp'
    )
    foreach ($module in $modules) {
        Copy-Item "$Sdk\lib\gstreamer-1.0\gst$module.dll" $plugins -Force
    }
    Compress-Archive -Path "$bundle\*" -DestinationPath "$bundle.zip" -Force
}
if ($Run) { & "$bin\multiview.exe" }
