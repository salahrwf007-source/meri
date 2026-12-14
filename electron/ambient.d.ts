export declare const app: {
  setName: (name: string) => void;
  requestSingleInstanceLock: () => boolean;
  getPath: (name: string) => string;
  whenReady: () => Promise<void>;
  quit: () => void;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
};

export declare class BrowserWindow {
  static getAllWindows: () => BrowserWindow[];
  constructor(options: Record<string, unknown>);
  loadURL: (url: string) => Promise<void>;
  loadFile: (filePath: string) => Promise<void>;
  isMinimized: () => boolean;
  isDestroyed: () => boolean;
  restore: () => void;
  focus: () => void;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  webContents: {
    send: (channel: string, ...args: unknown[]) => void;
    setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'deny' | 'allow' }) => void;
  };
}

export declare const contextBridge: {
  exposeInMainWorld: (apiKey: string, api: unknown) => void;
};

export declare const ipcRenderer: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: (_event: unknown, ...args: unknown[]) => void) => void;
  removeListener: (channel: string, listener: (_event: unknown, ...args: unknown[]) => void) => void;
};

export declare const ipcMain: {
  handle: (channel: string, listener: (_event: unknown, ...args: any[]) => unknown) => void;
};

export declare const dialog: {
  showOpenDialog: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
};

export declare const shell: {
  showItemInFolder: (fullPath: string) => void;
};
