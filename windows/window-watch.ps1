# Writes a line of JSON for every top-level window that becomes visible, until
# the file -Stop exists: { t, cls, title, pid, name }. t is ms since 1970.
# Used by windows/quiet-smoke.js (no cmd window may flash up, v3.48.1).
param([Parameter(Mandatory)][string]$Out, [Parameter(Mandatory)][string]$Stop)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class WindowWatch {
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int obj, int child, uint thread, uint time);
  delegate bool EnumProc(IntPtr hwnd, IntPtr p);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x; public int y; }
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG m, IntPtr h, uint a, uint b, uint r);
  static readonly object Gate = new object();
  static readonly HashSet<IntPtr> Showing = new HashSet<IntPtr>();
  static StreamWriter W;
  static string Q(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.Append(' '); else b.Append(c); }
    return b.Append('"').ToString();
  }
  static void Seen(IntPtr h) {
    var cls = new StringBuilder(256); var title = new StringBuilder(512); uint pid;
    GetClassName(h, cls, 256); GetWindowText(h, title, 512); GetWindowThreadProcessId(h, out pid);
    string name = ""; try { name = Process.GetProcessById((int)pid).ProcessName; } catch { }
    long t = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    lock (Gate) { W.WriteLine("{\"t\":" + t + ",\"cls\":" + Q(cls.ToString()) + ",\"title\":" + Q(title.ToString()) + ",\"pid\":" + pid + ",\"name\":" + Q(name) + "}"); W.Flush(); }
  }
  public static void Run(string file, string stop) {
    W = new StreamWriter(file, false, new UTF8Encoding(false));
    bool first = true;
    EnumProc each = (h, p) => { if (IsWindowVisible(h)) Now.Add(h); return true; };
    WinEventProc proc = (hook, ev, h, obj, child, th, tm) => {
      if (obj != 0 || h == IntPtr.Zero || GetAncestor(h, 2) != h) return;
      lock (Gate) { if (!Showing.Add(h)) return; }
      Seen(h);
    };
    SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, proc, 0, 0, 0); // EVENT_OBJECT_SHOW, out of context
    while (!File.Exists(stop)) {
      MSG m; while (PeekMessage(out m, IntPtr.Zero, 0, 0, 1)) { }
      Now.Clear(); EnumWindows(each, IntPtr.Zero);
      foreach (var h in Now) { bool isNew; lock (Gate) isNew = Showing.Add(h); if (isNew && !first) Seen(h); }
      lock (Gate) Showing.IntersectWith(Now);
      if (first) { first = false; File.WriteAllText(file + ".ready", ""); }
      Thread.Sleep(3);
    }
    GC.KeepAlive(proc); W.Close();
  }
  static readonly HashSet<IntPtr> Now = new HashSet<IntPtr>();
}
'@
[WindowWatch]::Run($Out, $Stop)
