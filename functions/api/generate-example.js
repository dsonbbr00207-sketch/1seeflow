function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.AI) return jsonResp({ ok: false, error: '未绑定 Workers AI（变量名需为 AI）' }, 503);

  let body = {};
  try { body = await request.json(); } catch (e) { return jsonResp({ ok: false, error: '请求格式错误' }, 400); }
  const chunk = String(body.chunk || '').trim();
  if (!chunk) return jsonResp({ ok: false, error: '缺少语块' }, 400);

  try {
    const aiRes = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
      messages: [
        {
          role: 'system',
          content: 'You are an expert bilingual English-Chinese lexicographer. Return ONLY valid JSON with no markdown fences: {"zone":"spoken" or "written","meaning":"简明自然中文释义","examples":[{"en":"natural idiomatic English sentence using the exact chunk","cn":"地道中文翻译"},{"en":"another natural sentence in a different real-life context","cn":"地道中文翻译"}]}. Never write meta sentences like "Native speakers often use...".'
        },
        {
          role: 'user',
          content: `Chunk/expression: "${chunk}"`
        }
      ],
      max_tokens: 350,
      temperature: 0.5
    });

    const raw = String((aiRes && (aiRes.response || aiRes.result)) || '').trim();
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return jsonResp({ ok: false, error: 'AI 返回格式异常' }, 502);

    const parsed = JSON.parse(match[0]);
    const examples = Array.isArray(parsed.examples)
      ? parsed.examples
          .filter(ex => ex && ex.en)
          .slice(0, 2)
          .map(ex => ({ en: String(ex.en).trim(), cn: String(ex.cn || '').trim() }))
      : [];

    if (!parsed.meaning && examples.length === 0) {
      return jsonResp({ ok: false, error: 'AI 生成为空' }, 502);
    }

    return jsonResp({
      ok: true,
      zone: parsed.zone === 'written' ? 'written' : 'spoken',
      meaning: String(parsed.meaning || '').trim(),
      examples
    });
  } catch (e) {
    return jsonResp({ ok: false, error: 'AI 调用失败' }, 502);
  }
}
