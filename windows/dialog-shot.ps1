# Opens md2doc.exe's status dialog on the CI runner (never on a desktop of the
# owner's: windows.yml only), saves a screenshot, checks its command links
# through UI Automation, then closes it with WM_CLOSE (the dialog's ✕ / Esc path).
#
#   powershell -File windows/dialog-shot.ps1 <md2doc.exe> <out.png> <registered|unregistered|next-step|update|update-off>
#
# `update` (v3.33.0): a settings.json in a temporary MD2DOC_CONFIG_DIR holds an
# update result the edit page would have kept (version 99.0.0), so the dialog
# shows its offer first (update.rs; it is never pressed). Since
# v3.36.0 the offer is 更新到 99.0.0 (the exe's folder takes writes);
# `update-off` sets MD2DOC_NO_AUTO_INSTALL=1, and the offer is the browser's
# 下載新版 99.0.0 again.
#
# `next-step` (v3.42.1): another program is the user's choice in the test root;
# 啟用 md2doc is pressed, the dialog must say what is left to do, follow the
# choice when it changes, then 停用 and 啟用 once more. Nothing in the window may
# move meanwhile, and the test root never opens Settings.
#
# MD2DOC_REG_ROOT must be set: the dialog reads the registry test root. No
# other button is pressed here. Windows PowerShell 5.1 (UIAutomationClient).
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][ValidateSet('registered', 'unregistered', 'next-step', 'update', 'update-off')][string]$State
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
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
'@

