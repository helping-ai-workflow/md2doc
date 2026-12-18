# Opens md2doc.exe's status dialog on the CI runner (never on a desktop of the
# owner's: windows.yml only), saves a screenshot, checks its command links
# through UI Automation, then closes it with WM_CLOSE (the dialog's ✕ / Esc path).
#
#   powershell -File windows/dialog-shot.ps1 <md2doc.exe> <out.png> <registered|unregistered|update|update-off>
#
# `update` (v3.33.0): a settings.json in a temporary MD2DOC_CONFIG_DIR holds an
# update result the edit page would have kept (version 99.0.0), so the dialog
# shows 有新版本 and its offer first (update.rs; it is never pressed). Since
# v3.36.0 the offer is 更新到 99.0.0 (the exe's folder takes writes);
# `update-off` sets MD2DOC_NO_AUTO_INSTALL=1, and the offer is the browser's
# 下載新版 99.0.0 again.
#
# MD2DOC_REG_ROOT must be set: the dialog reads the registry test root, and
# its buttons are never pressed here. Windows PowerShell 5.1 (UIAutomationClient).
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][ValidateSet('registered', 'unregistered', 'update', 'update-off')][string]$State
)
$ErrorActionPreference = 'Stop'
if (-not $env:MD2DOC_REG_ROOT) { throw 'MD2DOC_REG_ROOT is not set: refusing to show a dialog over the real HKCU' }
Remove-Item Env:MD2DOC_LAUNCHER_NO_DIALOG -ErrorAction SilentlyContinue

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -Namespace Md2doc -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
'@

