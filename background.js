// Open the side panel from action.onClicked rather than via
// setPanelBehavior(openPanelOnActionClick): a click that merely opens the
// panel is not an activeTab gesture, so the extension would never gain
// access to the clicked tab. Routing it through onClicked makes every icon
// click grant activeTab for that tab; the panel is notified so it can
// refresh a session it created back when the tab was unreadable.
// setPanelBehavior persists browser-side, so explicitly switch it off for
// installs that ran an older version.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel
    .open({ tabId: tab.id })
    .catch((e) => console.error('sidePanel.open failed:', e));
  // No receiver when the panel isn't open yet — that's fine.
  chrome.runtime.sendMessage({ type: 'REHEAT_INVOKED', tabId: tab.id }).catch(() => {});
});
