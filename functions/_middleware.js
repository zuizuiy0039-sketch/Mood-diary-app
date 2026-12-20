export async function onRequest(context) {
  const url = new URL(context.request.url);
  const p = url.pathname;
  const proxy = p.startsWith('/api/') || p === '/vapid-public-key' || p === '/apple-touch-icon.png' || p.startsWith('/icon-') || p === '/og-image.jpg' || p === '/dog.webp' || p === '/xmas-scene.webp' || p === '/roppongi.mp4' || p === '/snow.mp4' || p === '/rss.xml';
  if (!proxy) return context.next();
  const target = 'https://mood-diary-app-eight.vercel.app' + p + url.search;
  const headers = new Headers(context.request.headers); headers.set('x-original-host', url.host);
  const init = { method: context.request.method, headers, redirect: 'manual' };
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') init.body = context.request.body;
  const res = await fetch(target, init);
  return new Response(res.body, { status: res.status, headers: res.headers });
}
