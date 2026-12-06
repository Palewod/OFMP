const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

async function suppressNativeSystemMenu(win, platform = process.platform) {
  if (platform !== 'win32' || !win?.getNativeWindowHandle) return false;
  const handle = win.getNativeWindowHandle(),
    value = process.arch === 'x64' ? handle.readBigUInt64LE(0).toString() : String(handle.readUInt32LE(0));
  if (!/^\d+$/.test(value) || value === '0') return false;

  // A frameless Electron window still receives Alt+Space as a native
  // WM_SYSCOMMAND on Windows before Chromium can report the keyup to the
  // renderer. This application owns its title-bar actions, so remove the
  // native system-menu style that captures that chord.
  const script = `
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Runtime.InteropServices;
public static class OfmpWindowStyle {
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW", SetLastError=true)]
  public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW", SetLastError=true)]
  public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr value);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
'@
Add-Type -TypeDefinition $source -Language CSharp
$hWnd = [IntPtr]::new([Int64]${value})
$style = [OfmpWindowStyle]::GetWindowLongPtr($hWnd, -16).ToInt64()
[void][OfmpWindowStyle]::SetWindowLongPtr($hWnd, -16, [IntPtr]::new($style -band (-bnot 0x80000)))
if (-not [OfmpWindowStyle]::SetWindowPos($hWnd, [IntPtr]::Zero, 0, 0, 0, 0, 0x37)) { exit 1 }
`;
  // Run asynchronously. SetWindowPos(SWP_FRAMECHANGED) synchronously sends
  // window messages; blocking Electron's main thread while waiting for that
  // PowerShell process deadlocks the message round-trip on Windows.
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 1024,
  });
  return true;
}

module.exports = { suppressNativeSystemMenu };
