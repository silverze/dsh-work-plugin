# Desktop floating ball for DSH Work on Windows.
#
# A borderless, always-on-top WPF window outside the DSH window. Left click
# opens the menu, right click opens it too; the menu offers a new session plus
# the three agent presets the host reports at boot. Actions are posted to the
# loopback control server the host plugin started. No .NET build step: WPF is
# part of the installed .NET Framework, and PowerShell runs this file directly.

param()

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Drawing

$script:Handshake = $null
$script:Presets = @()
$script:HiddenUntilRestart = $false
$script:Window = $null
$script:Ball = $null
$script:DragStart = $null

function Get-HandshakePath {
    $base = Join-Path $env:USERPROFILE '.dsh\work\floating'
    return Join-Path $base 'handshake.json'
}

function Read-Handshake {
    $path = Get-HandshakePath
    for ($i = 0; $i -lt 40; $i++) {
        if (Test-Path -LiteralPath $path) {
            try {
                $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8
                $value = $raw | ConvertFrom-Json
                if ($value.port -and $value.token -and $value.pid) { return $value }
            } catch {
                # The host may still be writing; retry below.
            }
        }
        Start-Sleep -Milliseconds 250
    }
    throw 'DSH Work floating ball: no handshake from host'
}

function Invoke-BallRequest {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [string]$Method = 'GET',
        [object]$Body = $null,
        [int]$TimeoutSec = 5
    )
    $url = "http://127.0.0.1:$($script:Handshake.port)$Path"
    $headers = @{ 'X-DSH-Token' = $script:Handshake.token }
    $args = @{ Uri = $url; Method = $Method; Headers = $headers; TimeoutSec = $TimeoutSec }
    if ($null -ne $Body) {
        $args['ContentType'] = 'application/json'
        $args['Body'] = ($Body | ConvertTo-Json -Compress -Depth 4)
    }
    return Invoke-RestMethod @args
}

function Load-Presets {
    try {
        $result = Invoke-BallRequest -Path '/presets'
        if ($result.presets) { $script:Presets = @($result.presets) }
    } catch {
        # Keep the canonical ids; the menu stays usable. Standard falls back to
        # the default composition, matching the host's unmatched-standard rule.
        $script:Presets = @(
            [pscustomobject]@{ key = 'standard'; id = 'standard'; name = '标准模式'; default = $true },
            [pscustomobject]@{ key = 'work'; id = 'work'; name = '工作模式' },
            [pscustomobject]@{ key = 'creative'; id = 'creative'; name = '创造模式' }
        )
    }
}

function Send-Command {
    param([string]$Mode, [string]$AgentPreset, [string]$PromptText, [string]$ImageName, [string]$ImageMime, [string]$ImageBase64)
    $body = @{}
    if ($Mode) { $body['mode'] = $Mode }
    if ($AgentPreset) { $body['agentPreset'] = $AgentPreset }
    if ($PromptText) { $body['prompt'] = $PromptText }
    if ($ImageBase64) {
        $body['imageName'] = $ImageName
        $body['imageMime'] = $ImageMime
        $body['imageBase64'] = $ImageBase64
    }
    try {
        Invoke-BallRequest -Path '/command' -Method POST -Body $body -TimeoutSec 30 | Out-Null
    } catch {
        # A host restart invalidates the token next boot; nothing to report here.
    }
}

function New-MenuItem {
    param([string]$Text, [scriptblock]$Action)
    $item = New-Object System.Windows.Controls.MenuItem
    $item.Header = $Text
    $item.Tag = $Action
    $item.Add_Click({
        param($sender, $e)
        $callback = $sender.Tag
        if ($callback) { & $callback }
    })
    return $item
}

