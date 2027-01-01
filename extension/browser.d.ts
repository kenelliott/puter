// Scripting and Facebook host access are optional and requested together on the seller's click.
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
  permissions: {
    request(options: { permissions: ['downloads'] } |
      { permissions: ['scripting']; origins: ['https://www.facebook.com/*'] }): Promise<boolean>
  }
  downloads: {
    download(options: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }): Promise<number>
    search(query: { id: number }): Promise<{ state: 'in_progress' | 'complete' | 'interrupted' }[]>
    show(id: number): void
  }
  sidePanel: { setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void> }
  scripting: {
    executeScript<T, R>(options: {
      target: { tabId: number }; func: (values: T) => Promise<R>; args: [T]
    }): Promise<{ result?: R }[]>
  }
  tabs: {
    query(options: { active: true; currentWindow: true }): Promise<{ id?: number; url?: string }[]>
    onActivated: BrowserEvent<[{ tabId: number; windowId: number }]>
    onUpdated: BrowserEvent<[number, { status?: string }]>
    onRemoved: BrowserEvent<[number]>
  }
}
