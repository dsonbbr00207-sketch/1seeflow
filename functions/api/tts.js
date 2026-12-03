export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const text = (url.searchParams.get('text') || '').trim();
  const voice = (url.searchParams.get('voice') || 'en-US-AvaMultilingualNeural').trim();
  if (!text) return new Response('Missing text', { status: 400 });

  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const base = (env.EDGE_TTS_BASE || '').replace(/\/$/, '');
  if (!base) return new Response('EDGE_TTS_BASE not configured', { status: 503 });

  const headers = { 'Content-Type': 'application/json' };
  if (env.EDGE_TTS_TOKEN) {
    headers['Authorization'] = `Bearer ${env.EDGE_TTS_TOKEN}`;
  }

  const upstream = await fetch(`${base}/tts`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, voice })
  });

  if (!upstream.ok) {
    return new Response('TTS upstream error', { status: 502 });
  }

  const res = new Response(upstream.body, {
    headers: {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'public, max-age=2592000, immutable'
    }
  });
  await cache.put(cacheKey, res.clone());
  return res;
}
