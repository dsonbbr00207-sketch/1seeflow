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
  if (await env.LEXISLAB_KV.get(userKey)) {
    return jsonResp({ ok: false, error: `账号「${body.username || normKey}」已被注册，请直接登录` }, 409);
  }
  const username = String(body.username || normKey).trim();
  await env.LEXISLAB_KV.put(userKey, JSON.stringify({ username, passwordHash, createdAt: Date.now() }));
  const initialChunks = Array.isArray(body.chunks) ? body.chunks : [];
  await env.LEXISLAB_KV.put(dataKey, JSON.stringify({ chunks: initialChunks, fsrs: {}, updatedAt: Date.now() }));
  return jsonResp({ ok: true, username, chunks: initialChunks });
}
