const CLUB_KV_KEY = 'seeflow_club_posts_v1';
const DEFAULT_ADMINS = ['guowei0213'];
const ADMIN_ONLY_SECTIONS = ['announcement', 'column'];
const VALID_CATEGORIES = ['study', 'feedback', 'chat'];
const CATEGORY_ALIAS = {
  '学习感想': 'study',
  '产品反馈': 'feedback',
  '自由交流': 'chat'
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function normalizeKey(v) {
  return String(v || '').trim().toLowerCase().replace(/^acct:/, '');
}

function toAccountKey(v) {
  const k = normalizeKey(v);
  return k ? 'acct:' + k : '';
}

function normalizeSection(raw) {
  const s = String(raw || '').trim();
  if (s === 'announcement' || s === '公告') return 'announcement';
  if (s === 'column' || s === '专栏') return 'column';
  return 'discuss';
}

function normalizeCategory(raw) {
  const s = String(raw || '').trim();
  if (VALID_CATEGORIES.includes(s)) return s;
  if (CATEGORY_ALIAS[s]) return CATEGORY_ALIAS[s];
  return 'study';
}

function sanitizeColumnExtras(src) {
  if (!src || typeof src !== 'object') return {};
  const out = {};
  if (typeof src.subtitle === 'string' && src.subtitle.trim()) {
    out.subtitle = src.subtitle.trim().slice(0, 200);
  }
  if (typeof src.topic === 'string' && src.topic.trim()) {
    out.topic = src.topic.trim().slice(0, 40);
  }
  if (typeof src.topicLabel === 'string' && src.topicLabel.trim()) {
    out.topicLabel = src.topicLabel.trim().slice(0, 40);
  }
  if (Array.isArray(src.chunks) && src.chunks.length) {
    out.chunks = src.chunks
      .filter(c => c && typeof c === 'object' && String(c.chunk || '').trim())
      .slice(0, 20)
      .map(c => ({
        chunk: String(c.chunk || '').trim().slice(0, 100),
        meaning: String(c.meaning || '').trim().slice(0, 120),
        zone: c.zone === 'written' ? 'written' : 'spoken',
        note: String(c.note || '').trim().slice(0, 200),
        example: String(c.example || '').trim().slice(0, 260)
      }));
  }
  if (src.quiz && typeof src.quiz === 'object' && src.quiz.question && Array.isArray(src.quiz.options)) {
    out.quiz = {
      question: String(src.quiz.question).trim().slice(0, 260),
      options: src.quiz.options.slice(0, 4).map(o => String(o || '').trim().slice(0, 200)),
      answerIndex: Math.max(0, Math.min(3, Number(src.quiz.answerIndex) || 0)),
      explanation: String(src.quiz.explanation || '').trim().slice(0, 300)
    };
  }
  if (src.speakPrompt && typeof src.speakPrompt === 'object' && src.speakPrompt.scenario) {
    out.speakPrompt = {
      scenario: String(src.speakPrompt.scenario).trim().slice(0, 260),
      targetChunks: Array.isArray(src.speakPrompt.targetChunks)
        ? src.speakPrompt.targetChunks.slice(0, 6).map(t => String(t || '').trim()).filter(Boolean)
        : []
    };
  }
  return out;
}

function normalizePostRecord(post) {
  if (!post || typeof post !== 'object') return null;
  const section = normalizeSection(post.section);
  const likes = Array.isArray(post.likes)
    ? Array.from(new Set(post.likes.map(toAccountKey).filter(Boolean)))
    : [];
  const comments = Array.isArray(post.comments)
    ? post.comments
        .filter(c => c && typeof c === 'object')
        .map(c => ({
          ...c,
          authorKey: toAccountKey(c.authorKey || c.author)
        }))
    : [];
  return {
    ...post,
    section,
    category: section === 'discuss' ? normalizeCategory(post.category) : '',
    authorKey: toAccountKey(post.authorKey || post.author),
    likes,
    comments
  };
}

function getAdminSet(env) {
  const set = new Set(DEFAULT_ADMINS.map(normalizeKey));
  const raw = env && env.CLUB_ADMIN_ACCOUNTS ? String(env.CLUB_ADMIN_ACCOUNTS) : '';
  raw
    .split(/[,;\s]+/)
    .map(normalizeKey)
    .filter(Boolean)
    .forEach(k => set.add(k));
  return set;
}

function resolveKv(env) {
  if (!env || typeof env !== 'object') return { kv: null, kvBinding: null };
  const preferred = ['LEXISLAB_KV', 'SEEFLOW_KV', 'CLUB_KV', 'KV'];
  for (const name of preferred) {
    const candidate = env[name];
    if (candidate && typeof candidate.get === 'function' && typeof candidate.put === 'function') {
      return { kv: candidate, kvBinding: name };
    }
  }
  for (const [name, candidate] of Object.entries(env)) {
    if (candidate && typeof candidate.get === 'function' && typeof candidate.put === 'function') {
      return { kv: candidate, kvBinding: name };
    }
  }
  return { kv: null, kvBinding: null };
}

async function loadPosts(kv) {
  const raw = await kv.get(CLUB_KV_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizePostRecord).filter(Boolean);
  } catch {
    return [];
  }
}

