// Service worker: otwieranie panelu ikoną i flaga zbierania logów/kliknięć,
// włączona tylko wtedy, gdy panel boczny jest otwarty (połączenie przez port).

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

let openPanels = 0;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'uifb-panel') return;
  openPanels++;
  chrome.storage.local.set({ uifbCollect: true });
  port.onDisconnect.addListener(() => {
    openPanels = Math.max(0, openPanels - 1);
    if (openPanels === 0) chrome.storage.local.set({ uifbCollect: false });
  });
});