function Show-BallMenu {
    if ($script:HiddenUntilRestart) { return }
    $menu = New-Object System.Windows.Controls.ContextMenu
    $menu.PlacementTarget = $script:Window
    $menu.Placement = [System.Windows.Controls.Primitives.PlacementMode]::AbsolutePoint
    $menu.StaysOpen = $false

    $menu.Items.Add((New-MenuItem '新对话' { Send-Command; Focus-Dsh })) | Out-Null

    if ($script:Presets.Count -gt 0) {
        $menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
        foreach ($preset in $script:Presets) {
            $key = [string]$preset.key
            $id = [string]$preset.id
            $name = [string]$preset.name
            if ($preset.broken) {
                $disabled = New-Object System.Windows.Controls.MenuItem
                $disabled.Header = "$name（不可用）"
                $disabled.IsEnabled = $false
                $menu.Items.Add($disabled) | Out-Null
                continue
            }
            # A `default` preset means DSH owns no such preset row: omit the id
            # so the web client creates a default-composition session.
            $presetArg = if ($preset.default -eq $true) { '' } else { " -AgentPreset '$id'" }
            $callback = [scriptblock]::Create("Send-Command -Mode '$key'$presetArg; Focus-Dsh")
            $menu.Items.Add((New-MenuItem $name $callback)) | Out-Null
        }
    }

    $menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
    $menu.Items.Add((New-MenuItem '截图提问' { Send-ScreenshotPrompt })) | Out-Null
    $menu.Items.Add((New-MenuItem '临时隐藏' {
        $script:Window.Visibility = [System.Windows.Visibility]::Collapsed
    })) | Out-Null
    $menu.Items.Add((New-MenuItem '隐藏直到重启' {
        $script:HiddenUntilRestart = $true
        $script:Window.Visibility = [System.Windows.Visibility]::Collapsed
    })) | Out-Null
    $menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null
    $menu.Items.Add((New-MenuItem '退出悬浮球' { $script:Window.Close() })) | Out-Null

    $position = [System.Windows.Input.Mouse]::GetPosition($script:Window)
    $screen = $script:Window.PointToScreen($position)
    $menu.Placement = [System.Windows.Controls.Primitives.PlacementMode]::AbsolutePoint
    $menu.HorizontalOffset = $screen.X
    $menu.VerticalOffset = $screen.Y
    $menu.IsOpen = $true
}

function Focus-Dsh {
    # `dsh://open` is handled by the desktop shell's focusPrimaryWindow
    # (restore + show + focus); ShellExecute also covers a cold start.
    try { Start-Process 'dsh://open' } catch { }
}

