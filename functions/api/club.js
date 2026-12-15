// functions/api/club.js
const CLUB_KV_KEY = 'seeflow_club_posts_v1';
const MAX_POSTS = 200;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function getKv(env) {
  if (env?.LEXISLAB_KV) return env.LEXISLAB_KV;
  if (env?.SEEFLOW_KV) return env.SEEFLOW_KV;
  if (env?.USERS_KV) return env.USERS_KV;
  if (env?.KV) return env.KV;
  for (const val of Object.values(env || {})) {
    if (val && typeof val.get === 'function' && typeof val.put === 'function') return val;
  }
  return null;
}

async function readPosts(kv) {
  const raw = await kv.get(CLUB_KV_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function onRequestGet({ env }) {
  const kv = getKv(env);
  if (!kv) return json({ ok: false, error: 'KV binding not found' }, 500);
  const posts = await readPosts(kv);
  return json({ ok: true, posts });
}

export async function onRequestPost({ request, env }) {
  const kv = getKv(env);
  if (!kv) return json({ ok: false, error: 'KV binding not found' }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const posts = await readPosts(kv);
  const action = String(body?.action || '');

  if (action === 'create') {
    const p = body.post || {};
    const title = String(p.title || '').trim().slice(0, 60);
    const content = String(p.content || '').trim().slice(0, 2000);
    if (!title || !content) return json({ ok: false, error: 'Missing title or content' }, 400);
    const section = p.section === 'column' ? 'column' : 'discuss';
    const category = section === 'column'
      ? ''
      : (['study', 'feedback', 'chat'].includes(p.category) ? p.category : 'study');
    const cleanPost = {
      id: String(p.id || `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
      section,
      category,
      title,
      author: String(p.author || '用户').trim().slice(0, 40),
      authorKey: String(p.authorKey || '').trim().slice(0, 80),
      content,
      createdAt: Number(p.createdAt) || Date.now(),
      likes: [],
      comments: []
    };
    posts.unshift(cleanPost);
    if (posts.length > MAX_POSTS) posts.length = MAX_POSTS;
  } else if (action === 'like') {
    const post = posts.find(x => x.id === body.postId);
    const actorKey = String(body.actorKey || '').trim();
    if (post && actorKey) {
      if (!Array.isArray(post.likes)) post.likes = [];
      const idx = post.likes.indexOf(actorKey);
      if (idx >= 0) post.likes.splice(idx, 1);
      else post.likes.push(actorKey);
    }
  } else if (action === 'comment') {
    const post = posts.find(x => x.id === body.postId);
    const c = body.comment || {};
    const content = String(c.content || '').trim().slice(0, 300);
    if (post && content) {
      if (!Array.isArray(post.comments)) post.comments = [];
      post.comments.push({
        id: String(c.id || `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
        author: String(c.author || '用户').trim().slice(0, 40),
        authorKey: String(c.authorKey || '').trim().slice(0, 80),
        content,
        createdAt: Number(c.createdAt) || Date.now()
      });
    }
  } else if (action === 'delete') {
    const actorKey = String(body.actorKey || '').trim();
    const idx = posts.findIndex(x => x.id === body.postId && x.authorKey === actorKey);
    if (idx >= 0) posts.splice(idx, 1);
  } else {
    return json({ ok: false, error: 'Unknown action' }, 400);
  }

  await kv.put(CLUB_KV_KEY, JSON.stringify(posts));
  return json({ ok: true, posts });
}
