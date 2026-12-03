/**
 * Tests for the helper process of the child watchdog (spec §19.6).
 *
 * The Windows helper must keep a hidden console: a detached `cmd.exe`
 * has no console, so the `ping` sleep step opens a new one and Windows 11
 * hands it to Windows Terminal as an extra terminal window.
 */
import { describe, expect, it } from 'vitest';
import { watchdogSpawnSpec } from '../../apps/desktop/src/main/services/childWatchdog';

describe('the watchdog helper', () => {
  it('keeps the Windows helper attached to its hidden console', () => {
    const spec = watchdogSpawnSpec(
      'win32',
      'C:\\tmp\\nova-watchdog\\watchdog.cmd',
      'C:\\tmp\\nova-watchdog\\heartbeat.txt',
      'C:\\tmp\\nova-watchdog\\children.pids',
    );

    expect(spec.command).toBe('cmd.exe');
    expect(spec.options.windowsHide).toBe(true);
    expect(spec.options.detached).toBe(false);
    expect(spec.options.stdio).toBe('ignore');
    expect(spec.args).toContain('C:\\tmp\\nova-watchdog\\watchdog.cmd');
  });

  it('detaches the POSIX helper so it survives the process group', () => {
    const spec = watchdogSpawnSpec(
      'linux',
      '/tmp/nova-watchdog/watchdog.sh',
      '/tmp/nova-watchdog/heartbeat.txt',
      '/tmp/nova-watchdog/children.pids',
    );

    expect(spec.command).toBe('/bin/sh');
    expect(spec.options.detached).toBe(true);
    expect(spec.options.stdio).toBe('ignore');
  });
});
