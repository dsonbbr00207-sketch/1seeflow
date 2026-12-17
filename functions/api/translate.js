const KV_CACHE_PREFIX = 'tr_v5:';
const KV_TTL_SECONDS = 60 * 60 * 24 * 90; // 90 days
const EDGE_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const EDGE_CACHE_ORIGIN = 'https://seeflow-tr-cache.internal/v5/';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    }
  });
}

function resolveKv(env) {
  if (!env || typeof env !== 'object') return null;
  const preferred = ['LEXISLAB_KV', 'SEEFLOW_KV', 'TRANSLATE_KV', 'KV'];
  for (const name of preferred) {
    const c = env[name];
    if (c && typeof c.get === 'function' && typeof c.put === 'function') return c;
  }
  for (const c of Object.values(env)) {
    if (c && typeof c.get === 'function' && typeof c.put === 'function') return c;
  }
  return null;
}

function resolveGeminiKey(env) {
  if (!env || typeof env !== 'object') return '';
  const preferred = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_AI_KEY', 'GEMINI_KEY', 'API_KEY'];
  for (const name of preferred) {
    if (typeof env[name] === 'string' && env[name].trim()) return env[name].trim();
  }
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && v.trim() && /gemini|google.*key/i.test(k)) return v.trim();
  }
  return '';
}

function getEdgeCache() {
  try {
    if (typeof caches !== 'undefined' && caches && caches.default) return caches.default;
  } catch {}
  return null;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...(options || {}), signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function cleanTranslation(raw) {
  return String(raw || '')
    .trim()
    .replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, '')
    .replace(/^翻译[:：]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMatchText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[.,!?;:"'()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function makeCacheId(to, text) {
  const normalized = `${String(to || 'zh-Hans').toLowerCase()}:${String(text || '').trim().toLowerCase()}`;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function readEdgeCache(edgeCache, cacheId) {
  if (!edgeCache || !cacheId) return null;
  try {
    const res = await edgeCache.match(new Request(EDGE_CACHE_ORIGIN + cacheId, { method: 'GET' }));
    if (!res) return null;
    const data = await res.json();
    if (data && data.translation) return data;
  } catch {}
  return null;
}

function writeEdgeCache(context, edgeCache, cacheId, payload) {
  if (!edgeCache || !cacheId || !payload) return;
  const req = new Request(EDGE_CACHE_ORIGIN + cacheId, { method: 'GET' });
  const res = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${EDGE_TTL_SECONDS}`
    }
  });
  const p = edgeCache.put(req, res).catch(() => {});
  if (context && typeof context.waitUntil === 'function') context.waitUntil(p);
}

function writeKvCache(context, kv, cacheId, payload) {
  if (!kv || !cacheId || !payload) return;
  const p = kv
    .put(KV_CACHE_PREFIX + cacheId, JSON.stringify(payload), { expirationTtl: KV_TTL_SECONDS })
    .catch(() => {});
  if (context && typeof context.waitUntil === 'function') context.waitUntil(p);
}

async function translateViaAzure(env, text, to, attempts) {
  const key = env && env.AZURE_TRANSLATOR_KEY ? String(env.AZURE_TRANSLATOR_KEY).trim() : '';
  if (!key) return null;
  const region = String(env.AZURE_TRANSLATOR_REGION || env.AZURE_REGION || 'eastasia').trim();
  const endpoint = String(env.AZURE_TRANSLATOR_ENDPOINT || 'https://api.cognitive.microsofttranslator.com')
    .trim()
    .replace(/\/+$/, '');
  const url = `${endpoint}/translate?api-version=3.0&to=${encodeURIComponent(to || 'zh-Hans')}`;

  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': key,
          'Ocp-Apim-Subscription-Region': region,
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify([{ Text: text }])
      },
      1800
    );
    if (!res.ok) {
      attempts.push(`azure:${res.status}`);
      return null;
    }
    const data = await res.json();
    const translated = cleanTranslation(data?.[0]?.translations?.[0]?.text);
    if (!translated) {
      attempts.push('azure:empty');
      return null;
    }
    return { translation: translated, engine: 'azure' };
  } catch (e) {
    attempts.push('azure:' + (e && e.name === 'AbortError' ? 'timeout' : 'err'));
    return null;
  }
}

async function translateViaYoudao(text, to, attempts) {
  if (!String(to || 'zh-Hans').toLowerCase().startsWith('zh')) return null;
  const url = `https://dict.youdao.com/jsonapi_s?doctype=json&jsonversion=4&le=en&q=${encodeURIComponent(text)}`;
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' }
      },
      1500
    );
    if (!res.ok) {
      attempts.push(`youdao:${res.status}`);
      return null;
    }
    const d = await res.json();
    const normInput = normalizeMatchText(text);
    const wordCount = normInput ? normInput.split(' ').length : 0;
    const isSentence = wordCount >= 5 || /[.!?]$/.test(text.trim());
    let translated = '';

    // 1. Full sentence NMT translation
    if (d && d.fanyi && d.fanyi.tran) {
      translated = cleanTranslation(d.fanyi.tran);
    }

    // 2. Dictionary entry ONLY if not a sentence AND headword strictly matches input
    if (!translated && !isSentence && d && d.ec && d.ec.word && Array.isArray(d.ec.word.trs) && d.ec.word.trs.length) {
      const headword = normalizeMatchText(d.ec.word['return-phrase'] || (d.simple && d.simple.query) || '');
      if (headword && headword === normInput) {
        const parts = d.ec.word.trs
          .slice(0, 2)
          .map(t => `${t.pos ? t.pos + ' ' : ''}${t.tran || ''}`.trim())
          .filter(Boolean);
        translated = cleanTranslation(parts.join('；'));
      }
    }

    // 3. Web phrase translation ONLY if not a sentence AND key strictly matches input
    if (!translated && !isSentence && d && d.web_trans && Array.isArray(d.web_trans['web-translation'])) {
      const exact = d.web_trans['web-translation'].find(
        item => item && normalizeMatchText(item.key) === normInput
      );
      if (exact && Array.isArray(exact.trans)) {
        const vals = exact.trans.slice(0, 2).map(x => x && x.value).filter(Boolean);
        translated = cleanTranslation(vals.join(' / '));
      }
    }

    if (!translated || translated.toLowerCase() === text.toLowerCase()) {
      attempts.push('youdao:nomatch');
      return null;
    }
    return { translation: translated, engine: 'youdao' };
  } catch (e) {
    attempts.push('youdao:' + (e && e.name === 'AbortError' ? 'timeout' : 'err'));
    return null;
  }
}