# Top to bottom, as dialog.rs's BUTTONS lists them (dialog_buttons()).
$want = @('設為 .md 的預設程式', '取消登記', '開啟 Windows 預設應用程式設定', '關閉')
$cfg = $null
if ($State -like 'update*') {
  $want = @($(if ($State -eq 'update') { '更新到 99.0.0' } else { '下載新版 99.0.0' })) + $want
  if ($State -eq 'update-off') { $env:MD2DOC_NO_AUTO_INSTALL = '1' }
  $cfg = Join-Path $env:RUNNER_TEMP ('md2doc-cfg-' + [guid]::NewGuid())
  New-Item -ItemType Directory -Force -Path $cfg | Out-Null
  $json = '{"update":{"latest":"99.0.0","asset":"https://github.com/helping-ai-workflow/md2doc/releases/download/v99.0.0/md2doc-win-x64-v99.0.0.zip"}}'
  [System.IO.File]::WriteAllText((Join-Path $cfg 'settings.json'), $json)
  $env:MD2DOC_CONFIG_DIR = $cfg
}
$proc = Start-Process -FilePath $Exe -PassThru
try {
  $hwnd = [IntPtr]::Zero
  $deadline = (Get-Date).AddSeconds(20)
  while ($hwnd -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 200
    $proc.Refresh()
    $hwnd = $proc.MainWindowHandle
  }
  if ($hwnd -eq [IntPtr]::Zero) { throw 'the dialog did not open within 20 s' }
  Start-Sleep -Milliseconds 800 # TDN_CREATED's refresh and the first paint
  [void][Md2doc.Win]::SetForegroundWindow($hwnd)
  Start-Sleep -Milliseconds 300

  $r = New-Object Md2doc.Win+RECT
  [void][Md2doc.Win]::GetWindowRect($hwnd, [ref]$r)
  $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  $ok = [Md2doc.Win]::PrintWindow($hwnd, $hdc, 2) # PW_RENDERFULLCONTENT
  $g.ReleaseHdc($hdc)
  if (-not $ok) { $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size) }
  $g.Dispose()
  $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host "$State dialog: ${w}x${h}, saved $Out"

  $win = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $title = $win.Current.Name
  if ($title -ne 'md2doc') { throw "window title '$title', expected md2doc" }
  # Command links reach UI Automation as panes of class CCCommandLink (measured
  # on windows-latest), not as buttons.
  $isButton = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ClassNameProperty, 'CCCommandLink')
  # The task dialog's DirectUI content can reach UI Automation a moment after
  # the window: ask again for up to 10 s before calling a button missing.
  function Find-Links {
    $buttons = @($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $isButton))
    foreach ($name in $want) {
      # A command link's name is its main text (its note, if any, follows a newline).
      $buttons | Where-Object { ($_.Current.Name -split "`n")[0].Trim() -eq $name } | Select-Object -First 1
    }
  }
  $deadline = (Get-Date).AddSeconds(10)
  do {
    $links = @(Find-Links)
    if ($links.Count -eq $want.Count) { break }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  if ($links.Count -ne $want.Count) {
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    function Dump($el, $depth) {
      if ($depth -gt 8) { return }
      $c = $walker.GetFirstChild($el)
      while ($c) {
        Write-Host ('  ' * $depth + $c.Current.ControlType.ProgrammaticName + ' "' + $c.Current.Name + '" [' + $c.Current.ClassName + ']')
        Dump $c ($depth + 1)
        $c = $walker.GetNextSibling($c)
      }
    }
    Write-Host 'UI Automation tree (raw view):'
    Dump $win 0
    throw "found $($links.Count) of the $($want.Count) command links; the tree is above"
  }
  $rects = $links | ForEach-Object { $_.Current.BoundingRectangle }
  for ($i = 1; $i -lt $rects.Count; $i++) {
    # Stacked: each one wholly below the one before, same left edge, same width.
    if ($rects[$i].Top -lt $rects[$i - 1].Bottom - 1) { throw "'$($want[$i])' is not below '$($want[$i - 1])': $($rects[$i]) / $($rects[$i - 1])" }
    if ([math]::Abs($rects[$i].Left - $rects[0].Left) -gt 2) { throw "'$($want[$i])' left edge $($rects[$i].Left) vs $($rects[0].Left)" }
    if ([math]::Abs($rects[$i].Width - $rects[0].Width) -gt 2) { throw "'$($want[$i])' width $($rects[$i].Width) vs $($rects[0].Width)" }
  }
  Write-Host "links stacked at y = $(($rects | ForEach-Object { [int]$_.Top }) -join ', ')"
  $unregEnabled = $links[[array]::IndexOf($want, '取消登記')].Current.IsEnabled
  if ($State -eq 'registered' -and -not $unregEnabled) { throw '取消登記 is disabled while registered' }
  if ($State -eq 'unregistered' -and $unregEnabled) { throw '取消登記 is enabled while not registered' }
  $texts = @($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { $_.Current.Name } | Where-Object { $_ })
  $all = $texts -join "`n"
  $status = if ($State -eq 'registered') { '已登記為 .md 與 .markdown 的開啟程式：' }
    elseif ($State -like 'update*') { '有新版本：md2doc 99.0.0' } else { '尚未登記為 .md 的開啟程式。' }
  foreach ($s in @($status, '取消登記也會清除 .md 與 .markdown 的預設程式')) {
    if ($all -notlike "*$s*") { throw "the dialog does not show '$s'; it shows: $all" }
  }

  [void][Md2doc.Win]::PostMessageW($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
  if (-not $proc.WaitForExit(10000)) { throw 'the dialog did not close on WM_CLOSE' }
  if ($proc.ExitCode -ne 0) { throw "md2doc.exe exited $($proc.ExitCode) after the dialog" }
} finally {
  if (-not $proc.HasExited) { $proc.Kill() }
  Remove-Item Env:MD2DOC_NO_AUTO_INSTALL -ErrorAction SilentlyContinue
  if ($cfg) { Remove-Item Env:MD2DOC_CONFIG_DIR -ErrorAction SilentlyContinue; Remove-Item -Recurse -Force $cfg -ErrorAction SilentlyContinue }
}
