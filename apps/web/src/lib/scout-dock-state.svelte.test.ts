import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LAYOUT_EVENT } from './prefs';
import {
  DOCK_KEY,
  closeDock,
  dock,
  dockShown,
  initDock,
  openDock,
  resetDock,
  undock,
} from './scout-dock-state.svelte';

// The panel itself is another module, fetched on demand; here it is a stub that counts.
const mountDock = vi.fn();
vi.mock('./scout-dock', () => ({ mountDock: () => mountDock() }));

// The same storage dodge prefs.test.ts documents: Node defines a throwing localStorage.
let store: Map<string, string>;
// What the window has room for, by the query asked.
let room: { column: boolean; roomy: boolean };
let listeners: Map<string, () => void>;

function stubWindow(): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      get matches() {
        if (query === '(min-width: 80rem)') return room.column;
        if (query === '(min-width: 90rem)') return room.roomy;
        return false;
      },
      addEventListener: (_: string, listener: () => void) => void listeners.set(query, listener),
    })),
  );
}

/** The window crossed a width: change what it has room for and tell whoever asked. */
function resize(next: { column: boolean; roomy: boolean }): void {
  room = next;
  for (const listener of listeners.values()) listener();
}

const root = () => document.documentElement;

beforeEach(() => {
  store = new Map();
  listeners = new Map();
  room = { column: true, roomy: true };
  mountDock.mockClear();
  stubWindow();
  for (const name of ['data-scout', 'data-rail', 'data-split']) root().removeAttribute(name);
  resetDock();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('on a window with room for the column', () => {
  it('opening docks: the choice is kept, the layout is told, the panel is fetched', async () => {
    const layout = vi.fn();
    document.addEventListener(LAYOUT_EVENT, layout);
    initDock();
    openDock();
    expect(dock.docked).toBe(true);
    expect(dock.sheet).toBe(false);
    expect(dockShown()).toBe(true);
    expect(store.get(DOCK_KEY)).toBe('1');
    expect(root().dataset.scout).toBe('docked');
    expect(root().dataset.rail).toBe('collapsed');
    expect(layout).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(mountDock).toHaveBeenCalledTimes(1));
    document.removeEventListener(LAYOUT_EVENT, layout);
  });

  it('each request asks for the cursor, and the panel is fetched once', async () => {
    initDock();
    openDock();
    openDock();
    openDock();
    expect(dock.focus).toBe(3);
    await vi.waitFor(() => expect(mountDock).toHaveBeenCalled());
    expect(mountDock).toHaveBeenCalledTimes(1);
  });

  it('closing gives the layout back and forgets the choice', () => {
    initDock();
    openDock();
    closeDock();
    expect(dock.docked).toBe(false);
    expect(dockShown()).toBe(false);
    expect(store.has(DOCK_KEY)).toBe(false);
    expect(root().dataset.scout).toBeUndefined();
    expect(root().hasAttribute('data-rail')).toBe(false);
  });

  it('undocking also sends the conversation back to the search field', () => {
    initDock();
    openDock();
    undock();
    expect(dock.docked).toBe(false);
    expect(dock.reveal).toBe(1);
  });

  it('closing leaves the search field alone', () => {
    initDock();
    openDock();
    closeDock();
    expect(dock.reveal).toBe(0);
  });

  it('the preview pane stays while there is room for three columns', () => {
    root().setAttribute('data-split', 'on');
    initDock();
    openDock();
    expect(root().dataset.split).toBe('on');
  });

  it('and steps aside where there is not', () => {
    room = { column: true, roomy: false };
    initDock();
    openDock();
    expect(root().hasAttribute('data-split')).toBe(false);
    closeDock();
    expect(root().dataset.split).toBe('on');
  });
});

describe('a page that opens with the choice already made', () => {
  it('fetches the panel without being asked, and takes no cursor', async () => {
    // What the pre-paint script leaves on <html> for a stored choice.
    store.set(DOCK_KEY, '1');
    root().dataset.scout = 'docked';
    initDock();
    expect(dock.docked).toBe(true);
    expect(dock.focus).toBe(0);
    expect(dockShown()).toBe(true);
    await vi.waitFor(() => expect(mountDock).toHaveBeenCalledTimes(1));
  });

  it('fetches nothing on a window with no room for it, and keeps the choice', async () => {
    room = { column: false, roomy: false };
    store.set(DOCK_KEY, '1');
    root().dataset.scout = 'docked';
    initDock();
    expect(dock.docked).toBe(true);
    expect(dockShown()).toBe(false);
    await Promise.resolve();
    expect(mountDock).not.toHaveBeenCalled();
    expect(store.get(DOCK_KEY)).toBe('1');
  });
});

describe('on a window with no room for the column', () => {
  beforeEach(() => {
    room = { column: false, roomy: false };
  });

  it('opening raises a sheet and stores nothing', async () => {
    initDock();
    openDock();
    expect(dock.sheet).toBe(true);
    expect(dock.docked).toBe(false);
    expect(dockShown()).toBe(true);
    expect(store.has(DOCK_KEY)).toBe(false);
    expect(root().dataset.scout).toBeUndefined();
    await vi.waitFor(() => expect(mountDock).toHaveBeenCalledTimes(1));
  });

  it('closing lowers the sheet', () => {
    initDock();
    openDock();
    closeDock();
    expect(dock.sheet).toBe(false);
    expect(dockShown()).toBe(false);
  });

  it('closing the sheet leaves a column chosen on a wider window chosen', () => {
    store.set(DOCK_KEY, '1');
    root().dataset.scout = 'docked';
    initDock();
    openDock();
    closeDock();
    expect(dock.docked).toBe(true);
    expect(store.get(DOCK_KEY)).toBe('1');
  });
});

describe('when the window changes width', () => {
  it('a docked column gives the layout back below 80rem and takes it again above', () => {
    root().setAttribute('data-split', 'on');
    initDock();
    openDock();
    resize({ column: false, roomy: false });
    expect(dockShown()).toBe(false);
    expect(dock.sheet).toBe(false);
    expect(root().hasAttribute('data-rail')).toBe(false);
    expect(root().dataset.split).toBe('on');
    resize({ column: true, roomy: false });
    expect(dockShown()).toBe(true);
    expect(root().dataset.rail).toBe('collapsed');
    expect(root().hasAttribute('data-split')).toBe(false);
    resize({ column: true, roomy: true });
    expect(root().dataset.split).toBe('on');
  });

  it('a sheet does not stay up over a window that now has room for the column', () => {
    room = { column: false, roomy: false };
    initDock();
    openDock();
    resize({ column: true, roomy: true });
    expect(dock.sheet).toBe(false);
    expect(dockShown()).toBe(false);
  });
});

describe('when the panel cannot be fetched', () => {
  it('nothing claims to be open, and the next press tries again', async () => {
    mountDock.mockImplementationOnce(() => {
      throw new Error('chunk failed');
    });
    initDock();
    openDock();
    await vi.waitFor(() => expect(dock.docked).toBe(false));
    expect(root().dataset.scout).toBeUndefined();
    expect(store.has(DOCK_KEY)).toBe(false);
    openDock();
    await vi.waitFor(() => expect(mountDock).toHaveBeenCalledTimes(2));
    expect(dock.docked).toBe(true);
  });
});