async function translateViaGemini(env, text, to, attempts) {
  const apiKey = resolveGeminiKey(env);
  if (!apiKey) {
    attempts.push('gemini:nokey');
    return null;
  }
  const targetLang = String(to || 'zh-Hans').toLowerCase().startsWith('zh') ? '自然地道的简体中文' : to;
  const models = [
    env.GEMINI_TRANSLATE_MODEL,
    'gemini-flash-lite-latest',
    'gemini-2.5-flash',
    'gemini-2.0-flash'
  ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const genCfg = {
        temperature: 0.1,
        maxOutputTokens: 120
      };
      // Disable thinking tokens on 2.5 models for sub-second translation latency
      if (model.includes('2.5') || model.includes('latest')) {
        genCfg.thinkingConfig = { thinkingBudget: 0 };
      }
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              role: 'user',
              parts: [{ text: `请把下面英文翻译成简洁、${targetLang}。只输出译文，不要引号和解释：\n${text}` }]
            }],
            generationConfig: genCfg
          })
        },
        3200
      );
      if (!res.ok) {
        attempts.push(`gemini(${model}):${res.status}`);
        continue;
      }
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      const translated = cleanTranslation(raw);
      if (translated) return { translation: translated, engine: 'gemini-ai' };
      attempts.push(`gemini(${model}):empty`);
    } catch (e) {
      attempts.push(`gemini(${model}):` + (e && e.name === 'AbortError' ? 'timeout' : 'err'));
    }
  }
  return null;
}

