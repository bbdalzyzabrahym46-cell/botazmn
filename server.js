const http = require('http')
const fs = require('fs')
const path = require('path')
const mineflayer = require('mineflayer')

const MAX_BOTS = 10
let day = ''
const visitors = new Set()
const sessions = new Map() // id -> { bot, cfg, logs, clients, timer, jump }

function get (id) {
  if (!sessions.has(id)) sessions.set(id, { logs: [], clients: new Set() })
  return sessions.get(id)
}

function log (s, msg) {
  const line = `[${new Date().toLocaleTimeString('en-GB')}] ${msg}`
  s.logs.push(line)
  if (s.logs.length > 200) s.logs.shift()
  for (const res of s.clients) res.write(`data: ${JSON.stringify(line)}\n\n`)
}

// سبب الطرد يجي أحيانا ككائن، نطلع منه النص
function text (r) {
  if (typeof r === 'string') {
    try { return text(JSON.parse(r)) || r } catch { return r }
  }
  if (Array.isArray(r)) return r.map(text).join('')
  if (r && typeof r === 'object') {
    if ('type' in r && 'value' in r) return text(r.value)
    return ['text', 'translate', 'extra', ''].map(k => k in r ? text(r[k]) : '').join('')
  }
  return ''
}

function connect (s) {
  if (!s.cfg) return
  log(s, `جاري دخول البوت ${s.cfg.username} ...`)
  let bot
  try {
    bot = mineflayer.createBot({ ...s.cfg, auth: 'offline', hideErrors: true })
  } catch (e) {
    log(s, 'خطأ: ' + e.message)
    return retry(s)
  }
  s.bot = bot
  let reason = ''
  bot.once('spawn', () => {
    log(s, '✅ البوت دخل السيرفر')
    s.limit = s.limit || setTimeout(() => {
      stop(s)
      log(s, '⏹ البوت خرج. السبب: انتهت الجلسة')
    }, 60000 + Math.random() * 120000)
    s.jump = setInterval(() => {
      const key = s.cfgMove === 'walk' ? 'forward' : 'jump'
      if (s.cfgMove === 'none') return
      bot.setControlState(key, true)
      setTimeout(() => bot.setControlState(key, false), 500)
      if (key === 'forward') bot.look(Math.random() * 6.28, 0)
    }, 45000)
    if (s.msg) s.chat = setInterval(() => { bot.chat(s.msg); log(s, 'رسالة البوت: ' + s.msg) }, s.every * 60000)
  })
  bot.on('kicked', r => { reason = 'انطرد: ' + text(r) })
  bot.on('error', e => { reason = 'خطأ: ' + (e.message || e.code) })
  bot.once('end', r => {
    clearInterval(s.jump)
    clearInterval(s.chat)
    if (s.bot !== bot) return // تم إيقافه من الزر
    log(s, `❌ البوت خرج. السبب: ${reason || r}`)
    retry(s)
  })
}

function retry (s) {
  log(s, `إعادة المحاولة بعد ${s.delay} ثانية`)
  s.timer = setTimeout(() => connect(s), s.delay * 1000)
}

function stop (s) {
  clearTimeout(s.timer)
  clearTimeout(s.limit)
  s.limit = null
  clearInterval(s.jump)
  clearInterval(s.chat)
  const bot = s.bot
  s.bot = null
  s.cfg = null
  if (bot) { try { bot.quit() } catch {} }
}

function send (res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const id = url.searchParams.get('id') || ''

  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res)
  }
  if (!/^[a-z0-9-]{8,40}$/.test(id)) return send(res, 400, { error: 'طلب غير صالح' })

  if (url.pathname === '/visit') {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' })
    if (day !== today) { day = today; visitors.clear() }
    if (visitors.size < 100000) visitors.add(id)
    return send(res, 200, { count: visitors.size })
  }

  if (url.pathname === '/events') {
    const s = get(id)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write('event: reset\ndata: 1\n\n')
    s.logs.forEach(l => res.write(`data: ${JSON.stringify(l)}\n\n`))
    s.clients.add(res)
    req.on('close', () => s.clients.delete(res))
    return
  }

  if (req.method === 'POST' && url.pathname === '/stop') {
    const s = get(id)
    stop(s)
    log(s, '⏹ تم إيقاف البوت')
    return send(res, 200, { ok: true })
  }

  if (req.method === 'POST' && url.pathname === '/start') {
    let body = ''
    req.on('data', c => { body += c; if (body.length > 1000) req.destroy() })
    req.on('end', () => {
      let d
      try { d = JSON.parse(body) } catch { return send(res, 400, { error: 'بيانات غير صالحة' }) }
      const username = String(d.name || '').trim()
      const host = String(d.host || '').trim().toLowerCase()
      const port = Number(d.port)
      if (!/^\w{3,16}$/.test(username)) return send(res, 400, { error: 'اسم البوت: من 3 إلى 16 حرف إنجليزي أو رقم أو _' })
      if (!/^[a-z0-9-]+\.aternos\.(me|host)$/.test(host)) return send(res, 400, { error: 'اكتب ايبي أترنوس، مثل name.aternos.me' })
      if (!Number.isInteger(port) || port < 1 || port > 65535) return send(res, 400, { error: 'البورت غير صحيح' })
      const s = get(id)
      const running = [...sessions.values()].filter(x => x.cfg && x !== s).length
      if (running >= MAX_BOTS) return send(res, 429, { error: 'وصلنا الحد الأقصى للبوتات' })
      stop(s)
      s.cfg = { username, host, port }
      s.cfgMove = String(d.move || 'jump')
      s.msg = String(d.msg || '').replace(/^[\s/]+/, '').slice(0, 100)
      s.every = Math.min(120, Math.max(1, Number(d.every) || 10))
      s.delay = d.fast ? 15 : 30
      connect(s)
      send(res, 200, { ok: true })
    })
    return
  }
  send(res, 404, { error: 'غير موجود' })
}).listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)))
