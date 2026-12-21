import { dataUrlToBlob, shrink, upload } from './shared.js'

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'image', title: 'Save image to Blipse', contexts: ['image'] })
  chrome.contextMenus.create({ id: 'video', title: 'Save video to Blipse', contexts: ['video'] })
  chrome.contextMenus.create({ id: 'page', title: 'Save this page to Blipse', contexts: ['page', 'link', 'selection'] })
})

const flash = async (tabId, text, color) => {
  await chrome.action.setBadgeBackgroundColor({ color, tabId }).catch(() => {})
  await chrome.action.setBadgeText({ text, tabId }).catch(() => {})
  setTimeout(() => chrome.action.setBadgeText({ text: '', tabId }).catch(() => {}), 4000)
}

/** Read what the signed-in page itself shows: title, og:image and the main text of a post. */
const readPage = async (tabId) => {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const meta = (p) => document.querySelector(`meta[property="${p}"], meta[name="${p}"]`)?.getAttribute('content') || ''
        const article = document.querySelector('article')
        return {
          title: meta('og:title') || document.title,
          image: meta('og:image') || meta('twitter:image'),
          text: (article?.innerText || meta('og:description') || '').slice(0, 600),
        }
      },
    })
    return result
  } catch {
    return { title: '', image: '', text: '' }
  }
}

const screenshot = async (windowId) => dataUrlToBlob(await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 88 }))

const fetchMedia = async (url) => {
  if (!/^https?:/.test(url)) return null
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) return null
  const blob = await res.blob()
  if (!blob.type.startsWith('image/') && !blob.type.startsWith('video/')) return null
  return blob
}

export const saveFromTab = async (tab, info = {}, note = '') => {
  const page = await readPage(tab.id)
  const fields = { page_url: tab.url, title: page.title || tab.title, note: [note, page.text && `Post text: ${page.text}`].filter(Boolean).join('\n\n') }
  if (info.menuItemId === 'image' && info.srcUrl) {
    const blob = (await fetchMedia(info.srcUrl)) ?? (await screenshot(tab.windowId))
    const s = await shrink(blob)
    return upload({ blob: s.blob, fields: { ...fields, source_url: info.srcUrl, width: s.width, height: s.height } })
  }
  if (info.menuItemId === 'video') {
    const shot = (await shrink(await screenshot(tab.windowId), 1280)).blob
    const video = info.srcUrl ? await fetchMedia(info.srcUrl).catch(() => null) : null
    if (video && video.size <= 20 * 1024 * 1024) return upload({ blob: video, poster: shot, fields: { ...fields, source_url: info.srcUrl } })
    // Streamed videos (blob: URLs on X, Instagram, TikTok) cannot be downloaded: keep a still instead.
    return upload({ blob: shot, fields: { ...fields, note: [fields.note, '(still from a streamed video)'].filter(Boolean).join('\n') } })
  }
  // Whole page: its preview image if it has one, else what is on screen.
  const og = page.image ? await fetchMedia(page.image).catch(() => null) : null
  const s = await shrink(og ?? (await screenshot(tab.windowId)))
  return upload({ blob: s.blob, fields: { ...fields, source_url: og ? page.image : '', width: s.width, height: s.height } })
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return
  await flash(tab.id, '…', '#888888')
  try {
    await saveFromTab(tab, info)
    await flash(tab.id, '✓', '#2e9d5b')
  } catch (e) {
    console.error(e)
    await flash(tab.id, '!', '#d93025')
  }
})

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'save-tab') return
  chrome.tabs.get(msg.tabId).then((tab) =>
    saveFromTab(tab, {}, msg.note).then(
      (item) => reply({ ok: true, item }),
      (e) => reply({ ok: false, error: String(e.message || e) }),
    ),
  )
  return true
})
