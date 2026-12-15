// functions/api/club.js
const CLUB_KV_KEY = 'seeflow_club_posts_v1';
const MAX_POSTS = 200;
const DEFAULT_ADMINS = ['guowei0213'];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function isRealKv(val) {
  return Boolean(
    val &&
    typeof val.get === 'function' &&
    typeof val.put === 'function' &&
    typeof val.getWithMetadata === 'function'
  );
}

function getKv(env) {
  for (const name of ['LEXISLAB_KV', 'SEEFLOW_KV', 'USERS_KV', 'KV']) {
    if (isRealKv(env?.[name])) return { kv: env[name], name };
  }
  for (const [name, val] of Object.entries(env || {})) {
    if (isRealKv(val)) return { kv: val, name };
  }
  return { kv: null, name: '' };
}

function getAdminSet(env) {
  const fromEnv = String(env?.CLUB_ADMIN_ACCOUNTS || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set(fromEnv.length ? fromEnv : DEFAULT_ADMINS);
}

async function readPosts(kv) {
  const raw = await kv.get(CLUB_KV_KEY, { type: 'text' });
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function onRequestGet() {
  return json({ ok: false, error: '请先登录账号后再访问 SeeFlow Club' }, 401);
}

export async function onRequestPost({ request, env }) {
  const { kv, name: kvBinding } = getKv(env);
  if (!kv) return json({ ok: false, error: '未找到 Cloudflare KV 绑定，请检查 Pages Settings -> Bindings' }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const normKey = String(body?.normKey || '').trim().toLowerCase();
  const passwordHash = String(body?.passwordHash || '').trim();
  if (!normKey || !passwordHash) {
    return json({ ok: false, error: '请先登录账号后再操作' }, 401);
  }

  const actorKey = `acct:${normKey}`;
  const isAdmin = getAdminSet(env).has(normKey);
  const posts = await readPosts(kv);
  const action = String(body?.action || '');

  if (action === 'list') {
    return json({ ok: true, posts, isAdmin, kvBinding });
  }

  if (action === 'create') {
    const p = body.post || {};
    const requestedSection = p.section === 'column' ? 'column' : 'discuss';
    if (requestedSection === 'column' && !isAdmin) {
      return json({ ok: false, error: '仅管理员可发布专栏' }, 403);
    }

    const maxBodyLen = requestedSection === 'column' ? 5000 : 800;
    const title = String(p.title || '').trim().slice(0, 60);
    const content = String(p.content || '').trim().slice(0, maxBodyLen);
    if (!title || !content) return json({ ok: false, error: '标题和正文不能为空' }, 400);

    const category = requestedSection === 'column'
      ? ''
      : (['study', 'feedback', 'chat'].includes(p.category) ? p.category : 'study');

    const cleanPost = {
      id: String(p.id || `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
      section: requestedSection,
      category,
      title,
      author: String(p.author || normKey).trim().slice(0, 40),
      authorKey,
      content,
      createdAt: Number(p.createdAt) || Date.now(),
      likes: [],
      comments: []
    };
    posts.unshift(cleanPost);
    if (posts.length > MAX_POSTS) posts.length = MAX_POSTS;
  } else if (action === 'update') {
    const post = posts.find(x => x.id === body.postId && x.authorKey === actorKey);
    if (!post) return json({ ok: false, error: '只能修改自己发布的帖子' }, 403);

    const requestedSection = body.section === 'column' ? 'column' : 'discuss';
    if (requestedSection === 'column' && !isAdmin) {
      return json({ ok: false, error: '仅管理员可发布或修改为专栏' }, 403);
    }

    const maxBodyLen = requestedSection === 'column' ? 5000 : 800;
    const title = String(body.title || '').trim().slice(0, 60);
    const content = String(body.content || '').trim().slice(0, maxBodyLen);
    if (!title || !content) return json({ ok: false, error: '标题和正文不能为空' }, 400);

    post.section = requestedSection;
    post.category = requestedSection === 'column'
      ? ''
      : (['study', 'feedback', 'chat'].includes(body.category) ? body.category : 'study');
    post.title = title;
    post.content = content;
    post.updatedAt = Date.now();
  } else if (action === 'like') {
    const post = posts.find(x => x.id === body.postId);
    if (post) {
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
        author: String(c.author || normKey).trim().slice(0, 40),
        authorKey,
        content,
        createdAt: Number(c.createdAt) || Date.now()
      });
    }
  } else if (action === 'delete') {
    const idx = posts.findIndex(x => x.id === body.postId && (x.authorKey === actorKey || isAdmin));
    if (idx < 0) return json({ ok: false, error: '无权删除该帖子' }, 403);
    posts.splice(idx, 1);
  } else {
    return json({ ok: false, error: 'Unknown action' }, 400);
  }

  await kv.put(CLUB_KV_KEY, JSON.stringify(posts));
  return json({ ok: true, posts, isAdmin, kvBinding });
}
