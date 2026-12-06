/**
 * Ordering guarantees of `WorkspaceService.open` (spec §7, §18.1).
 *
 * The renderer may start a task (or the agent may read the workspace) as soon
 * as `workspace:open` resolves. The active root must therefore be visible to
 * the main process before the promise settles — including while the recent
 * history file is still being written.
 *
 * A `close` that races an in-flight `open` is the only way the root can be
 * gone when `open` resolves; the result must then report the real state
 * (no workspace) instead of resurrecting the closed one.
 */
import { promises as fs, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ userDataDir: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => state.userDataDir },
  BrowserWindow: {
    getFocusedWindow: () => null,
    getAllWindows: () => [],
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
}));

import { WorkspaceService } from '../../apps/desktop/src/main/services/workspaceService';

const cleanups: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanups.push(dir);
  return dir;
}

/** Blocks the next recent-history write until the returned gate is released. */
function blockNextWrite(): { write: ReturnType<typeof vi.spyOn>; release: () => void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = vi
    .spyOn(fs, 'writeFile')
    .mockImplementationOnce(async () => {
      await gate;
    });
  return { write, release };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of cleanups.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('WorkspaceService.open ordering', () => {
  it('sets the active root before the promise settles, even mid-persistence', async () => {
    const workspaceDir = makeDir('nova-open-ws-');
    state.userDataDir = makeDir('nova-open-userdata-');
    const { write, release } = blockNextWrite();
    const service = new WorkspaceService();

    const openPromise = service.open(workspaceDir);
    await vi.waitFor(() => expect(write).toHaveBeenCalled());

    const expected = realpathSync(workspaceDir);
    // Visible to the task/terminal services before the promise resolves.
    expect(service.getActiveRoot()).toBe(expected);

    let settled = false;
    void openPromise.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    release();
    const result = await openPromise;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value?.rootPath).toBe(expected);
    }
    expect(service.getActiveRoot()).toBe(expected);
  });

  it('does not report an open workspace when a close races the persistence', async () => {
    const workspaceDir = makeDir('nova-open-ws-');
    state.userDataDir = makeDir('nova-open-userdata-');
    const { write, release } = blockNextWrite();
    const service = new WorkspaceService();

    const openPromise = service.open(workspaceDir);
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    service.close();
    expect(service.getActiveRoot()).toBeNull();

    release();
    const result = await openPromise;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBeNull();
    }
    expect(service.getActiveRoot()).toBeNull();
  });
});
