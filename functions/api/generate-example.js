function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function handleGenerate(chunk, env) {
  if (!env.AI) return jsonResp({ ok: false, error: '未绑定 Workers AI（变量名需为 AI）' }, 503);
  if (!chunk) return jsonResp({ ok: false, error: '缺少语块' }, 400);

  try {
    const aiRes = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [
        {
          role: 'system',
          content: `你是一名精通英汉双语的词典与口语教学专家。请针对用户提供的英文语块/表达，返回纯 JSON（不要加 markdown 代码块），包含：
1. "zone": "spoken" 或 "written"
2. "meaning": 准确、自然的简明中文释义（15字以内）
3. "examples": 恰好 2 条真实生活场景中的地道英文例句及自然中文翻译。严禁生成解释词义的元句子。

示例输入: "call it a day"
示例输出:
{"zone":"spoken","meaning":"到此为止；收工休息","examples":[{"en":"We've been debugging this for four hours—let's call it a day and pick it up tomorrow.","cn":"这段代码我们已经排查四个小时了，今天就到这儿吧，明天继续。"},{"en":"After finishing the final presentation slide, she finally decided to call it a day.","cn":"做完最后一页演示文稿后，她终于决定收工休息了。"}]}`
        },
        {
          role: 'user',
          content: `请为这个英文语块生成释义和 2 条地道例句： "${chunk}"`
        }
      ],
      max_tokens: 500,
      temperature: 0.4
    });

    const raw = typeof aiRes?.response === 'object'
      ? JSON.stringify(aiRes.response)
      : String(aiRes?.response || aiRes?.result || '').trim();

    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return jsonResp({ ok: false, error: 'AI 返回格式异常', raw }, 502);

    const parsed = JSON.parse(match[0]);
    const examples = Array.isArray(parsed.examples)
      ? parsed.examples
          .filter(ex => ex && ex.en && String(ex.en).trim().length > 5)
          .slice(0, 2)
          .map(ex => ({ en: String(ex.en).trim(), cn: String(ex.cn || '').trim() }))
      : [];

    if (examples.length === 0) {
      return jsonResp({ ok: false, error: 'AI 未生成有效例句', raw }, 502);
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
