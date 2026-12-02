param([ValidateSet('probe','ocr','speak')][string]$Mode, [string]$RequestPath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
    $request = if ($RequestPath) { Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
    if ($Mode -eq 'speak') {
        Add-Type -AssemblyName System.Speech
        $speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try {
            if ($request.voice) { $speaker.SelectVoice([string]$request.voice) }
            $speaker.Rate = [int]$request.rate
            if (-not $request.control_path) { $speaker.Speak([string]$request.text) }
            else {
                $command = 'playing'
                # A script prepared while comments are pending must start silently.
                do {
                    try { $next = [IO.File]::ReadAllText([string]$request.control_path); if ($next) { $command = $next } } catch {}
                    if ($command.StartsWith('paused')) {
                        [IO.File]::WriteAllText([string]$request.ack_path, $command)
                        Start-Sleep -Milliseconds 25
                    }
                } while ($command.StartsWith('paused'))
                $prompt = $speaker.SpeakAsync([string]$request.text)
                $paused = $false
                while (-not $prompt.IsCompleted) {
                    try { $next = [IO.File]::ReadAllText([string]$request.control_path); if ($next) { $command = $next } } catch {}
                    $shouldPause = $command.StartsWith('paused')
                    if ($shouldPause -and -not $paused) { $speaker.Pause(); $paused = $true }
                    elseif (-not $shouldPause -and $paused) { $speaker.Resume(); $paused = $false }
                    [IO.File]::WriteAllText([string]$request.ack_path, $command)
                    Start-Sleep -Milliseconds 25
                }
            }
        } finally { $speaker.Dispose() }
        @{ ok = $true } | ConvertTo-Json -Compress
        exit 0
    }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
    if ($Mode -eq 'probe') {
        Add-Type -AssemblyName System.Speech
        $speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try { $voices = @($speaker.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }) }
        finally { $speaker.Dispose() }
        @{ ok = $true; languages = $languages; voices = $voices } | ConvertTo-Json -Compress
        exit 0
    }
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
    function Await-Result($operation, $resultType) {
        $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and
            $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
        } | Select-Object -First 1
        $task = $method.MakeGenericMethod($resultType).Invoke($null, @($operation))
        $task.GetAwaiter().GetResult()
    }
    $capturePath = $null
    $scaledPath = $null
    $stream = $null
    $bitmap = $null
    try {
        if ($request.image) { $imagePath = [string]$request.image }
        else {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CaptureDpi {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
'@
            $null = [CaptureDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))
            Add-Type -AssemblyName System.Drawing
            $capturePath = Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid().ToString()) + '.png')
            $r = $request.region
            $capture = New-Object System.Drawing.Bitmap([int]$r[2], [int]$r[3])
            $graphics = [Drawing.Graphics]::FromImage($capture)
            try {
                $graphics.CopyFromScreen([int]$r[0], [int]$r[1], 0, 0, $capture.Size)
                $capture.Save($capturePath, [Drawing.Imaging.ImageFormat]::Png)
            } finally { $graphics.Dispose(); $capture.Dispose() }
            $imagePath = $capturePath
        }
        # Live chat is commonly only 12px high. Enlarge before OCR so that the
        # nickname, colon and question survive recognition. Also used by fixtures.
        Add-Type -AssemblyName System.Drawing
        $source = [Drawing.Bitmap]::FromFile($imagePath)
        try {
            $crop = if ($request.image_region) { $request.image_region } else { @(0, 0, $source.Width, $source.Height) }
            $factor = [Math]::Min(2.0, 2500.0 / [Math]::Max([int]$crop[2], [int]$crop[3]))
            $scaled = New-Object Drawing.Bitmap([int]([int]$crop[2] * $factor), [int]([int]$crop[3] * $factor))
            $draw = [Drawing.Graphics]::FromImage($scaled)
            try {
                $draw.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $destination = New-Object Drawing.Rectangle(0, 0, $scaled.Width, $scaled.Height)
                $draw.DrawImage($source, $destination, [int]$crop[0], [int]$crop[1], [int]$crop[2], [int]$crop[3], [Drawing.GraphicsUnit]::Pixel)
                $scaledPath = Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid().ToString()) + '.png')
                $scaled.Save($scaledPath, [Drawing.Imaging.ImageFormat]::Png)
            } finally { $draw.Dispose(); $scaled.Dispose() }
        } finally { $source.Dispose() }
        $imagePath = $scaledPath
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language([string]$request.language)))
        if (-not $engine) { throw 'OCR language unavailable. Install the Chinese OCR language component in Windows Settings.' }
        $file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
        $stream = Await-Result ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        @{ ok = $true; lines = @($result.Lines | ForEach-Object { $_.Text }) } | ConvertTo-Json -Compress -Depth 4
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
        if ($stream) { $stream.Dispose() }
        if ($capturePath -and (Test-Path -LiteralPath $capturePath)) { Remove-Item -LiteralPath $capturePath }
        if ($scaledPath -and (Test-Path -LiteralPath $scaledPath)) { Remove-Item -LiteralPath $scaledPath }
    }
} catch {
    @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
    exit 1
}
