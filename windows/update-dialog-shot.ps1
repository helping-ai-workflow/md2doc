# v3.36.0: the status dialog's 「更新到 X.Y.Z」, pressed for real on the CI
# runner (never on a desktop of the owner's: windows.yml only). A test-update
# md2doc.exe in a throw-away folder, a fake GitHub on 127.0.0.1 that sends the
# zip slowly (windows/update-smoke.js --dialog-env), then: the status dialog →
# 更新到 X.Y.Z → the progress dialog (screenshot while it moves) → the result
# dialog (screenshot, its text checked) → WM_CLOSE.
#
#   powershell -File windows/update-dialog-shot.ps1 <pkg dir> <test md2doc.exe> <out dir> <ok|bad-signature>
#
# MD2DOC_REG_ROOT must be set (the status dialog reads the registry test root).
# Windows PowerShell 5.1 (UIAutomationClient); the file carries a UTF-8 BOM.
param(
  [Parameter(Mandatory = $true)][string]$Pkg,
  [Parameter(Mandatory = $true)][string]$TestExe,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [Parameter(Mandatory = $true)][ValidateSet('ok', 'bad-signature')][string]$Mode
)
$ErrorActionPreference = 'Stop'
if (-not $env:MD2DOC_REG_ROOT) { throw 'MD2DOC_REG_ROOT is not set: refusing to show a dialog over the real HKCU' }
Remove-Item Env:MD2DOC_LAUNCHER_NO_DIALOG -ErrorAction SilentlyContinue

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -Namespace Md2doc -Name UWin -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
'@

function Shot($hwnd, $file) {
  $r = New-Object Md2doc.UWin+RECT
  [void][Md2doc.UWin]::GetWindowRect($hwnd, [ref]$r)
  $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  $ok = [Md2doc.UWin]::PrintWindow($hwnd, $hdc, 2)
  $g.ReleaseHdc($hdc)
  if (-not $ok) { $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size) }
  $g.Dispose()
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host "saved $file (${w}x${h})"
}

function Texts($hwnd) {
  $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  @($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { $_.Current.Name } | Where-Object { $_ }) -join "`n"
}

# The process's current top-level dialog whose texts match $like (a new
# TaskDialog is a new window: the handle changes between dialogs).
function Wait-Dialog($proc, $like, $seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  $seen = ''
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 200
    $proc.Refresh()
    if ($proc.HasExited) { throw "md2doc.exe exited ($($proc.ExitCode)) while waiting for '$like'; last seen: $seen" }
    $h = $proc.MainWindowHandle
    if ($h -ne [IntPtr]::Zero) {
      $t = Texts $h
      $seen = $t -replace "`n", ' | '
      if ($t -like "*$like*") { return $h }
    }
  }
  throw "no dialog showing '$like' within $seconds s; last seen: $seen"
}

function Press-Link($hwnd, $label) {
  $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'CCCommandLink')
  $link = @($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) |
    Where-Object { ($_.Current.Name -split "`n")[0].Trim() -eq $label } | Select-Object -First 1
  if (-not $link) { throw "no command link '$label'" }
  # A real click on the link's middle (as a person does): UI Automation's
  # Invoke on a TaskDialog's DirectUI command link is not dependable.
  $r = $link.Current.BoundingRectangle
  [void][Md2doc.UWin]::SetForegroundWindow($hwnd)
  [void][Md2doc.UWin]::SetCursorPos([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2))
  [Md2doc.UWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Md2doc.UWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$envFile = Join-Path $env:RUNNER_TEMP ('md2doc-dlg-' + [guid]::NewGuid() + '.json')
$server = Start-Process -FilePath node -ArgumentList @('windows/update-smoke.js', '--dialog-env', $Pkg, $TestExe, $envFile, $Mode) -PassThru -NoNewWindow
$proc = $null
try {
  $deadline = (Get-Date).AddSeconds(30)
  while (-not (Test-Path $envFile) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
  if (-not (Test-Path $envFile)) { throw 'the fake GitHub did not start' }
  $cfg = Get-Content -Raw -Encoding UTF8 $envFile | ConvertFrom-Json
  foreach ($p in $cfg.env.PSObject.Properties) { Set-Item -Path ("Env:" + $p.Name) -Value $p.Value }
  $v = $cfg.version

  $proc = Start-Process -FilePath $cfg.exe -PassThru
  $main = Wait-Dialog $proc "有新版本：md2doc $v" 20
  Start-Sleep -Milliseconds 600
  Press-Link $main "更新到 $v"

  # A TaskDialog's main instruction is not exposed to UI Automation (measured on
  # windows-latest): each dialog is found by its buttons; the screenshots show
  # the main instruction.
  $prog = Wait-Dialog $proc '取消' 20
  Start-Sleep -Milliseconds 1200
  [void][Md2doc.UWin]::SetForegroundWindow($prog)
  if ($Mode -eq 'ok') { Shot $prog (Join-Path $OutDir 'dialog-update-progress.png') }

  if ($Mode -eq 'ok') {
    $done = Wait-Dialog $proc '看更新內容' 120
    Start-Sleep -Milliseconds 600
    Shot $done (Join-Path $OutDir 'dialog-update-done.png')
    $t = Texts $done
    foreach ($s in @('看更新內容', '關閉')) { if ($t -notlike "*$s*") { throw "the result dialog lacks '$s': $t" } }
    if ($t -like '*改用瀏覽器下載*') { throw "the installed dialog offers a failure's buttons: $t" }
  } else {
    $failed = Wait-Dialog $proc '改用瀏覽器下載' 120
    Start-Sleep -Milliseconds 600
    Shot $failed (Join-Path $OutDir 'dialog-update-failed.png')
    $t = Texts $failed
    if ($t -like '*重試*') { throw "a signature failure offers 重試: $t" }
    foreach ($s in @('改用瀏覽器下載', '關閉')) { if ($t -notlike "*$s*") { throw "the result dialog lacks '$s': $t" } }
  }
  [void][Md2doc.UWin]::PostMessageW($proc.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
  if (-not $proc.WaitForExit(15000)) { throw 'the result dialog did not close on WM_CLOSE' }
} finally {
  if ($proc -and -not $proc.HasExited) { $proc.Kill() }
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*update-smoke.js*--serve*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  foreach ($n in @('MD2DOC_UPDATE_API', 'MD2DOC_UPDATE_TEST_PUBKEY', 'MD2DOC_UPDATE_TEST_CURRENT', 'MD2DOC_CONFIG_DIR')) {
    Remove-Item ("Env:" + $n) -ErrorAction SilentlyContinue
  }
}
