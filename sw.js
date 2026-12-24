const CACHE_NAME = 'financiero-familiar-v4'
const DB_NAME = 'financiero-familiar-sw'
const DB_VERSION = 1
const STORE = 'kv'
const APP_SCOPE = new URL('./', self.location.href)
const ROOT_URL = APP_SCOPE.href
const SCOPE_PATH = APP_SCOPE.pathname
const ICON = new URL('icons/icon-192.png', APP_SCOPE).href

const openDb = () => new Promise((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, DB_VERSION)
  request.onupgradeneeded = () => {
    const db = request.result
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const idbGet = async (key, fallback = null) => {
  try {
    const db = await openDb()
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key)
      req.onsuccess = () => resolve(req.result === undefined ? fallback : req.result)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return fallback
  }
}

const idbSet = async (key, value) => {
  try {
    const db = await openDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(value, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } catch {
    // Si IndexedDB no está disponible, las notificaciones de la página siguen funcionando.
  }
}

const toDateKey = (date = new Date()) => {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const formatMoney = (value) => Number(value || 0).toLocaleString('es-SV', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})

const isSavingsEvent = (ev) => {
  const tipo = String(ev?.tipo || '')
  if (tipo === 'ahorro') return true
  if (tipo.startsWith('personalizado:')) {
    return tipo.slice('personalizado:'.length).split(':')[0] === 'ahorro'
  }
  return false
}

const getDueToday = (eventos = []) => {
  const today = toDateKey(new Date())
  return eventos.filter((ev) => ev &&
    ev.recordatorio !== false &&
    ev.estado !== 'pagado' &&
    String(ev.fecha_vencimiento || '').slice(0, 10) === today)
}

const showDueNotifications = async (events = [], { force = false } = {}) => {
  const due = getDueToday(events)
  if (!due.length) return 0

  const today = toDateKey(new Date())
  const notified = await idbGet('notified', {})
  const map = notified && typeof notified === 'object' ? { ...notified } : {}
  let shown = 0

  for (const ev of due) {
    const idKey = String(ev.id)
    if (!force && map[idKey] === today) continue

    const savings = isSavingsEvent(ev)
    const title = savings ? 'Te toca ahorrar hoy' : 'Te toca pagar hoy'
    const body = `${ev.nombre_deuda || (savings ? 'Ahorro programado' : 'Pago programado')}: $${formatMoney(ev.cantidad)} · Diana $${formatMoney(ev.parte_diana)} · Mónica $${formatMoney(ev.parte_monica)}`

    try {
      await self.registration.showNotification(title, {
        body,
        tag: `recordatorio-${ev.id}-${today}`,
        renotify: true,
        icon: ICON,
        badge: ICON,
        vibrate: [200, 100, 200],
        data: { url: ROOT_URL, eventId: ev.id, type: savings ? 'ahorro' : 'pago' },
        actions: [{ action: 'abrir', title: 'Ver calendario' }]
      })
      map[idKey] = today
      shown += 1
    } catch {
      // El navegador puede rechazar la notificación si no hay permiso o está en segundo plano.
    }
  }

  await idbSet('notified', map)
  return shown
}

const syncReminders = async (events = []) => {
  await idbSet('events', Array.isArray(events) ? events : [])
}

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  const path = url.pathname.startsWith(SCOPE_PATH)
    ? '/' + url.pathname.slice(SCOPE_PATH.length)
    : url.pathname

  // Las rutas de desarrollo de Vite siempre van a la red para no romper HMR.
  if (
    path.startsWith('/src/') ||
    path.startsWith('/@') ||
    path.startsWith('/node_modules/') ||
    path.startsWith('/.vite/') ||
    path.includes('/@react-refresh') ||
    path.includes('/@vite/')
  ) return

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request)
        const cache = await caches.open(CACHE_NAME)
        cache.put(ROOT_URL, response.clone()).catch(() => {})
        return response
      } catch {
        const cache = await caches.open(CACHE_NAME)
        return (await cache.match(ROOT_URL)) || (await cache.match(new URL('index.html', APP_SCOPE).href)) || Response.error()
      }
    })())
    return
  }

  const esEstatico = path.startsWith('/assets/') ||
    path.startsWith('/icons/') ||
    path === '/manifest.webmanifest' ||
    path === '/favicon.svg'

  if (esEstatico) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME)
      const cached = await cache.match(request)
      if (cached) return cached
      try {
        const response = await fetch(request)
        if (response && response.ok) cache.put(request, response.clone()).catch(() => {})
        return response
      } catch {
        return cached || Response.error()
      }
    })())
  }
})

self.addEventListener('message', (event) => {
  const data = event.data || {}

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting()
    return
  }

  if (data.type === 'SYNC_REMINDERS') {
    event.waitUntil(syncReminders(data.events))
    return
  }

  if (data.type === 'CHECK_DUE') {
    event.waitUntil((async () => {
      await syncReminders(data.events)
      await showDueNotifications(data.events, { force: Boolean(data.force) })
    })())
  }
})

self.addEventListener('periodicsync', (event) => {
  if (event.tag !== 'recordatorios-financieros') return
  event.waitUntil((async () => {
    const events = await idbGet('events', [])
    await showDueNotifications(events)
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const action = event.action
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of all) {
      await client.focus()
      client.postMessage({ type: 'OPEN_CALENDAR', action })
      return
    }
    await self.clients.openWindow(ROOT_URL)
  })())
})
