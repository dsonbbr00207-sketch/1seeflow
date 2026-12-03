function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.LEXISLAB_KV) return jsonResp({ ok: false, error: '未绑定 KV 数据库（请检查变量名是否为 LEXISLAB_KV）' }, 500);
  let body = {};
  try { body = await request.json(); } catch (e) { return jsonResp({ ok: false, error: '请求格式错误' }, 400); }

  const normKey = String(body.normKey || '').trim().toLowerCase();
  const passwordHash = String(body.passwordHash || '').trim();
  if (!normKey || !passwordHash) return jsonResp({ ok: false, error: '缺少账号或密码凭证' }, 400);

  const userKey = `user:${encodeURIComponent(normKey)}`;
  const dataKey = `data:${encodeURIComponent(normKey)}`;
  const userRaw = await env.LEXISLAB_KV.get(userKey);
  if (!userRaw) return jsonResp({ ok: false, error: '账号不存在' }, 404);

  const userObj = JSON.parse(userRaw);
  if (userObj.passwordHash !== passwordHash) return jsonResp({ ok: false, error: '登录凭证无效' }, 401);

  const chunks = Array.isArray(body.chunks) ? body.chunks : [];
  const fsrs = (body.fsrs && typeof body.fsrs === 'object') ? body.fsrs : {};
  await env.LEXISLAB_KV.put(dataKey, JSON.stringify({ chunks, fsrs, updatedAt: Date.now() }));
  return jsonResp({ ok: true, count: chunks.length });
}