function Send-ScreenshotPrompt {
    # Capture the whole virtual screen and queue the PNG as a real attachment.
    # Interactive region snipping needs a second top-level window; full-screen
    # keeps the ball dependency-free and still puts the image into the draft.
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
    } catch {
        return
    }
    try {
        $screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $bitmap = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($screen.Left, $screen.Top, 0, 0, $bitmap.Size)
        $stream = New-Object System.IO.MemoryStream
        $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        $graphics.Dispose()
        $bitmap.Dispose()
        $bytes = $stream.ToArray()
        $stream.Dispose()
        if ($bytes.Length -eq 0) { return }
        Send-Command `
            -ImageName ("screenshot-{0}.png" -f [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) `
            -ImageMime 'image/png' `
            -ImageBase64 ([Convert]::ToBase64String($bytes))
        Focus-Dsh
    } catch {
        # Capture is best effort; the plain new-session menu still works.
    }
}

function Set-SnapPosition {
    $screen = [System.Windows.SystemParameters]::WorkArea
    $left = [double]$script:Window.Left
    $threshold = 40
    if ($left -lt $screen.Left + $threshold) {
        $script:Window.Left = $screen.Left - 28
    } elseif ($left + $script:Window.Width - $threshold -gt $screen.Right) {
        $script:Window.Left = $screen.Right - $script:Window.Width + 28
    }
}

$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        Width="44" Height="44" WindowStyle="None" AllowsTransparency="True"
        Background="Transparent" Topmost="True" ShowInTaskbar="False"
        ResizeMode="NoResize" SnapsToDevicePixels="True">
  <Grid x:Name="Root" Background="Transparent" Cursor="Hand">
    <Ellipse x:Name="Ball" Margin="3" Stroke="#A2A7B0" StrokeThickness="1.5">
      <Ellipse.Fill>
        <LinearGradientBrush StartPoint="0,0" EndPoint="0,1">
          <GradientStop Color="#FCFCFF" Offset="0"/>
          <GradientStop Color="#E5E8F7" Offset="1"/>
        </LinearGradientBrush>
      </Ellipse.Fill>
      <Ellipse.Effect>
        <DropShadowEffect BlurRadius="10" ShadowDepth="2" Opacity="0.45"/>
      </Ellipse.Effect>
    </Ellipse>
    <!-- Original vector whale (emoji-shaped, design grid 512 mapped onto the
         38px circle): fountain spout, V flukes, blunt-headed body, light belly
         strip and dark eye. Drawn from scratch — no DSH icon assets are loaded. -->
    <Grid Margin="3" IsHitTestVisible="False">
      <Grid.Clip>
        <EllipseGeometry Center="19,19" RadiusX="19" RadiusY="19"/>
      </Grid.Clip>
      <!-- 7% breathing room keeps the whale off the rim, like an avatar. -->
      <Canvas x:Name="Art" Width="38" Height="38" RenderTransformOrigin="0.5,0.5">
        <Canvas.RenderTransform>
          <ScaleTransform ScaleX="0.93" ScaleY="0.93"/>
        </Canvas.RenderTransform>
      <Path Stroke="#BFE3F5" StrokeThickness="1.19" StrokeStartLineCap="Round" StrokeEndLineCap="Round"
            Data="M 18.55,12.62 L 17.81,7.57"/>
      <Ellipse Fill="#BFE3F5" Canvas.Left="14.7" Canvas.Top="4.75" Width="2.97" Height="2.97"/>
      <Ellipse Fill="#BFE3F5" Canvas.Left="18.26" Canvas.Top="2.97" Width="2.52" Height="2.52"/>
      <Ellipse Fill="#BFE3F5" Canvas.Left="21.52" Canvas.Top="5.2" Width="2.52" Height="2.52"/>
      <Ellipse Fill="#BFE3F5" Canvas.Left="12.47" Canvas.Top="8.76" Width="1.93" Height="1.93"/>
      <Ellipse Fill="#BFE3F5" Canvas.Left="23.45" Canvas.Top="9.05" Width="1.93" Height="1.93"/>
      <Path Stroke="#5FA8DC" StrokeThickness="3.41" StrokeStartLineCap="Round" StrokeEndLineCap="Round"
            Data="M 31.47,23.9 C 31.62,18.26 32.06,14.25 32.95,11.28"/>
      <Path Stroke="#5FA8DC" StrokeThickness="3.41" StrokeStartLineCap="Round" StrokeEndLineCap="Round"
            Data="M 31.47,23.9 C 33.55,23.75 35.03,24.49 35.92,25.68"/>
      <Path Fill="#5FA8DC"
            Data="M 5.2,32.66 C 4.45,29.39 4.6,23.6 5.94,19.89 C 7.87,13.66 13.36,11.28 19.45,11.28 C 24.64,11.58 27.61,14.99 29.39,19.45 C 30.58,21.67 31.77,23.3 32.21,24.79 C 29.69,27.76 27.46,30.43 24.94,32.06 Z"/>
      <Path Fill="#EAF4FB"
            Data="M 5.2,32.66 C 7.42,31.77 9.2,30.73 11.13,30.28 C 15.59,29.39 20.34,29.69 24.2,30.73 C 24.64,31.17 24.94,31.62 24.94,32.06 C 18.11,33.25 10.39,33.55 5.2,32.66 Z"/>
      <Ellipse Fill="#36333D" Canvas.Left="17.66" Canvas.Top="26.42" Width="3.12" Height="3.12"/>
      <Ellipse Fill="#FFFFFF" Canvas.Left="18.41" Canvas.Top="26.87" Width="1.11" Height="1.11"/>
      </Canvas>
    </Grid>
  </Grid>
</Window>
'@

$script:Handshake = Read-Handshake
Load-Presets

$reader = [System.Xml.XmlReader]::Create([System.IO.StringReader]::new($xaml))
$script:Window = [System.Windows.Markup.XamlReader]::Load($reader)
$script:Window.Left = [System.Windows.SystemParameters]::WorkArea.Right - 88
$script:Window.Top = [System.Windows.SystemParameters]::WorkArea.Top + 56

$script:Window.Add_MouseLeftButtonDown({
    param($sender, $e)
    $script:DragStart = [System.Windows.Input.Mouse]::GetPosition($script:Window)
    $script:Window.DragMove()
    Set-SnapPosition
})

$script:Window.Add_MouseLeftButtonUp({
    param($sender, $e)
    if ($script:DragStart -and $script:DragStart.X -eq [System.Windows.Input.Mouse]::GetPosition($script:Window).X) {
        Show-BallMenu
    }
})

$script:Window.Add_MouseRightButtonUp({
    param($sender, $e)
    Show-BallMenu
})

# Focus ring: solid light gray at rest, solid ink on hover.
function Set-BallRing([bool]$Hover) {
    $ball = $script:Window.FindName('Ball')
    if ($null -eq $ball) { return }
    if ($Hover) {
        $color = [System.Windows.Media.Color]::FromArgb(0xFF, 0x2F, 0x2F, 0x35)
        $ball.StrokeThickness = 2
    } else {
        $color = [System.Windows.Media.Color]::FromArgb(0xFF, 0xA2, 0xA7, 0xB0)
        $ball.StrokeThickness = 1.5
    }
    $ball.Stroke = New-Object System.Windows.Media.SolidColorBrush $color
}
$script:Window.Add_MouseEnter({ Set-BallRing $true })
$script:Window.Add_MouseLeave({ Set-BallRing $false })

$script:Window.Add_MouseDoubleClick({
    param($sender, $e)
    Send-Command
    Focus-Dsh
})

# Follow the host: when it exits without a graceful dispose, leave the desktop.
$watcher = New-Object System.Windows.Threading.DispatcherTimer
$watcher.Interval = [TimeSpan]::FromSeconds(3)
$watcher.Add_Tick({
    $proc = Get-Process -Id $script:Handshake.pid -ErrorAction SilentlyContinue
    if (-not $proc) { $script:Window.Close() }
})
$watcher.Start()

$script:Window.Add_Closed({ $watcher.Stop() })
$script:Window.Show()
[System.Windows.Threading.Dispatcher]::Run()
