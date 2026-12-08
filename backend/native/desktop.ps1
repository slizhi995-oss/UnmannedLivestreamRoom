param([string]$Mode, [string]$RequestPath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
    $request = if ($RequestPath) { Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8 | ConvertFrom-Json } elseif ($Mode -in @('protect','unprotect')) { [Console]::In.ReadToEnd() | ConvertFrom-Json } else { $null }
    if ($Mode -in @('protect','unprotect')) {
        Add-Type -AssemblyName System.Security
        if ($Mode -eq 'protect') {
            $bytes = [Text.Encoding]::UTF8.GetBytes([string]$request.text)
            $value = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))
        } else {
            $bytes = [Convert]::FromBase64String([string]$request.text)
            $value = [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))
        }
        @{ok=$true;value=$value} | ConvertTo-Json -Compress
        exit 0
    }
    if ($Mode -eq 'play') {
        Add-Type -AssemblyName System
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LivePlaybackAudio {
 [DllImport("winmm.dll", CharSet=CharSet.Unicode)] static extern int mciSendString(string command,StringBuilder result,int length,IntPtr callback);
 public static string Command(string command) {
  var result=new StringBuilder(256);int code=mciSendString(command,result,result.Capacity,IntPtr.Zero);
  if(code!=0)throw new Exception("Windows 音频播放失败："+code);
  return result.ToString();
 }
 public static double Gain = 1;
 public static byte[] Prepare(byte[] wav) {
  if(wav.Length<44 || System.Text.Encoding.ASCII.GetString(wav,0,4)!="RIFF" || System.Text.Encoding.ASCII.GetString(wav,8,4)!="WAVE")throw new Exception("无法播放无效的 WAV 音频。");
  int start=0,length=0;bool pcm=false;
  for(int p=12;p+8<=wav.Length;){
   string kind=System.Text.Encoding.ASCII.GetString(wav,p,4);int size=BitConverter.ToInt32(wav,p+4);
   if(size<0 || size>wav.Length-p-8)throw new Exception("音频数据不完整。");
   if(kind=="fmt " && size>=16)pcm=BitConverter.ToInt16(wav,p+8)==1 && BitConverter.ToInt16(wav,p+22)==16;
   if(kind=="data"){start=p+8;length=size;}
   p+=8+size+size%2;
  }
  if(!pcm || length<2)return wav;
  double sum=0,peak=0;for(int p=start;p+1<start+length;p+=2){double v=BitConverter.ToInt16(wav,p);sum+=v*v;peak=Math.Max(peak,Math.Abs(v));}
  double rms=Math.Sqrt(sum/(length/2));
  if(peak<1)throw new Exception("合成音频为静音，未执行播放。请更换参考音频后重新克隆。");
  Gain=Math.Max(1,Math.Min(6,Math.Min(3600/Math.Max(rms,1),28000/peak)));
  if(Gain<1.05)return wav;
  byte[] result=(byte[])wav.Clone();for(int p=start;p+1<start+length;p+=2){short v=(short)Math.Round(BitConverter.ToInt16(wav,p)*Gain);result[p]=(byte)(v&255);result[p+1]=(byte)((v>>8)&255);}
  return result;
 }
}
'@
        $audio = [LivePlaybackAudio]::Prepare([IO.File]::ReadAllBytes([string]$request.path))
        if (-not $request.control_path) {
            $stream = New-Object IO.MemoryStream(,$audio)
            $player = New-Object System.Media.SoundPlayer($stream)
            try { $player.Load(); $player.PlaySync() } finally { $player.Stop(); $player.Dispose(); $stream.Dispose() }
        } else {
            $playPath = Join-Path ([IO.Path]::GetDirectoryName([string]$RequestPath)) 'normalized.wav'
            [IO.File]::WriteAllBytes($playPath, $audio)
            $null = [LivePlaybackAudio]::Command(('open "{0}" type waveaudio alias live_script' -f $playPath))
            try {
                $started = $false; $paused = $false; $command = 'playing'
                while ($true) {
                    try { $next = [IO.File]::ReadAllText([string]$request.control_path); if ($next) { $command = $next } } catch {}
                    $shouldPause = $command.StartsWith('paused')
                    if ($shouldPause -and $started -and -not $paused) { $null = [LivePlaybackAudio]::Command('pause live_script'); $paused = $true }
                    elseif (-not $shouldPause -and -not $started) { $null = [LivePlaybackAudio]::Command('play live_script'); $started = $true }
                    elseif (-not $shouldPause -and $paused) { $null = [LivePlaybackAudio]::Command('play live_script'); $paused = $false }
                    [IO.File]::WriteAllText([string]$request.ack_path, $command)
                    if ($started -and -not $paused -and [LivePlaybackAudio]::Command('status live_script mode') -eq 'stopped') { break }
                    Start-Sleep -Milliseconds 25
                }
            } finally { $null = [LivePlaybackAudio]::Command('close live_script') }
        }
        @{ok=$true;played=$true;gain=[Math]::Round([LivePlaybackAudio]::Gain,2)} | ConvertTo-Json -Compress
        exit 0
    }
    if ($Mode -eq 'open') {
        # The requested browser / Explorer window is interactive; the adapter process is hidden by Node.
        Start-Process -FilePath ([string]$request.path)
        @{ok=$true} | ConvertTo-Json -Compress
        exit 0
    }
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public static class DesktopNative {
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; public POINT(int x,int y) { X=x;Y=y; } }
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left,Top,Right,Bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr extra; }
 [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
 [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
 [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION data; }
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd,out RECT rect);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int count);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd,StringBuilder text,int count);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
 [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint key,uint type);
 [DllImport("user32.dll",SetLastError=true)] public static extern uint SendInput(uint count,INPUT[] inputs,int size);
 public static IntPtr At(int x,int y) { return GetAncestor(WindowFromPoint(new POINT(x,y)),2); }
 public static string Title(IntPtr h) { var b=new StringBuilder(512);GetWindowText(h,b,512);return b.ToString(); }
 public static uint Pid(IntPtr h) { uint p;GetWindowThreadProcessId(h,out p);return p; }
 public static int[] Rect(IntPtr h) { RECT r;if(!GetWindowRect(h,out r))throw new Exception("无法读取目标窗口。");return new[]{r.Left,r.Top,r.Right,r.Bottom}; }
 public static string Class(IntPtr h) { var b=new StringBuilder(256);GetClassName(h,b,256);return b.ToString(); }
 public static void CheckStop() { if((GetAsyncKeyState(0x77)&0x8000)!=0)throw new Exception("操作已由 F8 取消。"); }
 public static void Validate(long handle,uint pid,string title,int[] rect,int x,int y,bool focus) {
   CheckStop();var h=new IntPtr(handle);
   if(!IsWindow(h)||Pid(h)!=pid)throw new Exception("目标窗口已关闭或重启，请重新记录评论输入框。");
   if(IsIconic(h)||String.Join(",",Rect(h))!=String.Join(",",rect))throw new Exception("目标窗口已最小化、移动或缩放，请重新框选评论区和输入框。");
   if(Title(h)!=title)throw new Exception("目标窗口标题已变化，请重新记录评论输入框。");
   if(At(x,y)!=h)throw new Exception("评论输入框被其他窗口遮挡，请恢复窗口后重试。");
   if(focus&&GetForegroundWindow()!=h)throw new Exception("窗口焦点变化，本次发送已取消。");
 }
 public static INPUT Key(ushort key,bool up) { var i=new INPUT();i.type=1;i.data.key.vk=key;i.data.key.scan=(ushort)MapVirtualKey(key,0);i.data.key.flags=up?2u:0u;return i; }
 public static void Send(INPUT[] inputs) { CheckStop();if(SendInput((uint)inputs.Length,inputs,Marshal.SizeOf(typeof(INPUT)))!=inputs.Length)throw new Exception("Windows 拒绝了模拟输入，请检查双方程序权限级别。"); }
 public static void Click(int x,int y) {SetCursorPos(x,y);var a=new INPUT();a.data.mouse.dwFlags=2;var b=new INPUT();b.data.mouse.dwFlags=4;Send(new[]{a,b});}
 public static void Fill(long handle,uint pid,string title,int[] rect,int x,int y,string text) {
   Validate(handle,pid,title,rect,x,y,false);
   foreach(var k in new[]{1,2,16,17,18})if((GetAsyncKeyState(k)&0x8000)!=0)throw new Exception("检测到鼠标按键或修饰键按下，本次发送已取消。");
   SetForegroundWindow(new IntPtr(handle));Click(x,y);Thread.Sleep(250);Validate(handle,pid,title,rect,x,y,true);
   Send(new[]{Key(17,false),Key(65,false),Key(65,true),Key(17,true)});Thread.Sleep(80);
   for(int o=0;o<text.Length;o+=8) {Validate(handle,pid,title,rect,x,y,true);var list=new System.Collections.Generic.List<INPUT>();
     for(int j=o;j<Math.Min(o+8,text.Length);j++){var a=new INPUT();a.type=1;a.data.key.scan=text[j];a.data.key.flags=4;var b=a;b.data.key.flags=6;list.Add(a);list.Add(b);}Send(list.ToArray());Thread.Sleep(25);}
   Thread.Sleep(200);Validate(handle,pid,title,rect,x,y,true);
 }
}
'@
    $null = [DesktopNative]::SetProcessDpiAwarenessContext([IntPtr](-4))
    function Target-At([int]$x,[int]$y) {
        $h = [DesktopNative]::At($x,$y)
        if ($h -eq [IntPtr]::Zero -or [DesktopNative]::Class($h) -in @('Progman','WorkerW','Shell_TrayWnd','Shell_SecondaryTrayWnd')) { throw '选中了桌面或任务栏，请重新点选直播间评论输入框。' }
        @{x=$x;y=$y;hwnd=$h.ToInt64();pid=[DesktopNative]::Pid($h);title=[DesktopNative]::Title($h);rect=[DesktopNative]::Rect($h)}
    }
    function Validate-Target($t,[bool]$focus=$false) { [DesktopNative]::Validate([long]$t.hwnd,[uint32]$t.pid,[string]$t.title,[int[]]$t.rect,[int]$t.x,[int]$t.y,$focus) }
    if ($Mode -eq 'hotkey') {
        @{ok=$true;ready=$true} | ConvertTo-Json -Compress
        while ($true) {
            if (([DesktopNative]::GetAsyncKeyState(0x77) -band 0x8000) -ne 0) {
                '{"event":"stop"}'
                while (([DesktopNative]::GetAsyncKeyState(0x77) -band 0x8000) -ne 0) { Start-Sleep -Milliseconds 50 }
            }
            Start-Sleep -Milliseconds 40
        }
    } elseif ($Mode -eq 'select') {
        $screen = [Windows.Forms.SystemInformation]::VirtualScreen
        $form = New-Object Windows.Forms.Form
        $form.FormBorderStyle = 'None'; $form.StartPosition = 'Manual'; $form.Bounds = $screen
        $form.TopMost = $true; $form.Opacity = .30; $form.BackColor = [Drawing.ColorTranslator]::FromHtml('#101c30')
        $form.Cursor = [Windows.Forms.Cursors]::Cross; $form.KeyPreview = $true
        $script:selection = $null; $script:anchor = $null; $script:finish = $null
        $script:prompt = if ($request.mode -eq 'region') { '拖动框选评论列表 · Esc / 右键取消' } elseif ($request.mode -eq 'send_button') { '单击直播间右侧发送按钮 · Esc / 右键取消' } else { '单击评论输入框的位置 · Esc / 右键取消' }
        $form.Add_KeyDown({ if ($_.KeyCode -in @('Escape','F8')) { $form.Close() } })
        $form.Add_MouseDown({
            if ($_.Button -eq [Windows.Forms.MouseButtons]::Right) { $form.Close(); return }
            $script:anchor = [Windows.Forms.Cursor]::Position
        })
        $form.Add_MouseMove({ if ($script:anchor) { $form.Invalidate() } })
        $form.Add_Paint({
            $font = New-Object Drawing.Font('Microsoft YaHei UI',18,[Drawing.FontStyle]::Bold)
            try { $_.Graphics.DrawString($script:prompt,$font,[Drawing.Brushes]::White,[single][Math]::Max(24,($form.Width/2-260)),[single]48) } finally { $font.Dispose() }
            if ($script:anchor -and $request.mode -eq 'region') {
                $p = $form.PointToClient($script:anchor); $q = $form.PointToClient([Windows.Forms.Cursor]::Position)
                $pen = New-Object Drawing.Pen([Drawing.ColorTranslator]::FromHtml('#58e4d0'),3)
                try { $_.Graphics.DrawRectangle($pen,[Math]::Min($p.X,$q.X),[Math]::Min($p.Y,$q.Y),[Math]::Abs($p.X-$q.X),[Math]::Abs($p.Y-$q.Y)) } finally { $pen.Dispose() }
            }
        })
        $form.Add_MouseUp({
            if ($_.Button -ne [Windows.Forms.MouseButtons]::Left -or -not $script:anchor) { return }
            $p=[Windows.Forms.Cursor]::Position
            if ($request.mode -eq 'region' -and ([Math]::Abs($p.X-$script:anchor.X) -lt 40 -or [Math]::Abs($p.Y-$script:anchor.Y) -lt 30)) {
                $script:prompt='区域太小，请重新拖动框选 · Esc / 右键取消';$script:anchor=$null;$form.Invalidate();return
            }
            $script:finish=$p;$form.Close()
        })
        $null = $form.ShowDialog(); $form.Dispose()
        if (-not $script:finish) { @{ok=$true;cancelled=$true} | ConvertTo-Json -Compress; exit 0 }
        Start-Sleep -Milliseconds 180
        $a=$script:anchor; $b=$script:finish
        if ($request.mode -eq 'region') {
            $x=[Math]::Min($a.X,$b.X);$y=[Math]::Min($a.Y,$b.Y);$w=[Math]::Abs($a.X-$b.X);$h=[Math]::Abs($a.Y-$b.Y)
            if ($w -lt 40 -or $h -lt 30) { throw '评论区域太小，请重新框选。' }
            @{ok=$true;region=@($x,$y,$w,$h);window=(Target-At ($x+2) ($y+2))} | ConvertTo-Json -Compress -Depth 6
        } else { @{ok=$true;target=(Target-At $b.X $b.Y)} | ConvertTo-Json -Compress -Depth 6 }
        exit 0
    } elseif ($Mode -eq 'pick') {
        $dialog = New-Object Windows.Forms.OpenFileDialog
        $dialog.Title='选择本人或已授权的参考音频';$dialog.Filter='参考音频|*.wav;*.mp3;*.m4a'
        try { $chosen=if ($dialog.ShowDialog() -eq 'OK') {$dialog.FileName} else {''} } finally { $dialog.Dispose() }
        @{ok=$true;path=$chosen} | ConvertTo-Json -Compress
        exit 0
    } elseif ($Mode -eq 'validate') { Validate-Target $request.target ([bool]$request.focus)
    } elseif ($Mode -eq 'capture-check') {
        $r=$request.region; $t=$request.target
        if ($t) {
            $h=[IntPtr]([long]$t.hwnd)
            if (-not [DesktopNative]::IsWindow($h) -or [DesktopNative]::IsIconic($h) -or [DesktopNative]::Pid($h) -ne $t.pid -or [DesktopNative]::Title($h) -ne $t.title -or ([DesktopNative]::Rect($h) -join ',') -ne ($t.rect -join ',')) { throw '直播间窗口已改变，请停止后重新框选。' }
            foreach($x in @(($r[0]+2),($r[0]+[int]($r[2]/2)),($r[0]+$r[2]-3))) {
                foreach($y in @(($r[1]+2),($r[1]+[int]($r[3]/2)),($r[1]+$r[3]-3))) {
                    if ([DesktopNative]::At($x,$y) -ne $h) { throw '直播间评论区被其他窗口遮挡，请露出已记录的直播间窗口。' }
                }
            }
        }
    } elseif ($Mode -eq 'fill') {
        $t=$request.target
        [DesktopNative]::Fill([long]$t.hwnd,[uint32]$t.pid,[string]$t.title,[int[]]$t.rect,[int]$t.x,[int]$t.y,[string]$request.text)
    } elseif ($Mode -eq 'submit') {
        $t=$request.target;Validate-Target $t $true
        if ($t.send_button) {
            $b=$t.send_button
            if ($b.hwnd -ne $t.hwnd -or $b.pid -ne $t.pid) { throw '发送按钮与输入框不属于同一窗口，请重新记录。' }
            Validate-Target $b $true
            [DesktopNative]::Click([int]$b.x,[int]$b.y)
        } else { [DesktopNative]::Send(@([DesktopNative]::Key(13,$false),[DesktopNative]::Key(13,$true))) }
    } else { throw '未知 Windows 系统操作。' }
    @{ok=$true} | ConvertTo-Json -Compress
} catch { @{ok=$false;error=$_.Exception.Message} | ConvertTo-Json -Compress; exit 1 }
