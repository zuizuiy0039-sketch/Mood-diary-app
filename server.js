// 公开版心情日记（可写版）后端
// 静态页面在 public/；心情、点赞数和合照存在 GitHub 仓库的 data/*.json 里（通过 GitHub Contents API 读写）。
// 合照图片文件存在仓库的 photos/ 目录下，公开地址为 raw.githubusercontent.com。
// 需要两个环境变量：GITHUB_TOKEN（能写本仓库的 token）、EDIT_PASSWORD（发布密码）。
const express = require('express');
const path = require('path');

const app = express();
// 图片上传是 base64 data URL，一张 5MB 的图约 6.7MB 文本，放宽到 10MB
app.use(express.json({ limit: '10mb' }));

const OWNER = 'zuizuiy0039-sketch';
const REPO = 'mood-diary-app';
const BRANCH = 'main';
const ENTRIES_PATH = 'data/entries.json';
const LIKES_PATH = 'data/likes.json';
const PHOTOS_PATH = 'data/photos.json';
const PHOTOS_DIR = 'photos';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 解码后 5MB
const CACHE_TTL_MS = 60 * 1000;

const MOODS = ['超开心', '很开心', '开心', '平静', '有点累', '困困的', '有点低落', '烦躁', '感动'];

// ---------- GitHub Contents API ----------
function ghHeaders() {
  return {
    Authorization: 'Bearer ' + (process.env.GITHUB_TOKEN || ''),
    Accept: 'application/vnd.github+json',
    'User-Agent': 'mood-diary-app',
    'Content-Type': 'application/json',
  };
}
function ghUrl(filePath) {
  return `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${BRANCH}`;
}
async function ghReadJson(filePath, fallback) {
  const res = await fetch(ghUrl(filePath), { headers: ghHeaders() });
  if (res.status === 404) return { data: fallback, sha: null };
  if (!res.ok) throw new Error('GitHub read failed: ' + res.status);
  const body = await res.json();
  const text = Buffer.from(body.content || '', 'base64').toString('utf8');
  return { data: JSON.parse(text), sha: body.sha };
}
async function ghWriteJson(filePath, data, sha, message) {
  const payload = {
    message,
    content: Buffer.from(JSON.stringify(data, null, 2), 'utf8').toString('base64'),
    branch: BRANCH,
  };
  if (sha) payload.sha = sha;
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`, {
    method: 'PUT',
    headers: ghHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('GitHub write failed: ' + res.status + ' ' + (await res.text()).slice(0, 300));
  return res.json();
}

// 上传二进制文件（图片）到仓库：新文件，无需 SHA
async function ghWriteFile(filePath, buffer, message) {
  const payload = {
    message,
    content: buffer.toString('base64'),
    branch: BRANCH,
  };
  const res = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`, {
    method: 'PUT',
    headers: ghHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('GitHub file upload failed: ' + res.status + ' ' + (await res.text()).slice(0, 300));
  return res.json();
}

// 简单串行写队列，避免两次写入抢同一个 SHA
let writeQueue = Promise.resolve();
function serializeWrite(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => {});
  return run;
}

// ---------- 缓存 ----------
const cache = {
  entries: { data: null, at: 0 },
  likes: { data: null, at: 0 },
  photos: { data: null, at: 0 },
};
function cacheGet(kind, fallback) {
  const c = cache[kind];
  if (c.data !== null && Date.now() - c.at < CACHE_TTL_MS) return c.data;
  return null;
}

// ---------- 工具 ----------
function todayJST() {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function sortEntries(arr) {
  return [...arr].sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// ---------- 页面 ----------
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- RSS 订阅 ----------
const SITE_URL = 'https://mood-diary-app.onrender.com';
function escXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
app.get('/rss.xml', async (req, res) => {
  try {
    let list = [];
    const cached = cacheGet('entries');
    if (cached) list = cached;
    else if (process.env.GITHUB_TOKEN) {
      const { data } = await ghReadJson(ENTRIES_PATH, []);
      list = sortEntries(Array.isArray(data) ? data : []);
      cache.entries = { data: list, at: Date.now() };
    }
    const items = list.slice(0, 30).map((e) => {
      const d = new Date(e.date + 'T03:00:00Z'); // 日期是日本当天，正午 JST = 03:00 UTC
      const desc = [
        e.mood ? '心情：' + e.mood : '',
        e.weather ? '天气：' + e.weather : '',
        e.sleep ? '睡眠：' + e.sleep : '',
        e.text || '',
        e.fun ? '好玩的事：' + e.fun : '',
      ].filter(Boolean).join('\n');
      return '<item><title>' + escXml(e.date + ' ' + (e.mood || '心情')) + '</title><link>' + SITE_URL + '/</link><guid isPermaLink="false">' + escXml(e.id || e.date) + '</guid><pubDate>' + d.toUTCString() + '</pubDate><description>' + escXml(desc) + '</description></item>';
    }).join('\n');
    const last = list[0];
    const lastBuild = last ? new Date(last.date + 'T03:00:00Z').toUTCString() : new Date().toUTCString();
    const rss = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>YANG 的心情日记</title><link>' + SITE_URL + '/</link><description>YANG 每天的心情分享</description><language>zh-CN</language><lastBuildDate>' + lastBuild + '</lastBuildDate>\n' + items + '\n</channel></rss>';
    res.set('Content-Type', 'application/rss+xml; charset=utf-8');
    res.send(rss);
  } catch (err) {
    console.error(err);
    res.status(500).send('RSS 生成失败');
  }
});

// ---------- 心情 ----------
app.get('/api/entries', async (req, res) => {
  try {
    const cached = cacheGet('entries');
    if (cached) return res.json(cached);
    if (!process.env.GITHUB_TOKEN) return res.json([]);
    const { data } = await ghReadJson(ENTRIES_PATH, []);
    const list = sortEntries(Array.isArray(data) ? data : []);
    cache.entries = { data: list, at: Date.now() };
    res.json(list);
  } catch (err) {
    console.error(err);
    res.json([]);
  }
});

app.post('/api/entries', async (req, res) => {
  if (!process.env.EDIT_PASSWORD) return res.status(503).json({ error: 'not_configured' });
  const b = req.body || {};
  if (b.password !== process.env.EDIT_PASSWORD) return res.status(403).json({ error: 'wrong_password' });
  const mood = String(b.mood || '');
  const text = String(b.text || '').trim();
  const weather = String(b.weather || '').slice(0, 20);
  const sleep = String(b.sleep || '').slice(0, 20);
  const fun = String(b.fun || '').trim().slice(0, 200);
  if (!MOODS.includes(mood)) return res.status(400).json({ error: 'bad_mood' });
  if (!text || text.length > 500) return res.status(400).json({ error: 'bad_text' });
  try {
    const entry = await serializeWrite(async () => {
      const { data, sha } = await ghReadJson(ENTRIES_PATH, []);
      const list = Array.isArray(data) ? data : [];
      const item = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        date: todayJST(),
        mood,
        weather,
        sleep,
        text,
        fun,
      };
      list.unshift(item);
      await ghWriteJson(ENTRIES_PATH, list, sha, '新增心情 ' + item.date);
      cache.entries = { data: sortEntries(list), at: Date.now() };
      return item;
    });
    res.json({ entry });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'save_failed' });
  }
});