# Top to bottom, as dialog.rs's BUTTONS lists them (dialog_buttons()).
$want = @('啟用 md2doc', '停用 md2doc')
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
function Texts($el) {
  @($el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) |
    ForEach-Object { $_.Current.Name } | Where-Object { $_ }) -join "`n"
}
function Wait-Text($el, $like, $notLike) {
  $deadline = (Get-Date).AddSeconds(10)
  do {
    $t = Texts $el
    if ($t -like "*$like*" -and (-not $notLike -or $t -notlike "*$notLike*")) { return }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $deadline)
  throw "the dialog does not show '$like' (without '$notLike'); it shows: $t"
}
function Set-Choice($ext, $progid) {
  $k = "HKCU:\Software\md2doc-test\$env:MD2DOC_REG_ROOT\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$ext\UserChoice"
  New-Item -Path $k -Force | Out-Null
  Set-ItemProperty -Path $k -Name 'ProgId' -Value $progid
}
if ($State -eq 'next-step') { foreach ($e in '.md', '.markdown') { Set-Choice $e 'Other.Editor' } }
$settingsBefore = @(Get-Process -Name SystemSettings -ErrorAction SilentlyContinue).Count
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

  $dlg = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  # Command links reach UI Automation as panes of class CCCommandLink (measured
  # on windows-latest), not as buttons.
  $isButton = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ClassNameProperty, 'CCCommandLink')
  function Find-Link($name) {
    # A command link's name is its main text (its note, if any, follows a newline).
    @($dlg.FindAll([System.Windows.Automation.TreeScope]::Descendants, $isButton)) |
      Where-Object { ($_.Current.Name -split "`n")[0].Trim() -eq $name } | Select-Object -First 1
  }
  function Press($name) {
    $link = Find-Link $name
    if (-not $link) { throw "no command link $name" }
    if (-not $link.Current.IsEnabled) { throw "$name is disabled" }
    # A real click: Invoke on a DirectUI command link is not dependable.
    $b = $link.Current.BoundingRectangle
    [void][Md2doc.Win]::SetForegroundWindow($hwnd)
    [void][Md2doc.Win]::SetCursorPos([int]($b.Left + $b.Width / 2), [int]($b.Top + $b.Height / 2))
    [Md2doc.Win]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [Md2doc.Win]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  }
  # The window's and every link's rectangle, as one string to compare.
  function Layout {
    $q = New-Object Md2doc.Win+RECT
    [void][Md2doc.Win]::GetWindowRect($hwnd, [ref]$q)
    $all = @("$($q.Left),$($q.Top),$($q.Right),$($q.Bottom)")
    foreach ($name in $want) { $all += "$((Find-Link $name).Current.BoundingRectangle)" }
    $all -join ' | '
  }
  $LINE_NONE = '雙擊 .md 時，Windows 會先問你用哪個程式。'
  $LINE_DONE = '雙擊 .md 和 .markdown 會用 md2doc 開啟。'
  if ($State -eq 'next-step') {
    Wait-Text $dlg '在 Windows 設定把 .md 和 .markdown 改成 md2doc。'
    $layout = Layout
    Press '啟用 md2doc'
    Start-Sleep -Milliseconds 1500
    Wait-Text $dlg '在 Windows 設定把 .md 和 .markdown 改成 md2doc。'
  }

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

  $win = $dlg
  $title = $win.Current.Name
  if ($title -notmatch '^md2doc \d+\.\d+\.\d+$') { throw "window title '$title', expected md2doc and its version" }
  # The task dialog's DirectUI content can reach UI Automation a moment after
  # the window: ask again for up to 10 s before calling a button missing.
  function Find-Links { foreach ($name in $want) { Find-Link $name } }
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
  function Assert-Enabled($enable, $disable) {
    foreach ($p in @(@('啟用 md2doc', $enable), @('停用 md2doc', $disable))) {
      $is = (Find-Link $p[0]).Current.IsEnabled
      if ($is -ne $p[1]) { throw "$($p[0]) enabled: $is, expected $($p[1])" }
    }
  }
  # The heading is not exposed to UI Automation; the line under it is.
  if ($State -eq 'unregistered') { Wait-Text $win $LINE_NONE; Assert-Enabled $true $false }
  elseif ($State -eq 'next-step') { Assert-Enabled $true $true }
  else { Wait-Text $win $LINE_DONE; Assert-Enabled $false $true }

  if ($State -eq 'next-step') {
    # What Settings would write, one extension at a time: the open dialog follows.
    function Assert-Still($when) { $now = Layout; if ($now -ne $layout) { throw "the dialog moved ($when): $layout -> $now" } }
    Assert-Still 'after 啟用'
    Set-Choice '.md' 'md2doc.markdown'
    Wait-Text $win '在 Windows 設定把 .markdown 改成 md2doc。'
    Assert-Still '.md chosen'
    Set-Choice '.markdown' 'md2doc.markdown'
    Wait-Text $win $LINE_DONE
    Assert-Enabled $false $true
    Assert-Still 'both chosen'
    Press '停用 md2doc'
    Wait-Text $win $LINE_NONE
    Assert-Enabled $true $false
    Assert-Still 'after 停用'
    Press '啟用 md2doc'
    Wait-Text $win $LINE_DONE
    Assert-Still 'after 啟用 again'
    if (@(Get-Process -Name SystemSettings -ErrorAction SilentlyContinue).Count -gt $settingsBefore) { throw 'the test root opened Windows Settings' }
    Write-Host 'followed the choice, 停用 and 啟用 without moving; Settings never opened'
  }

  if ($State -eq 'next-step') {
    # A real Esc: the button just pressed (啟用) is disabled now, and the
    # keyboard must not be lost with it.
    Start-Sleep -Milliseconds 300
    [Md2doc.Win]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero); [Md2doc.Win]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)
    if (-not $proc.WaitForExit(5000)) { throw 'Esc did not close the dialog after 啟用' }
  } else {
    [void][Md2doc.Win]::PostMessageW($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
  }
  if (-not $proc.WaitForExit(10000)) { throw 'the dialog did not close on WM_CLOSE' }
  if ($proc.ExitCode -ne 0) { throw "md2doc.exe exited $($proc.ExitCode) after the dialog" }
} finally {
  if (-not $proc.HasExited) { $proc.Kill() }
  Remove-Item Env:MD2DOC_NO_AUTO_INSTALL -ErrorAction SilentlyContinue
  if ($cfg) { Remove-Item Env:MD2DOC_CONFIG_DIR -ErrorAction SilentlyContinue; Remove-Item -Recurse -Force $cfg -ErrorAction SilentlyContinue }
}
