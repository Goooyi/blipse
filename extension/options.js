const $ = (id) => document.getElementById(id)
const { server = '', token = '' } = await chrome.storage.local.get(['server', 'token'])
$('server').value = server
$('token').value = token
$('save').addEventListener('click', async () => {
  const s = $('server').value.trim().replace(/\/+$/, '')
  const t = $('token').value.trim()
  await chrome.storage.local.set({ server: s, token: t })
  try {
    const res = await fetch(`${s}/api/me`, { headers: { authorization: `Bearer ${t}` } })
    $('status').textContent = res.ok ? 'Connected.' : `Blipse answered ${res.status}. Check the token.`
  } catch (e) {
    $('status').textContent = `Could not reach ${s}: ${e.message}`
  }
})
