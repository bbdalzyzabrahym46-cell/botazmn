const http = require('http')
const dns = require('dns').promises
const fs = require('fs')
const path = require('path')
const mineflayer = require('mineflayer')
const mc = require('minecraft-protocol')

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
    run(s, bot, ['/gamemode creative', ...(s.skin ? ['/skin set ' + s.skin] : []), ...(s.hello ? [s.hello] : [])])
    s.limit = s.limit || setTimeout(() => {
      if (s.bye && s.bot?.entity) s.bot.chat(s.bye)
      s.limit = setTimeout(() => {
        stop(s)
        log(s, '⏹ البوت خرج. السبب: انتهت الجلسة')
      }, 2000)
    }, 60000 + Math.random() * 120000)
    s.jump = setInterval(() => {
      const key = s.cfgMove === 'walk' ? 'forward' : 'jump'
      if (s.cfgMove === 'none') return
      bot.setControlState(key, true)
      setTimeout(() => bot.setControlState(key, false), 500)
      if (key === 'forward') bot.look(Math.random() * 6.28, 0)
    }, s.wait * 1000)
    if (s.sneak) bot.setControlState('sneak', true)
    if (s.msg) s.chat = setInterval(() => { bot.chat(s.msg); log(s, 'رسالة البوت: ' + s.msg) }, s.every * 60000)
  })
  bot.on('messagestr', m => log(s, '💬 ' + m.slice(0, 150)))
  let replied = 0
  bot.on('chat', (who, m) => {
    if (!s.reply || who === bot.username || Date.now() - replied < 5000) return
    if (!String(m).toLowerCase().includes(bot.username.toLowerCase())) return
    replied = Date.now()
    bot.chat(s.reply)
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

// أوامر ثابتة بفاصل ثانيتين عشان ما ينطرد
function run (s, bot, list) {
  list.forEach((c, i) => setTimeout(() => { if (s.bot === bot && bot.entity) bot.chat(c) }, (i + 1) * 2000))
}

function room (s, d) {
  const r = ([3, 5, 7, 9].includes(Number(d.size)) ? Number(d.size) - 1 : 4) / 2
  const tall = Math.min(6, Math.max(3, Math.floor(Number(d.tall)) || 3))
  const bot = s.bot
  const x = Math.floor(bot.entity.position.x)
  const z = Math.floor(bot.entity.position.z)
  const y = (bot.game.minY ?? 0) + (bot.game.height ?? 256) - 8
  run(s, bot, ['/gamemode creative', `/fill ${x - r} ${y} ${z - r} ${x + r} ${y + tall + 1} ${z + r} bedrock hollow`, `/tp ${x}.5 ${y + 1} ${z}.5`])
}

function act (s, d) {
  const bot = s.bot
  if (d.act === 'day') bot.chat('/time set day')
  if (d.act === 'rain') bot.chat('/weather clear')
  if (d.act === 'come' && /^\w{3,16}$/.test(d.player)) bot.chat('/tp @s ' + d.player)
  if (d.act === 'info') log(s, `👥 اللاعبين: ${Object.keys(bot.players).join('، ')} | الصحة: ${Math.round(bot.health ?? 0)} | الجوع: ${bot.food ?? 0}`)
}

async function ping (res, url) {
  const host = String(url.searchParams.get('host') || '').toLowerCase()
  const port = Number(url.searchParams.get('port'))
  if (!/^[a-z0-9.-]{4,100}$/.test(host) || !host.includes('.') || !Number.isInteger(port) || port < 1 || port > 65535) return send(res, 400, { error: 'الايبي أو البورت غير صحيح' })
  try {
    const ip = (await dns.lookup(host, 4)).address
    if (/^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip)) return send(res, 400, { error: 'هذا العنوان غير مسموح' })
    const r = await Promise.race([mc.ping({ host: ip, port }), new Promise((ok, no) => setTimeout(no, 6000))])
    send(res, 200, { online: r.players?.online ?? 0, max: r.players?.max ?? 0, version: r.version?.name || '?', motd: text(r.description).replace(/§./g, '').slice(0, 150) })
  } catch {
    send(res, 200, { error: '🔴 السيرفر ما يرد، تأكد إنه شغّال' })
  }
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

  if (url.pathname === '/ping') return ping(res, url)

  if (req.method === 'POST' && url.pathname === '/start') {
    let body = ''
    req.on('data', c => { body += c; if (body.length > 1000) req.destroy() })
    req.on('end', async () => {
      let d
      try { d = JSON.parse(body) } catch { return send(res, 400, { error: 'بيانات غير صالحة' }) }
      const username = String(d.name || '').trim()
      const host = String(d.host || '').trim().toLowerCase()
      const port = Number(d.port)
      if (!/^\w{3,16}$/.test(username)) return send(res, 400, { error: 'اسم البوت: من 3 إلى 16 حرف إنجليزي أو رقم أو _' })
      if (!/^[a-z0-9.-]{4,100}$/.test(host) || !host.includes('.')) return send(res, 400, { error: 'ايبي السيرفر غير صحيح' })
      let ip = ''
      try { ip = (await dns.lookup(host, 4)).address } catch {}
      // نمنع العناوين الداخلية
      if (ip && /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip)) return send(res, 400, { error: 'هذا العنوان غير مسموح' })
      // بوت واحد لكل سيرفر عشان ما أحد يغرق سيرفر غيره بالبوتات
      if ([...sessions].some(([k, x]) => k !== id && x.cfg?.host === host && x.cfg?.port === port)) return send(res, 429, { error: 'فيه بوت شغال على هذا السيرفر' })
      if (!Number.isInteger(port) || port < 1 || port > 65535) return send(res, 400, { error: 'البورت غير صحيح' })
      const s = get(id)
      const running = [...sessions.values()].filter(x => x.cfg && x !== s).length
      if (running >= MAX_BOTS) return send(res, 429, { error: 'وصلنا الحد الأقصى للبوتات' })
      stop(s)
      s.cfg = { username, host, port }
      s.cfgMove = String(d.move || 'jump')
      const clean = v => String(v || '').replace(/^[\s/]+/, '').slice(0, 100)
      s.hello = clean(d.hello)
      s.bye = clean(d.bye)
      s.reply = clean(d.reply)
      s.sneak = !!d.sneak
      s.wait = Math.min(60, Math.max(5, Number(d.wait) || 15))
      s.skin = /^\w{3,16}$/.test(String(d.skin || '').trim()) ? String(d.skin).trim() : ''
      s.msg = String(d.msg || '').replace(/^[\s/]+/, '').slice(0, 100)
      s.every = Math.min(120, Math.max(1, Number(d.every) || 10))
      s.delay = 5
      connect(s)
      send(res, 200, { ok: true })
    })
    return
  }
  if (req.method === 'POST' && ['/say', '/room', '/act'].includes(url.pathname)) {
    let body = ''
    req.on('data', c => { body += c; if (body.length > 1000) req.destroy() })
    req.on('end', () => {
      const s = sessions.get(id)
      if (!s?.bot?.entity) return send(res, 409, { error: 'البوت مو داخل السيرفر' })
      if (Date.now() - (s.last || 0) < 3000) return send(res, 429, { error: 'انتظر ثواني' })
      s.last = Date.now()
      let d = {}
      try { d = JSON.parse(body) || {} } catch {}
      if (url.pathname === '/act') act(s, d)
      else if (url.pathname === '/room') room(s, d)
      else {
        const t = String(d.text || '').replace(/^[\s/]+/, '').slice(0, 100)
        if (t) s.bot.chat(t)
      }
      send(res, 200, { ok: true })
    })
    return
  }
  send(res, 404, { error: 'غير موجود' })
}).listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)))