export async function onRequestGet(context) {
  try {
    const url = new URL(context.request.url);
    if (url.searchParams.get('section') === 'column') {
      const env = context && context.env ? context.env : {};
      const { kv } = resolveKv(env);
      if (!kv) return json({ ok: true, posts: [] });
      const posts = await loadPosts(kv);
      const columns = posts
        .filter(p => p && p.section === 'column')
        .map(({ authorKey, ...pub }) => pub);
      return json({ ok: true, posts: columns });
    }
  } catch {}
  return json({ ok: false, error: '请先登录账号后再访问 SeeFlow Club' }, 401);
}

export async function onRequestPost(context) {
  try {
    const env = context && context.env ? context.env : {};
    const { kv, kvBinding } = resolveKv(env);
    if (!kv) {
      return json({ ok: false, error: '未检测到 KV 存储绑定（请绑定 LEXISLAB_KV）' }, 503);
    }

    let body;
    try {
      body = await context.request.json();
    } catch {
      return json({ ok: false, error: '请求格式错误（非合法 JSON）' }, 400);
    }

    const normKey = normalizeKey(body && body.normKey);
    if (!normKey) {
      return json({ ok: false, error: '请先登录账号后再操作' }, 401);
    }

    const acctKey = toAccountKey(normKey);
    const adminSet = getAdminSet(env);
    const isAdmin = adminSet.has(normKey);
    const action = String((body && body.action) || 'list').trim();
    const posts = await loadPosts(kv);

    if (action === 'list') {
      return json({ ok: true, posts, isAdmin, kvBinding });
    }

    if (action === 'create') {
      const p = (body && body.post && typeof body.post === 'object') ? body.post : body;
      const section = normalizeSection(p && p.section);
      if (ADMIN_ONLY_SECTIONS.includes(section) && !isAdmin) {
        const label = section === 'announcement' ? '公告' : '专栏';
        return json({ ok: false, error: `仅管理员可在「${label}」发布内容` }, 403);
      }

      const maxTitle = ADMIN_ONLY_SECTIONS.includes(section) ? 120 : 60;
      const maxLen = ADMIN_ONLY_SECTIONS.includes(section) ? 15000 : 800;
      const title = String((p && p.title) || '').trim().slice(0, maxTitle);
      const content = String((p && p.content) || '').trim().slice(0, maxLen);
      if (!title || !content) {
        return json({ ok: false, error: '标题和正文不能为空' }, 400);
      }

      const category = section === 'discuss' ? normalizeCategory(p && p.category) : '';
      const postId = String((p && p.id) || ('p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)));
      const extras = section === 'column' ? sanitizeColumnExtras(p) : {};
      const cleanPost = {
        id: postId,
        section,
        category,
        title,
        author: String((p && p.author) || normKey).trim().slice(0, 40) || normKey,
        authorKey: acctKey,
        content,
        ...extras,
        createdAt: Number(p && p.createdAt) || Date.now(),
        likes: [],
        comments: []
      };

      const nextPosts = [cleanPost, ...posts.filter(item => item && item.id !== postId)].slice(0, 300);
      await kv.put(CLUB_KV_KEY, JSON.stringify(nextPosts));
      return json({ ok: true, posts: nextPosts, post: cleanPost, isAdmin, kvBinding });
    }

    if (action === 'update') {
      const postId = String((body && body.postId) || '').trim();
      const target = posts.find(item => item && item.id === postId);
      if (!target) {
        return json({ ok: false, error: '未找到要编辑的帖子' }, 404);
      }
      if (normalizeKey(target.authorKey) !== normKey && !isAdmin) {
        return json({ ok: false, error: '无权编辑他人的帖子' }, 403);
      }

      const section = normalizeSection(body.section);
      if (ADMIN_ONLY_SECTIONS.includes(section) && !isAdmin) {
        const label = section === 'announcement' ? '公告' : '专栏';
        return json({ ok: false, error: `仅管理员可将帖子归入「${label}」` }, 403);
      }

      const maxTitle = ADMIN_ONLY_SECTIONS.includes(section) ? 120 : 60;
      const maxLen = ADMIN_ONLY_SECTIONS.includes(section) ? 15000 : 800;
      const title = String(body.title || '').trim().slice(0, maxTitle);
      const content = String(body.content || '').trim().slice(0, maxLen);
      if (!title || !content) {
        return json({ ok: false, error: '标题和正文不能为空' }, 400);
      }

      target.section = section;
      target.category = section === 'discuss' ? normalizeCategory(body.category) : '';
      target.title = title;
      target.content = content;
      if (section === 'column') {
        const extras = sanitizeColumnExtras(body);
        if ('subtitle' in body) target.subtitle = extras.subtitle || '';
        if ('topic' in body) target.topic = extras.topic || '';
        if ('topicLabel' in body) target.topicLabel = extras.topicLabel || '';
        if ('chunks' in body) target.chunks = extras.chunks || [];
        if ('quiz' in body) target.quiz = extras.quiz || null;
        if ('speakPrompt' in body) target.speakPrompt = extras.speakPrompt || null;
      }
      target.updatedAt = Date.now();

      await kv.put(CLUB_KV_KEY, JSON.stringify(posts));
      return json({ ok: true, posts, isAdmin, kvBinding });
    }

    if (action === 'delete') {
      const postId = String((body && body.postId) || '').trim();
      const target = posts.find(item => item && item.id === postId);
      if (!target) {
        return json({ ok: true, posts, isAdmin, kvBinding });
      }
      if (normalizeKey(target.authorKey) !== normKey && !isAdmin) {
        return json({ ok: false, error: '无权删除他人的帖子' }, 403);
      }

      const nextPosts = posts.filter(item => item && item.id !== postId);
      await kv.put(CLUB_KV_KEY, JSON.stringify(nextPosts));
      return json({ ok: true, posts: nextPosts, isAdmin, kvBinding });
    }

    if (action === 'like') {
      const postId = String((body && body.postId) || '').trim();
      const target = posts.find(item => item && item.id === postId);
      if (target) {
        if (!Array.isArray(target.likes)) target.likes = [];
        const idx = target.likes.findIndex(k => normalizeKey(k) === normKey);
        if (idx >= 0) target.likes.splice(idx, 1);
        else target.likes.push(acctKey);
        await kv.put(CLUB_KV_KEY, JSON.stringify(posts));
      }
      return json({ ok: true, posts, isAdmin, kvBinding });
    }

    if (action === 'comment') {
      const postId = String((body && body.postId) || '').trim();
      const target = posts.find(item => item && item.id === postId);
      if (!target) {
        return json({ ok: false, error: '未找到要评论的帖子' }, 404);
      }

      const c = (body && body.comment && typeof body.comment === 'object') ? body.comment : body;
      const content = String((c && c.content) || '').trim().slice(0, 500);
      if (!content) {
        return json({ ok: false, error: '评论内容不能为空' }, 400);
      }

      const cleanComment = {
        id: String((c && c.id) || ('c_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6))),
        author: String((c && c.author) || normKey).trim().slice(0, 40) || normKey,
        authorKey: acctKey,
        content,
        createdAt: Number(c && c.createdAt) || Date.now()
      };

      if (!Array.isArray(target.comments)) target.comments = [];
      target.comments.push(cleanComment);
      await kv.put(CLUB_KV_KEY, JSON.stringify(posts));
      return json({ ok: true, posts, isAdmin, kvBinding });
    }

    return json({ ok: false, error: '不支持的操作类型: ' + action }, 400);
  } catch (err) {
    return json(
      { ok: false, error: '云端函数异常: ' + (err && err.message ? err.message : String(err)) },
      500
    );
  }
}