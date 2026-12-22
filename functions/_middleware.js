// Mood diary backend on Cloudflare Pages Functions (moved from Vercel 2026-12-22,
// Vercel deployment was disabled with 402 DEPLOYMENT_DISABLED).
// Data lives in the public GitHub repo; reads work without secrets via raw URLs.
// Writes need env GITHUB_TOKEN + EDIT_PASSWORD set in Cloudflare Pages settings.
// Until those are set, write requests fall back to the old Netlify deployment
// (which still has the env vars) for the endpoints it supports.
import { vapidKeys, sendPush, b64u } from './push.js';

const OWNER = 'zuizuiy0039-sketch';
const REPO = 'mood-diary-app';
const BRANCH = 'main';
const NETLIFY = 'https://mood-diary-app.netlify.app';
const SITE_URL = 'https://mood-diary-app.pages.dev';
const PATHS = {
  entries: 'data/entries.json', likes: 'data/likes.json', photos: 'data/photos.json',
  baby: 'data/baby.json', goods: 'data/goods.json', food: 'data/food.json',
  scenery: 'data/scenery.json', foodmap: 'data/foodmap.json',
  rssStats: 'data/rss-stats.json', visitStats: 'data/visit-stats.json',
  guestbook: 'data/guestbook.json', journal: 'data/journal.json',
  journalComments: 'data/journal-comments.json', entryComments: 'data/entry-comments.json',
  checklist: 'data/checklist.json', subs: 'data/push-subscriptions.json',
};
const MOODS = ['超开心', '很开心', '开心', '平静', '有点累', '困困的', '有点低落', '烦躁', '感动'];
const BABY_KINDS = ['喂奶', '换尿布', '睡觉', '玩耍', '日记', '成长记录'];
const CHECKLIST_IDS = new Set([15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84,85,86,87].map(String));
const BGM_BVIDS = new Set(['BV1d4411N7zD','BV1Sy4y1R75J','BV1iR4y127wd','BV1Zv4y1B71T','BV1UM4y187WJ','BV1cw411s7DH','BV1Um4y1L7EH','BV1S34y1K7uV','BV1i14y117hX','BV1T7411x78Y','BV1ve411y7HD','BV1jv41147tS','BV19CqsBSE5r','BV1cY41117NG','BV1de4y1S73F','BV1RD4y177gq','BV12UW3zQEdZ','BV1M4411K7xk','BV1ycFwz8Esw','BV16p4y1o7ge','BV12hBDBmEDN','BV12HxgefErZ','BV1KNVVzeEyh','BV1P1421q7Qj','BV1oFxRzwExL','BV14As16NEgy','BV1q7PDeME6g','BV1Gi2vBBE6y','BV17QEe63EGE','BV1QBhszHEyj','BV154K86ZEMV','BV1bs411Z7qB','BV18q9YByEJx','BV1RT411F7zi','BV1Kv42127E4','BV1TQ486PE8u','BV1ppCtzVE5B','BV1FDAHeFEyg','BV1dg4y1j7Eg','BV1Pr4y1X7Dv']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const json = (data, status = 200) => new Response(JSON.stringify(data),
  { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const todayJST = () => {
  const n = new Date(Date.now() + 9 * 3600 * 1000);
  return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}`;
};
const sortEntries = (a) => [...a].sort((x, y) => String(y.date).localeCompare(String(x.date)));
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const b64encode = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const b64decode = (str) => {
  const bin = atob(str.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

// ---------- GitHub storage ----------
const cache = new Map();
async function ghRead(env, filePath, fallback) {
  const c = cache.get(filePath);
  if (c && Date.now() - c.at < 30000) return c;
  let data, sha = null;
  if (env.GITHUB_TOKEN) {
    const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${BRANCH}`,
      { headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mood-diary-app' } });
    if (res.status === 404) data = fallback;
    else if (!res.ok) throw new Error('gh read ' + res.status);
    else {
      const body = await res.json();
      sha = body.sha;
      data = JSON.parse(new TextDecoder().decode(b64decode(body.content || '')));
    }
  } else {
    const res = await fetch(`https://raw.githubusercontent.com/${OWNER}/Mood-diary-app/${BRANCH}/${filePath}`,
      { headers: { 'User-Agent': 'mood-diary-app' }, cf: { cacheTtl: 30 } });
    if (res.status === 404) data = fallback;
    else if (!res.ok) throw new Error('raw read ' + res.status);
    else data = await res.json();
  }
  const out = { data, sha, at: Date.now() };
  cache.set(filePath, out);
  return out;
}
async function ghWrite(env, filePath, data, message) {
  // re-read for fresh sha, then write; retry once on sha conflict
  for (let attempt = 0; attempt < 2; attempt++) {
    cache.delete(filePath);
    const { sha } = await ghRead(env, filePath, null);
    const payload = { message, content: b64encode(new TextEncoder().encode(JSON.stringify(data, null, 2))), branch: BRANCH };
    if (sha) payload.sha = sha;
    const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mood-diary-app', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) { cache.set(filePath, { data, sha: null, at: Date.now() }); return; }
    if (res.status !== 409 && res.status !== 422) throw new Error('gh write ' + res.status);
  }
  throw new Error('gh write conflict');
}
async function ghWriteFile(env, filePath, bytes, message) {
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mood-diary-app', 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: b64encode(bytes), branch: BRANCH }),
  });
  if (!res.ok) throw new Error('gh file write ' + res.status);
}
async function saveImage(env, dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) { const e = new Error('bad_image'); e.code = 'bad_image'; throw e; }
  const bytes = b64decode(m[2]);
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) { const e = new Error('too_large'); e.code = 'too_large'; throw e; }
  const name = newId() + '.' + (m[1] === 'png' ? 'png' : 'jpg');
  await ghWriteFile(env, 'photos/' + name, bytes, '上传照片 ' + name);
  return `https://raw.githubusercontent.com/${OWNER}/Mood-diary-app/${BRANCH}/photos/${name}`;
}
async function resolveVideoUrl(url) {
  if (!url || !/b23\.tv/i.test(url)) return url;
  try {
    const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' } });
    const m = (r.url || '').match(/(BV[0-9A-Za-z]+)/) || (r.url || '').match(/av(\d+)/i);
    if (m) return 'https://www.bilibili.com/video/' + (m[1].startsWith('BV') ? m[1] : 'av' + m[1]);
  } catch (e) {}
  return url;
}
async function sendPushToAll(env, entry, label) {
  try {
    const vapid = await vapidKeys(env.EDIT_PASSWORD);
    if (!vapid || !env.GITHUB_TOKEN) return;
    const { data } = await ghRead(env, PATHS.subs, []);
    const list = Array.isArray(data) ? data : [];
    if (!list.length) return;
    const payload = JSON.stringify({
      title: 'YANG 更新了' + (label || '心情') + ' 💗',
      body: (entry.mood ? entry.mood + ' ' : '') + (entry.kind ? entry.kind + ' ' : '') +
        (entry.text || (entry.photo ? '发了一张照片' : (entry.videoUrl ? '发了一个视频' : ''))),
      url: '/',
    });
    const dead = [], results = [];
    await Promise.all(list.map(async (s) => {
      try {
        const status = await sendPush(vapid, s, payload);
        results.push({ ok: status < 300, status });
        if (status === 404 || status === 410) dead.push(s.endpoint);
      } catch (e) { results.push({ ok: false, status: null }); }
    }));
    await ghWrite(env, 'data/push-debug.json',
      { at: new Date().toISOString(), label: label || '心情', attempted: results.length, ok: results.filter(r => r.ok).length, results },
      '记录推送结果').catch(() => {});
    if (dead.length) {
      const kept = list.filter(s => !dead.includes(s.endpoint));
      await ghWrite(env, PATHS.subs, kept, '清理失效推送订阅').catch(() => {});
    }
  } catch (e) {}
}

