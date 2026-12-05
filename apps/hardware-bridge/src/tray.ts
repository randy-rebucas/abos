import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/**
 * A Windows notification-area icon, drawn by a small PowerShell script (no native modules). The
 * menu shows a pairing code and quits the bridge. The script talks to Node over stdin and stdout,
 * one line at a time: it writes "pair" or "quit"; Node writes "code 123456" or "status <text>".
 */
const SCRIPT = String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.SystemIcons]::Application
$icon.Text = 'ABOS hardware bridge'
$icon.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$pair = $menu.Items.Add('Pair a till...')
$pair.add_Click({ [Console]::Out.WriteLine('pair'); [Console]::Out.Flush() })
$quit = $menu.Items.Add('Quit')
$quit.add_Click({ [Console]::Out.WriteLine('quit'); [Console]::Out.Flush() })
$icon.ContextMenuStrip = $menu
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 250
$reader = [Console]::In
$task = $reader.ReadLineAsync()
$timer.add_Tick({
  if ($script:task.IsCompleted) {
    $line = $script:task.Result
    if ($null -eq $line) { $icon.Visible = $false; [System.Windows.Forms.Application]::Exit(); return }
    if ($line.StartsWith('code ')) {
      $code = $line.Substring(5)
      $icon.ShowBalloonTip(300000, 'Pair a till', "Enter $code in the till's printer settings. It works for 5 minutes.", 'Info')
      [System.Windows.Forms.MessageBox]::Show("Pairing code: $code" + [Environment]::NewLine + 'Enter it in the till within 5 minutes.', 'ABOS hardware bridge') | Out-Null
    } elseif ($line.StartsWith('status ')) {
      $text = $line.Substring(7)
      $icon.Text = $text.Substring(0, [Math]::Min(63, $text.Length))
    }
    $script:task = $reader.ReadLineAsync()
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
`;

export interface Tray {
  showCode(code: string): void;
  status(text: string): void;
  close(): void;
}

export function startTray(handlers: { pair: () => void; quit: () => void }): Tray | null {
  if (process.platform !== 'win32') return null;
  let child: ChildProcess;
  const file = join(tmpdir(), 'abos-hardware-bridge-tray.ps1');
  try {
    // UTF-8 with a BOM, so Windows PowerShell 5.1 reads it as UTF-8.
    writeFileSync(file, `\uFEFF${SCRIPT.replace(/\r?\n/g, '\r\n')}`, 'utf8');
    child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-STA',
        '-WindowStyle',
        'Hidden',
        '-File',
        file,
      ],
      { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true },
    );
  } catch {
    return null;
  }
  child.on('error', () => undefined);
  createInterface({ input: child.stdout! }).on('line', (line) => {
    if (line.trim() === 'pair') handlers.pair();
    if (line.trim() === 'quit') handlers.quit();
  });
  const write = (s: string) => {
    if (child.stdin?.writable) child.stdin.write(`${s}\r\n`);
  };
  return {
    showCode: (code) => write(`code ${code}`),
    status: (text) => write(`status ${text.replace(/[\r\n]/g, ' ')}`),
    close: () => {
      child.stdin?.end();
      child.kill();
    },
  };
}
