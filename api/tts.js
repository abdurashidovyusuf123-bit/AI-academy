// Hissiyotli ovoz (Gemini TTS). Kalit faqat serverda (GEMINI_API_KEY) turadi.
// Ixtiyoriy Vercel env: TTS_MODEL (standart: gemini-3.8-flash-tts)

const LANG_NAMES = { uz: 'Uzbek', ru: 'Russian', en: 'English', zh: 'Mandarin Chinese', ja: 'Japanese', ko: 'Korean', ar: 'Arabic' };

const PERSONAS = {
  tutor: {
    voice: 'Sulafat',
    style: 'a warm, expressive and emotionally engaged teacher. Natural human pacing with lively intonation that follows the meaning: real enthusiasm for exciting ideas, gentle empathy for difficulties, curiosity on questions, a smile in the voice. Smooth, fluent and clearly articulated. Never robotic, never monotone.'
  },
  friend: {
    voice: 'Puck',
    style: 'a cheerful, playful and affectionate best friend. Very expressive, emotional and natural: laughs, teases, shows excitement and sympathy as the words demand. Smooth, fluent and crisp. Never robotic, never monotone.'
  }
};

function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function fetchT(url, opts, ms) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(to); }
}

function findAudio(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'audio' && typeof node.data === 'string') return node;
  if (node.inlineData && typeof node.inlineData.data === 'string') return { data: node.inlineData.data, mime: node.inlineData.mimeType };
  for (const k of Object.keys(node)) {
    const r = findAudio(node[k]);
    if (r) return r;
  }
  return null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'GEMINI_API_KEY topilmadi' });

  const { text, lang, persona } = req.body || {};
  const clean = String(text || '').trim().slice(0, 700);
  if (!clean) return res.status(400).json({ error: 'Matn bo\'sh' });
  const p = PERSONAS[persona] || PERSONAS.tutor;
  const langName = LANG_NAMES[lang] || 'English';
  const style = `Speak in ${langName} as ${p.style}`;

  try {
    // 1) Yangi Interactions API
    const model = process.env.TTS_MODEL || 'gemini-3.8-flash-tts';
    let r = null;
    try {
      r = await fetchT('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          model,
          input: [{ type: 'user_input', content: [{ type: 'text', text: clean, annotations: [{ type: 'speech_metadata', style }] }] }],
          response_format: { type: 'audio' },
          generation_config: { speech_config: [{ voice: p.voice }] }
        })
      }, 7000);
    } catch (e) { r = null; }   // kutish vaqti tugadi — zaxira modelga o'tamiz
    if (r && r.ok) {
      const data = await r.json();
      const a = findAudio(data);
      if (a && a.data) {
        const raw = Buffer.from(a.data, 'base64');
        const isWav = raw.slice(0, 4).toString() === 'RIFF';
        const wav = isWav ? raw : pcmToWav(raw);
        return res.status(200).json({ audio: wav.toString('base64'), mime: 'audio/wav' });
      }
    }

    // 2) Zaxira: eski generateContent TTS
    const old = process.env.TTS_FALLBACK_MODEL || 'gemini-2.5-flash-preview-tts';
    r = await fetchT(`https://generativelanguage.googleapis.com/v1beta/models/${old}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Say in ${langName}, ${p.style}\n\n${clean}` }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: p.voice } } }
        }
      })
    }, 5000);
    if (!r.ok) return res.status(502).json({ error: 'TTS ishlamadi', status: r.status });
    const data = await r.json();
    const a = findAudio(data);
    if (!a || !a.data) return res.status(502).json({ error: 'Ovoz qaytmadi' });
    const raw = Buffer.from(a.data, 'base64');
    const wav = raw.slice(0, 4).toString() === 'RIFF' ? raw : pcmToWav(raw);
    return res.status(200).json({ audio: wav.toString('base64'), mime: 'audio/wav' });
  } catch (err) {
    return res.status(500).json({ error: 'Server xatoligi', details: String(err) });
  }
}