function firstValid(promises) {
  return new Promise((resolve) => {
    let remaining = promises.length;
    if (remaining === 0) return resolve(null);
    let settled = false;
    promises.forEach((p) => {
      Promise.resolve(p)
        .then((val) => {
          if (!settled && val && val.translation) {
            settled = true;
            resolve(val);
          } else {
            remaining--;
            if (!settled && remaining === 0) resolve(null);
          }
        })
        .catch(() => {
          remaining--;
          if (!settled && remaining === 0) resolve(null);
        });
    });
  });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    }
  });
}

export async function onRequestPost(context) {
  const startedAt = Date.now();
  try {
    const env = context && context.env ? context.env : {};
    let body;
    try {
      body = await context.request.json();
    } catch {
      return json({ ok: false, error: '请求格式错误（非合法 JSON）' }, 400);
    }

    const text = String((body && body.text) || '').trim().slice(0, 600);
    const to = String((body && body.to) || 'zh-Hans').trim() || 'zh-Hans';
    const force = Boolean(body && body.force);
    if (!text) {
      return json({ ok: false, error: '待翻译文本不能为空' }, 400);
    }

    const edgeCache = getEdgeCache();
    const kv = resolveKv(env);
    const cacheId = await makeCacheId(to, text);

    // Tier 1 & 2: Edge Memory Cache (5-15ms) -> KV Global Cache (30-60ms)
    if (!force) {
      const edgeHit = await readEdgeCache(edgeCache, cacheId);
      if (edgeHit && edgeHit.translation) {
        return json({
          ok: true,
          translation: edgeHit.translation,
          engine: edgeHit.engine || 'cache',
          cached: 'edge',
          ms: Date.now() - startedAt
        });
      }

      if (kv) {
        try {
          const kvRaw = await kv.get(KV_CACHE_PREFIX + cacheId);
          if (kvRaw) {
            const parsed = JSON.parse(kvRaw);
            if (parsed && parsed.translation) {
              writeEdgeCache(context, edgeCache, cacheId, parsed);
              return json({
                ok: true,
                translation: parsed.translation,
                engine: parsed.engine || 'cache',
                cached: 'kv',
                ms: Date.now() - startedAt
              });
            }
          }
        } catch {}
      }
    }

    const attempts = [];
    let result = null;

    if (force) {
      // User explicitly clicked 「↻ 重新翻译」: go straight to Gemini AI for a high-quality fresh translation
      result = await translateViaGemini(env, text, to, attempts);
      if (!result && env && env.AZURE_TRANSLATOR_KEY) {
        result = await translateViaAzure(env, text, to, attempts);
      }
      if (!result) {
        result = await translateViaYoudao(text, to, attempts);
      }
    } else {
      // Normal fast path: race Azure (if configured) + Youdao (77ms for words/idioms) + Gemini (thinkingBudget=0)
      const racers = [
        translateViaYoudao(text, to, attempts),
        translateViaGemini(env, text, to, attempts)
      ];
      if (env && env.AZURE_TRANSLATOR_KEY) {
        racers.unshift(translateViaAzure(env, text, to, attempts));
      }
      result = await firstValid(racers);
    }

    if (!result || !result.translation) {
      return json({
        ok: false,
        error: '翻译服务暂时繁忙，请稍后重试',
        attempts,
        ms: Date.now() - startedAt
      }, 502);
    }

    const cachePayload = { translation: result.translation, engine: result.engine };
    writeEdgeCache(context, edgeCache, cacheId, cachePayload);
    writeKvCache(context, kv, cacheId, cachePayload);

    return json({
      ok: true,
      translation: result.translation,
      engine: result.engine,
      cached: false,
      ms: Date.now() - startedAt
    });
  } catch (err) {
    return json(
      { ok: false, error: '翻译接口异常: ' + (err && err.message ? err.message : String(err)) },
      500
    );
  }
}