// ---------- 点赞 ----------
app.get('/api/likes', async (req, res) => {
  try {
    const cached = cacheGet('likes');
    if (cached) return res.json(cached);
    if (!process.env.GITHUB_TOKEN) return res.json({ count: 0 });
    const { data } = await ghReadJson(LIKES_PATH, { count: 0 });
    const out = { count: typeof data.count === 'number' ? data.count : 0 };
    cache.likes = { data: out, at: Date.now() };
    res.json(out);
  } catch (err) {
    console.error(err);
    res.json({ count: 0 });
  }
});

const likeHits = new Map(); // ip -> 上次点赞时间
app.post('/api/like', async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const last = likeHits.get(ip) || 0;
  if (now - last < 10 * 60 * 1000) {
    // 10 分钟内点过：不重复加，只返回当前总数
    try {
      const cached = cacheGet('likes');
      if (cached) return res.json(cached);
      if (!process.env.GITHUB_TOKEN) return res.json({ count: 0 });
      const { data } = await ghReadJson(LIKES_PATH, { count: 0 });
      return res.json({ count: typeof data.count === 'number' ? data.count : 0 });
    } catch (err) {
      console.error(err);
      return res.json({ count: 0 });
    }
  }
  likeHits.set(ip, now);
  try {
    const out = await serializeWrite(async () => {
      const { data, sha } = await ghReadJson(LIKES_PATH, { count: 0 });
      const count = (typeof data.count === 'number' ? data.count : 0) + 1;
      await ghWriteJson(LIKES_PATH, { count }, sha, '点赞 +1');
      cache.likes = { data: { count }, at: Date.now() };
      return { count };
    });
    res.json(out);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'like_failed' });
  }
});

// ---------- 合照 ----------
function sortPhotos(arr) {
  return [...arr].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

app.get('/api/photos', async (req, res) => {
  try {
    const cached = cacheGet('photos');
    if (cached) return res.json(cached);
    if (!process.env.GITHUB_TOKEN) return res.json([]);
    const { data } = await ghReadJson(PHOTOS_PATH, []);
    const list = sortPhotos(Array.isArray(data) ? data : []);
    cache.photos = { data: list, at: Date.now() };
    res.json(list);
  } catch (err) {
    console.error(err);
    res.json([]);
  }
});

app.post('/api/photos', async (req, res) => {
  if (!process.env.EDIT_PASSWORD) return res.status(503).json({ error: 'not_configured' });
  const b = req.body || {};
  if (b.password !== process.env.EDIT_PASSWORD) return res.status(403).json({ error: 'wrong_password' });
  const caption = String(b.caption || '').trim().slice(0, 30);
  const image = String(b.image || '');
  const m = image.match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ error: 'bad_image' });
  const ext = m[1] === 'png' ? 'png' : 'jpg';
  let buf;
  try {
    buf = Buffer.from(m[2], 'base64');
  } catch (e) {
    return res.status(400).json({ error: 'bad_image' });
  }
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return res.status(400).json({ error: 'too_large' });
  try {
    const fileName = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    const filePath = PHOTOS_DIR + '/' + fileName;
    const url = `https://raw.githubusercontent.com/${OWNER}/Mood-diary-app/${BRANCH}/${filePath}`;
    await ghWriteFile(filePath, buf, '上传合照 ' + fileName);
    const photo = await serializeWrite(async () => {
      const { data, sha } = await ghReadJson(PHOTOS_PATH, []);
      const list = Array.isArray(data) ? data : [];
      const item = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        url,
        caption,
        date: todayJST(),
      };
      list.unshift(item);
      await ghWriteJson(PHOTOS_PATH, list, sha, '新增合照 ' + item.date);
      cache.photos = { data: sortPhotos(list), at: Date.now() };
      return item;
    });
    res.json({ photo });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'save_failed' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('mood-diary-app listening on ' + PORT));
