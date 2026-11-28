import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("nexoDesktop", Object.freeze({
  isDesktop: true,
  close: () => ipcRenderer.invoke("desktop:close"),
  getStatus: () => ipcRenderer.invoke("desktop:status"),
  retry: () => ipcRenderer.invoke("desktop:retry"),
  reauth: () => ipcRenderer.invoke("desktop:reauth"),
  openWhatsAppWeb: (slotCode, bounds) => ipcRenderer.invoke("whatsapp-web:open", { slotCode, bounds }),
  closeWhatsAppWeb: (slotCode) => ipcRenderer.invoke("whatsapp-web:close", slotCode),
  onWhatsAppWebStatus: (listener) => {
    const handler = (_event, status) => listener(status);
    ipcRenderer.on("whatsapp-web:status", handler);
    return () => ipcRenderer.removeListener("whatsapp-web:status", handler);
  },
}));