// rate limit buckets (per isolate, good enough)
const hits = new Map();
function tooFast(ip, key, windowMs, max = 1) {
  const k = key + '|' + ip, now = Date.now();
  const arr = (hits.get(k) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { hits.set(k, arr); return true; }
  arr.push(now); hits.set(k, arr); return false;
}

// ---------- fallback proxy to old Netlify backend (until env vars are set here) ----------
async function proxyNetlify(context, url) {
  const headers = new Headers(context.request.headers);
  headers.set('x-original-host', url.host);
  const ip = context.request.headers.get('cf-connecting-ip') || '';
  if (ip) headers.set('x-forwarded-for', ip);
  const init = { method: context.request.method, headers, redirect: 'manual' };
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') init.body = await context.request.clone().arrayBuffer();
  const res = await fetch(NETLIFY + url.pathname + url.search, init);
  return new Response(res.body, { status: res.status, headers: res.headers });
}
// endpoints the old Netlify deployment supports (checked 2026-12-22)
const NETLIFY_OK = new Set(['/api/entries','/api/baby','/api/food','/api/scenery','/api/goods','/api/journal',
  '/api/journal-comments','/api/foodmap','/api/like','/api/guestbook','/api/photos','/api/photos/delete',
  '/api/delete-entry','/api/visit','/rss.xml']);

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const p = url.pathname;
  const method = request.method;
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const hasSecrets = !!(env.GITHUB_TOKEN && env.EDIT_PASSWORD);
  const body = async () => { try { return await request.clone().json(); } catch (e) { return {}; } };

  const isApi = p.startsWith('/api/') || p === '/vapid-public-key' || p === '/rss.xml' ||
    p === '/dog.webp' || p === '/xmas-scene.webp' || p === '/roppongi.mp4' || p === '/snow.mp4' ||
    p === '/apple-touch-icon.png' || p.startsWith('/icon-') || p === '/og-image.jpg' ||
    p === '/robots.txt' || p === '/sitemap.xml' || p === '/google7348dae689fece8b.html';
  if (!isApi) return context.next();

  try {
    // ----- static-ish assets -----
    // binary assets served from b64 files in public/ (proxying via Netlify corrupted the bytes)
    const B64_ASSETS = {
      '/dog.webp': ['/dog.b64', 'image/webp'],
      '/xmas-scene.webp': ['/xmas.b64', 'image/webp'],
      '/snow.mp4': ['/snow.b64', 'video/mp4'],
      '/roppongi.mp4': ['/vid.b64', 'video/mp4'],
      '/apple-touch-icon.png': ['/icon.b64', 'image/png'],
      '/icon-180.png': ['/icon.b64', 'image/png'],
      '/icon-192.png': ['/icon.b64', 'image/png'],
      '/icon-512.png': ['/icon.b64', 'image/png'],
      '/og-image.jpg': ['/og.b64', 'image/jpeg'],
    };
    if (B64_ASSETS[p]) {
      const [b64file, contentType] = B64_ASSETS[p];
      const assetRes = env.ASSETS ? await env.ASSETS.fetch(new URL(b64file, url.origin))
        : await fetch(url.origin + b64file);
      if (!assetRes.ok) return new Response(null, { status: 404 });
      const bytes = b64decode(await assetRes.text());
      return new Response(bytes, { headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400' } });
    }
    if (p === '/robots.txt')
      return new Response(`User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`, { headers: { 'Content-Type': 'text/plain' } });
    if (p === '/sitemap.xml')
      return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE_URL}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url></urlset>`,
        { headers: { 'Content-Type': 'application/xml' } });
    if (p === '/google7348dae689fece8b.html')
      return new Response('google-site-verification: google7348dae689fece8b.html', { headers: { 'Content-Type': 'text/html' } });
    if (p === '/api/health') return json({ ok: true, backend: 'cloudflare', configured: hasSecrets });

    // ----- writes without secrets here: fall back to Netlify where possible -----
    if (!hasSecrets && method === 'POST') {
      if (NETLIFY_OK.has(p)) { const r = await proxyNetlify(context, url); cache.clear(); return r; }
      return json({ error: 'not_configured' }, 503);
    }

    // ----- push subscription -----
    if (p === '/vapid-public-key') {
      const vapid = await vapidKeys(env.EDIT_PASSWORD);
      if (!vapid) return json({ error: 'push_not_configured' }, 503);
      return json({ publicKey: vapid.publicKey });
    }
    if (p === '/api/subscribe-count' && method === 'GET') {
      const { data } = await ghRead(env, PATHS.subs, []);
      const list = Array.isArray(data) ? data : [];
      const byHost = {};
      for (const s of list) { const h = (s && s.host) || 'unknown'; byHost[h] = (byHost[h] || 0) + 1; }
      return json({ count: list.length, byHost });
    }
    if ((p === '/api/subscribe' || p === '/api/unsubscribe') && method === 'POST') {
      const b = await body();
      const { data } = await ghRead(env, PATHS.subs, []);
      let list = Array.isArray(data) ? data : [];
      if (p === '/api/subscribe') {
        const sub = b.subscription;
        if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth)
          return json({ error: 'bad_subscription' }, 400);
        const item = { endpoint: sub.endpoint, keys: sub.keys, created: todayJST(), host: url.host };
        const idx = list.findIndex(s => s && s.endpoint === sub.endpoint);
        if (idx >= 0) list[idx] = item; else list.push(item);
        await ghWrite(env, PATHS.subs, list, '新增推送订阅');
      } else {
        if (!b.endpoint) return json({ error: 'bad_endpoint' }, 400);
        list = list.filter(s => s && s.endpoint !== b.endpoint);
        await ghWrite(env, PATHS.subs, list, '取消推送订阅');
      }
      return json({ ok: true });
    }

    // ----- visit stats -----
    if (p === '/api/visit' && method === 'GET') {
      if (!hasSecrets) return proxyNetlify(context, url);
      const { data } = await ghRead(env, PATHS.visitStats, null);
      const stats = (data && typeof data.total === 'number' && data.total > 0) ? data
        : { total: 0, days: {}, peopleDays: {}, byHost: {}, since: '2026-12-14' };
      const day = todayJST();
      stats.total += 1;
      stats.days[day] = (stats.days[day] || 0) + 1;
      const whoBytes = new Uint8Array(await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(day + '|' + ip + '|' + (request.headers.get('user-agent') || ''))));
      const who = [...whoBytes].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
      stats.peopleDays = stats.peopleDays || {};
      if (!stats.peopleDays[day]) stats.peopleDays[day] = [];
      if (!stats.peopleDays[day].includes(who)) stats.peopleDays[day].push(who);
      stats.byHost = stats.byHost || {};
      const host = url.host;
      if (!stats.byHost[host]) stats.byHost[host] = { total: 0, days: {}, peopleDays: {} };
      const bh = stats.byHost[host];
      bh.total += 1; bh.days[day] = (bh.days[day] || 0) + 1;
      if (!bh.peopleDays[day]) bh.peopleDays[day] = [];
      if (!bh.peopleDays[day].includes(who)) bh.peopleDays[day].push(who);
      context.waitUntil(ghWrite(env, PATHS.visitStats, stats, '访问次数统计').catch(() => {}));
      return json({ today: stats.days[day], total: stats.total, host });
    }
    if (p === '/api/visits' && method === 'GET') {
      const { data } = await ghRead(env, PATHS.visitStats, null);
      const stats = (data && typeof data.total === 'number') ? data : { total: 0, days: {}, peopleDays: {}, byHost: {} };
      const day = todayJST();
      const peopleDays = {}; let peopleTotal = 0;
      for (const d of Object.keys(stats.peopleDays || {})) { peopleDays[d] = stats.peopleDays[d].length; peopleTotal += peopleDays[d]; }
      const byHost = {};
      for (const h of Object.keys(stats.byHost || {})) {
        const bh = stats.byHost[h]; const pd = {}; let pt = 0;
        for (const d of Object.keys(bh.peopleDays || {})) { pd[d] = bh.peopleDays[d].length; pt += pd[d]; }
        byHost[h] = { total: bh.total, today: bh.days[day] || 0, todayPeople: pd[day] || 0, peopleTotal: pt, days: bh.days, peopleDays: pd };
      }
      return json({ total: stats.total, today: stats.days[day] || 0, todayPeople: peopleDays[day] || 0,
        peopleTotal, since: stats.since || '2026-12-14', days: stats.days, peopleDays, byHost });
    }

    // ----- RSS -----
    if (p === '/api/rss-stats' && method === 'GET') {
      const { data } = await ghRead(env, PATHS.rssStats, { total: 0, days: {} });
      return json({ total: data.total || 0, today: (data.days || {})[todayJST()] || 0 });
    }
    if (p === '/rss.xml' && method === 'GET') {
      if (!hasSecrets) return proxyNetlify(context, url);
      const { data } = await ghRead(env, PATHS.entries, []);
      const list = sortEntries(Array.isArray(data) ? data : []);
      const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const items = list.slice(0, 30).map(e => {
        const d = new Date(e.date + 'T03:00:00Z');
        const desc = [e.mood && '心情：' + e.mood, e.weather && '天气：' + e.weather,
          e.sleep && '睡眠：' + e.sleep, e.text || '', e.fun && '好玩的事：' + e.fun].filter(Boolean).join('\n');
        return `<item><title>${esc(e.date + ' ' + (e.mood || '心情'))}</title><link>${SITE_URL}/</link><guid isPermaLink="false">${esc(e.id || e.date)}</guid><pubDate>${d.toUTCString()}</pubDate><description>${esc(desc)}</description></item>`;
      }).join('\n');
      const lastBuild = list[0] ? new Date(list[0].date + 'T03:00:00Z').toUTCString() : new Date().toUTCString();
      context.waitUntil((async () => {
        const { data: st } = await ghRead(env, PATHS.rssStats, { total: 0, days: {} });
        st.total = (st.total || 0) + 1; st.days = st.days || {};
        st.days[todayJST()] = (st.days[todayJST()] || 0) + 1;
        await ghWrite(env, PATHS.rssStats, st, 'RSS 取阅次数统计');
      })().catch(() => {}));
      return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>暖暖的心情小窝</title><link>${SITE_URL}/</link><description>暖暖的心情小窝 · 每天的心情分享</description><language>zh-CN</language><lastBuildDate>${lastBuild}</lastBuildDate>\n${items}\n</channel></rss>`,
        { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
    }

    // ----- BGM audio stream -----
    if (p === '/api/bgm-audio' && method === 'GET') {
      const bvid = url.searchParams.get('bvid') || '';
      if (!BGM_BVIDS.has(bvid)) return new Response(null, { status: 400 });
      const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', Referer: 'https://www.bilibili.com/' };
      try {
        const page = await (await fetch('https://api.bilibili.com/x/player/pagelist?bvid=' + bvid, { headers })).json();
        const cid = page.data[0].cid;
        const play = await (await fetch(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&fnval=16&fourk=1`, { headers })).json();
        const audios = play.data.dash.audio.slice().sort((a, b) => b.bandwidth - a.bandwidth);
        const audioUrl = audios[0].baseUrl || audios[0].base_url;
        const range = request.headers.get('range');
        const upstream = await fetch(audioUrl, { headers: { ...headers, ...(range ? { Range: range } : {}) } });
        const outHeaders = { 'Content-Type': upstream.headers.get('content-type') || 'audio/mp4' };
        for (const h of ['content-length', 'content-range', 'accept-ranges']) {
          const v = upstream.headers.get(h); if (v) outHeaders[h] = v;
        }
        return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
      } catch (e) { return new Response(null, { status: 502 }); }
    }
    if (p === '/api/resolve-video' && method === 'GET') {
      const u = (url.searchParams.get('url') || '').trim().slice(0, 500);
      if (!u || !/^https?:\/\//i.test(u)) return json({ error: 'bad_url' }, 400);
      return json({ url: await resolveVideoUrl(u) });
    }

    // ----- simple list GETs -----
    const listGets = { '/api/entries': 'entries', '/api/food': 'food', '/api/scenery': 'scenery',
      '/api/goods': 'goods', '/api/foodmap': 'foodmap', '/api/journal': 'journal' };
    if (listGets[p] && method === 'GET') {
      const { data } = await ghRead(env, PATHS[listGets[p]], []);
      return json(sortEntries(Array.isArray(data) ? data : []));
    }
    const rawGets = { '/api/guestbook': 'guestbook', '/api/journal-comments': 'journalComments',
      '/api/entry-comments': 'entryComments' };
    if (rawGets[p] && method === 'GET') {
      const { data } = await ghRead(env, PATHS[rawGets[p]], []);
      return json(Array.isArray(data) ? data : []);
    }
    if (p === '/api/likes' && method === 'GET') {
      const { data } = await ghRead(env, PATHS.likes, { count: 0 });
      return json({ count: typeof data.count === 'number' ? data.count : 0 });
    }
    if (p === '/api/photos' && method === 'GET') {
      const kind = url.searchParams.get('kind') === 'wall' ? 'wall' : 'couple';
      const { data } = await ghRead(env, PATHS.photos, []);
      const list = [...(Array.isArray(data) ? data : [])].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      return json(list.filter(x => (x.kind || 'couple') === kind));
    }
    if (p === '/api/baby' && method === 'GET') {
      if (!hasSecrets) return proxyNetlify(context, url);
      if (request.headers.get('x-diary-password') !== env.EDIT_PASSWORD)
        return json({ error: 'password_required' }, 403);
      const { data } = await ghRead(env, PATHS.baby, []);
      return json(sortEntries(Array.isArray(data) ? data : []));
    }
    if (p === '/api/checklist' && method === 'GET') {
      const { data } = await ghRead(env, PATHS.checklist, { checked: {} });
      return json({ checked: (data && data.checked && typeof data.checked === 'object') ? data.checked : {} });
    }

    // ----- POSTs (secrets present here; no-secrets case handled above) -----
    if (method === 'POST') {
      const b = await body();
      const wrongPw = () => json({ error: 'wrong_password' }, 403);

      if (p === '/api/entries' || p === '/api/baby') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const isBaby = p === '/api/baby';
        const text = String(b.text || '').trim();
        let videoUrl = String(b.videoUrl || '').trim().slice(0, 500);
        if (isBaby && !BABY_KINDS.includes(String(b.kind || ''))) return json({ error: 'bad_kind' }, 400);
        if (!isBaby && !MOODS.includes(String(b.mood || ''))) return json({ error: 'bad_mood' }, 400);
        if (text.length > 500) return json({ error: 'bad_text' }, 400);
        if (videoUrl && !/^https?:\/\//i.test(videoUrl)) return json({ error: 'bad_video_url' }, 400);
        try {
          const raws = (Array.isArray(b.photos) ? b.photos : [b.photo]).map(x => String(x || '')).filter(Boolean).slice(0, 4);
          const photoUrls = [];
          for (const r of raws) photoUrls.push(await saveImage(env, r));
          if (videoUrl) videoUrl = await resolveVideoUrl(videoUrl);
          if (!text && !photoUrls[0] && !videoUrl) return json({ error: 'bad_text' }, 400);
          const filePath = isBaby ? PATHS.baby : PATHS.entries;
          const { data } = await ghRead(env, filePath, []);
          const list = Array.isArray(data) ? data : [];
          const item = isBaby
            ? { id: newId(), date: todayJST(), kind: String(b.kind), text, photo: photoUrls[0] || '', photos: photoUrls, videoUrl }
            : { id: newId(), date: todayJST(), mood: String(b.mood), weather: String(b.weather || '').slice(0, 20),
                sleep: String(b.sleep || '').slice(0, 20), text, fun: String(b.fun || '').trim().slice(0, 200),
                location: String(b.location || '').trim().slice(0, 100), photo: photoUrls[0] || '', photos: photoUrls, videoUrl };
          list.unshift(item);
          await ghWrite(env, filePath, list, (isBaby ? '新增宝宝日记 ' : '新增心情 ') + item.date);
          context.waitUntil(sendPushToAll(env, item, isBaby ? '宝宝日记' : undefined));
          return json({ entry: item });
        } catch (e) {
          if (e.code) return json({ error: e.code }, 400);
          return json({ error: 'save_failed' }, 500);
        }
      }
      const sharePosts = { '/api/food': ['food', '美食分享'], '/api/scenery': ['scenery', '美景分享'], '/api/goods': ['goods', '好物分享'] };
      if (sharePosts[p]) {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const [key, label] = sharePosts[p];
        const text = String(b.text || '').trim().slice(0, 500);
        try {
          const raws = Array.isArray(b.photos) && b.photos.length ? b.photos.slice(0, 6) : (b.photo ? [b.photo] : []);
          const photoUrls = [];
          for (const r of raws) if (r) photoUrls.push(await saveImage(env, String(r)));
          if (!text && !photoUrls[0]) return json({ error: 'bad_text' }, 400);
          const { data } = await ghRead(env, PATHS[key], []);
          const list = Array.isArray(data) ? data : [];
          const item = { id: newId(), date: todayJST(), text, photo: photoUrls[0] || '', photos: photoUrls };
          list.unshift(item);
          await ghWrite(env, PATHS[key], list, '新增' + label + ' ' + item.date);
          context.waitUntil(sendPushToAll(env, item, label));
          return json({ entry: item });
        } catch (e) {
          if (e.code) return json({ error: e.code }, 400);
          return json({ error: 'save_failed' }, 500);
        }
      }
      if (p === '/api/journal') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const title = String(b.title || '').trim().slice(0, 80);
        const text = String(b.text || '').trim().slice(0, 10000);
        if (!text) return json({ error: 'bad_text' }, 400);
        const { data } = await ghRead(env, PATHS.journal, []);
        const list = Array.isArray(data) ? data : [];
        const item = { id: newId(), date: todayJST(), title, text };
        list.unshift(item);
        await ghWrite(env, PATHS.journal, list, '新增日志 ' + item.date);
        context.waitUntil(sendPushToAll(env, { text: title || '写了一篇日志' }, '日志'));
        return json({ entry: item });
      }
      if (p === '/api/foodmap') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const name = String(b.name || '').trim().slice(0, 60);
        const comment = String(b.comment || '').trim().slice(0, 200);
        const lat = Number(b.lat), lng = Number(b.lng);
        if (!name) return json({ error: 'bad_name' }, 400);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180)
          return json({ error: 'bad_location' }, 400);
        try {
          const raws = Array.isArray(b.photos) && b.photos.length ? b.photos.slice(0, 6) : (b.photo ? [b.photo] : []);
          const photoUrls = [];
          for (const r of raws) if (r) photoUrls.push(await saveImage(env, String(r)));
          const { data } = await ghRead(env, PATHS.foodmap, []);
          const list = Array.isArray(data) ? data : [];
          const item = { id: newId(), date: todayJST(), name, comment,
            lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6,
            photo: photoUrls[0] || '', photos: photoUrls };
          list.unshift(item);
          await ghWrite(env, PATHS.foodmap, list, '新增美食地图 ' + name);
          context.waitUntil(sendPushToAll(env, { text: name + (comment ? '：' + comment : ''), photo: item.photo }, '美食地图'));
          return json({ entry: item });
        } catch (e) {
          if (e.code) return json({ error: e.code }, 400);
          return json({ error: 'save_failed' }, 500);
        }
      }
      if (p === '/api/guestbook' || p === '/api/journal-comments' || p === '/api/entry-comments') {
        const key = p === '/api/guestbook' ? 'guestbook' : p === '/api/journal-comments' ? 'journalComments' : 'entryComments';
        const name = String(b.name || '').trim().slice(0, 20) || '路过的小伙伴';
        const text = String(b.text || '').trim().slice(0, key === 'guestbook' ? 200 : 300);
        if (!text) return json({ error: key === 'guestbook' ? 'empty' : 'bad_text' }, 400);
        if (key === 'entryComments' && !String(b.entryId || '').trim()) return json({ error: 'bad_text' }, 400);
        if (tooFast(ip, key, 60 * 1000)) return json({ error: 'too_fast' }, 429);
        const { data } = await ghRead(env, PATHS[key], []);
        const list = Array.isArray(data) ? data : [];
        const item = { id: newId(), name, text, date: todayJST() };
        if (key === 'journalComments') item.journalId = String(b.journalId || '').trim().slice(0, 40);
        if (key === 'entryComments') item.entryId = String(b.entryId || '').trim().slice(0, 40);
        list.unshift(item);
        const trimmed = list.slice(0, key === 'entryComments' ? 500 : 200);
        await ghWrite(env, PATHS[key], trimmed, '新留言/评论');
        return key === 'guestbook' ? json({ ok: true, item }) : json({ entry: item });
      }
      if (p === '/api/journal-comments/delete' || p === '/api/entry-comments/delete') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const key = p.startsWith('/api/journal') ? 'journalComments' : 'entryComments';
        const { data } = await ghRead(env, PATHS[key], []);
        const list = (Array.isArray(data) ? data : []).filter(c => c.id !== String(b.id || ''));
        await ghWrite(env, PATHS[key], list, '删除评论');
        return json({ ok: true });
      }
      if (p === '/api/checklist') {
        const id = String(b.id || '');
        if (!CHECKLIST_IDS.has(id) || typeof b.checked !== 'boolean') return json({ error: 'bad_item' }, 400);
        if (tooFast(ip, 'checklist', 60 * 1000, 60)) return json({ error: 'too_fast' }, 429);
        const { data } = await ghRead(env, PATHS.checklist, { checked: {} });
        const cur = (data && data.checked && typeof data.checked === 'object') ? data.checked : {};
        if (b.checked) cur[id] = true; else delete cur[id];
        await ghWrite(env, PATHS.checklist, { checked: cur }, '更新清单勾选');
        return json({ checked: cur });
      }
      if (p === '/api/like') {
        const { data } = await ghRead(env, PATHS.likes, { count: 0 });
        const cur = typeof data.count === 'number' ? data.count : 0;
        if (tooFast(ip, 'like', 10 * 60 * 1000)) return json({ count: cur });
        await ghWrite(env, PATHS.likes, { count: cur + 1 }, '点赞 +1');
        return json({ count: cur + 1 });
      }
      if (p === '/api/photos') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        try {
          const photoUrl = await saveImage(env, String(b.image || ''));
          const { data } = await ghRead(env, PATHS.photos, []);
          const list = Array.isArray(data) ? data : [];
          const item = { id: newId(), url: photoUrl, caption: String(b.caption || '').trim().slice(0, 30),
            kind: b.kind === 'wall' ? 'wall' : 'couple', date: todayJST() };
          list.unshift(item);
          await ghWrite(env, PATHS.photos, list, '新增合照 ' + item.date);
          return json({ photo: item });
        } catch (e) {
          if (e.code) return json({ error: e.code }, 400);
          return json({ error: 'save_failed' }, 500);
        }
      }
      if (p === '/api/photos/delete') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const { data } = await ghRead(env, PATHS.photos, []);
        const list = (Array.isArray(data) ? data : []).filter(x => x.url !== b.url);
        await ghWrite(env, PATHS.photos, list, '删除照片');
        return json({ ok: true });
      }
      if (p === '/api/delete-entry') {
        if (b.password !== env.EDIT_PASSWORD) return wrongPw();
        const key = { entries: 'entries', baby: 'baby', food: 'food', scenery: 'scenery', goods: 'goods' }[b.type];
        if (!key) return json({ error: 'bad_type' }, 400);
        const { data } = await ghRead(env, PATHS[key], []);
        const list = (Array.isArray(data) ? data : []).filter(x => x.id !== b.id);
        await ghWrite(env, PATHS[key], list, '删除一条');
        return json({ ok: true });
      }
    }
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    return json({ error: 'server_error', message: String(e && e.message || e).slice(0, 200) }, 500);
  }
}
