import { getConfig } from './shared.js'

const status = document.getElementById('status')
const { server } = await getConfig()
document.getElementById('open').href = server || 'options.html'
document.getElementById('save').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  status.textContent = 'Saving…'
  const r = await chrome.runtime.sendMessage({ type: 'save-tab', tabId: tab.id, note: document.getElementById('note').value })
  status.textContent = r?.ok ? 'Saved. Blipse is tagging it now.' : `Not saved: ${r?.error ?? 'unknown error'}`
})
