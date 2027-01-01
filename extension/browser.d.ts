// Minimal declarations for the MV3 APIs used by this panel. No tab URL or page content access.
type BrowserEvent<Args extends unknown[]> = {
  addListener(listener: (...args: Args) => void): void
  removeListener(listener: (...args: Args) => void): void
}
declare const chrome: {
  runtime: {
    id: string
    getURL(path: string): string
    sendMessage(value: unknown): Promise<{ status: number; data?: unknown }>
    onMessage: BrowserEvent<[unknown, { id?: string; url?: string }, (result: unknown) => void]>
  }
  storage: { session: {
    get(key: string): Promise<{ token?: string }>
    set(values: { token: string }): Promise<void>
    remove(key: string): Promise<void>
  } }
  sidePanel: { setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void> }
  tabs: {
    query(options: { active: true; currentWindow: true }): Promise<{ id?: number }[]>
    onActivated: BrowserEvent<[{ tabId: number; windowId: number }]>
    onUpdated: BrowserEvent<[number, { status?: string }]>
    onRemoved: BrowserEvent<[number]>
  }
}
