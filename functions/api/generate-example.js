function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function handleGenerate(chunk, env) {
  if (!env.AI) return jsonResp({ ok: false, error: '未绑定 Workers AI（请在 Pages Settings -> Bindings 添加变量名 AI）' }, 503);
  if (!chunk) return jsonResp({ ok: false, error: '缺少语块' }, 400);

  try {
    const aiRes = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [
        {
          role: 'system',
          content: 'You are an expert English-Chinese lexicographer. Return ONLY a JSON object with keys: "zone" ("spoken" or "written"), "meaning" (concise Chinese definition), and "examples" (array of 2 objects, each with "en" natural idiomatic English sentence using the exact chunk, and "cn" natural Chinese translation). Never write meta sentences like "Native speakers often use...".'
        },
        {
          role: 'user',
          content: `Chunk/expression: "${chunk}"`
        }
      ],
      response_format: { type: 'json_object' },
      max_tokens: 350,
      temperature: 0.5
    });

    const raw = typeof aiRes?.response === 'object' ? JSON.stringify(aiRes.response) : String(aiRes?.response || aiRes?.result || '').trim();
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return jsonResp({ ok: false, error: 'AI 返回格式异常', raw }, 502);

    const parsed = JSON.parse(match[0]);
    const examples = Array.isArray(parsed.examples)
      ? parsed.examples
          .filter(ex => ex && ex.en)
          .slice(0, 2)
          .map(ex => ({ en: String(ex.en).trim(), cn: String(ex.cn || '').trim() }))
      : [];

    if (!parsed.meaning && examples.length === 0) {
      return jsonResp({ ok: false, error: 'AI 生成为空', raw }, 502);
    }

    return jsonResp({
      ok: true,
      zone: parsed.zone === 'written' ? 'written' : 'spoken',
      meaning: String(parsed.meaning || '').trim(),
      examples
    });
  } catch (e) {
    return jsonResp({ ok: false, error: 'AI 调用异常: ' + (e?.message || String(e)) }, 502);
  }
}

export async function onRequestPost({ request, env }) {
  let body = {};
  try { body = await request.json(); } catch (e) { return jsonResp({ ok: false, error: '请求格式错误' }, 400); }
  return handleGenerate(String(body.chunk || '').trim(), env);
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  return handleGenerate((url.searchParams.get('chunk') || '').trim(), env);
}
