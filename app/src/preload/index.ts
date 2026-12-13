import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { LullApi } from '../api.ts';

function listen<T>(channel: string, listener: (value: T) => void) {
	const handler = (_event: IpcRendererEvent, value: T) => listener(value);
	ipcRenderer.on(channel, handler);
	return () => void ipcRenderer.off(channel, handler);
}

const api: LullApi = {
	call: (method, params) => ipcRenderer.invoke('lull:call', method, params),
	onEvent: (listener) => listen('lull:event', listener),
	onConnection: (listener) => listen('lull:connection', listener),
	connection: () => ipcRenderer.invoke('lull:connection'),
	startDaemon: () => ipcRenderer.invoke('lull:start'),
	openPath: (target) => ipcRenderer.invoke('lull:open', target),
	openLink: (url) => ipcRenderer.invoke('lull:open-link', url)
};

contextBridge.exposeInMainWorld('lull', api);
