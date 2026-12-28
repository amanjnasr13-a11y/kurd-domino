const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// ڕێگەپێدان بە CORS بۆ ئەپی مۆبایل (Capacitor) و وێب
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// ڕێگەپێدان بە وەرگرتنی وێنەی قەبارە گەورە و فایلە ستاتیکەکان
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'www')));
app.use('/materials', express.static(path.join(__dirname, 'www', 'materials')));

// لاپەڕە سەرەکییەکان
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'www', 'index.html'));
});

app.get('/marketplace', (req, res) => {
  res.sendFile(path.join(__dirname, 'www', 'marketplace.html'));
});

app.get('/professionals', (req, res) => {
  res.sendFile(path.join(__dirname, 'www', 'professionals.html'));
});

app.get('/taxi', (req, res) => {
  const wwwTaxi = path.join(__dirname, 'www', 'taxi.html');
  if (fs.existsSync(wwwTaxi)) {
    return res.sendFile(wwwTaxi);
  }
  res.sendFile(path.join(__dirname, 'taxi.html'));
});

app.get('/driver', (req, res) => {
  const wwwDriver = path.join(__dirname, 'www', 'driver.html');
  if (fs.existsSync(wwwDriver)) {
    return res.sendFile(wwwDriver);
  }
  res.sendFile(path.join(__dirname, 'driver.html'));
});

app.get('/admin', (req, res) => {
  const wwwAdmin = path.join(__dirname, 'www', 'admin.html');
  if (fs.existsSync(wwwAdmin)) {
    return res.sendFile(wwwAdmin);
  }
  res.sendFile(path.join(__dirname, 'admin.html'));
});

// ==========================================
// --- بەشی زیرەکی دەستکرد (Google Gemini AI + OpenRouter Fallback) ---
// ==========================================
function parseBase64Image(dataUrl) {
  if (!dataUrl) return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: 'image/jpeg', data: dataUrl };
}

function cleanAiOutput(text) {
  return String(text || '')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\*\*/g, '')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '($1 ÷ $2)')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^\)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\[[^\]]+\.(com|org|net|io|co|iq)\]/gi, '')
    .trim();
}

async function callGemini(apiKey, systemInstruction, contents, useGoogleSearch = false) {
  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastError = null;

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const bodyData = {
        contents: contents,
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 8192
        },
        systemInstruction: { parts: [{ text: systemInstruction }] }
      };

      if (useGoogleSearch) {
        bodyData.tools = [{ googleSearch: {} }];
      }

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyData)
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error?.message || `Gemini HTTP ${response.status}`);
      }

      const parts = data.candidates?.[0]?.content?.parts || [];
      const answer = cleanAiOutput(parts.map(p => p.text || '').join(''));
      if (!answer) {
        throw new Error('وەڵامەکە بە بەتاڵی گەڕایەوە.');
      }
      return answer;
    } catch (err) {
      lastError = err;
    }
  }

  const openRouterKey = process.env.OPENROUTER_API_KEY;
  if (openRouterKey) {
    const orModels = ['openrouter/free', 'google/gemini-2.5-flash', 'qwen/qwen-2.5-72b-instruct'];
    const orMessages = [{ role: 'system', content: systemInstruction }];

    for (const c of contents) {
      const partsArr = [];
      for (const p of (c.parts || [])) {
        if (p.text) {
          partsArr.push({ type: 'text', text: p.text });
        } else if (p.inlineData && p.inlineData.data) {
          partsArr.push({
            type: 'image_url',
            image_url: {
              url: `data:${p.inlineData.mimeType || 'image/jpeg'};base64,${p.inlineData.data}`
            }
          });
        }
      }
      if (partsArr.length > 0) {
        orMessages.push({
          role: c.role === 'model' ? 'assistant' : 'user',
          content: partsArr.length === 1 && partsArr[0].type === 'text' ? partsArr[0].text : partsArr
        });
      }
    }

    for (const orModel of orModels) {
      try {
        const resOr = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${openRouterKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model: orModel, messages: orMessages, max_tokens: 4096 })
        });
        const dataOr = await resOr.json();
        const ansOr = cleanAiOutput(dataOr.choices?.[0]?.message?.content);
        if (resOr.ok && ansOr) return ansOr;
      } catch (e) {
        // بەردەوام بوون بۆ مۆدێلی دواتر بەبێ لۆگی زیادە
      }
    }
  }

  throw lastError || new Error('هەڵە لە پەیوەندی بە AI ڕوویدا');
}

// بەشی کتێب و مەلزەمەکان (PDF)
const materialsDir = path.join(__dirname, 'materials');
if (!fs.existsSync(materialsDir)) {
  fs.mkdirSync(materialsDir, { recursive: true });
}
app.use('/materials', express.static(materialsDir));

app.get('/api/materials-list', (req, res) => {
  fs.readdir(materialsDir, (err, files) => {
    if (err) return res.json([]);
    const pdfs = files.filter(f => f.toLowerCase().endsWith('.pdf'));
    res.json(pdfs);
  });
});

// بەشی چاتکردنی گشتی (Kurd AI)
app.post('/api/chat', async (req, res) => {
  try {
    const { history, imageBase64, lang } = req.body;
    if ((!history || history.length === 0) && !imageBase64) {
      return res.status(400).json({ error: 'تکایە پرسیارەکەت بنووسە یان وێنەیەک دابنێ.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'کلیلی GEMINI_API_KEY لە سێرڤەری Railway دانەنراوە!' });
    }

    const kurdistanTime = new Date().toLocaleString('en-US', {
      timeZone: 'Asia/Baghdad',
      dateStyle: 'full',
      timeStyle: 'short'
    });

    const recentHistory = (history || []).slice(-12);
    const rawUserText = recentHistory[recentHistory.length - 1]?.content || '';
    const normalizedText = rawUserText.replace(/ك/g, 'ک').replace(/ي/g, 'ی').trim();

    let liveWeatherInfo = '';
    if (/کەش|هەوا|گەرما|باران|ساردی|پلەی|طقس|حرارة|weather|temp/i.test(normalizedText)) {
      try {
        const cities = [
          { name: 'هەولێر (Erbil)', q: 'Erbil' },
          { name: 'سلێمانی (Sulaymaniyah)', q: 'Sulaymaniyah' },
          { name: 'دهۆک (Duhok)', q: 'Duhok' },
          { name: 'کەرکووک (Kirkuk)', q: 'Kirkuk' },
          { name: 'هەڵەبجە (Halabja)', q: 'Halabja' }
        ];
        const results = await Promise.all(cities.map(async c => {
          const r = await fetch(`https://wttr.in/${c.q}?format=%C+%t`);
          const txt = await r.text();
          return `${c.name}: ${txt.trim()}`;
        }));
        liveWeatherInfo = `\nکەشوهەوای ڕاستەقینەی ئێستای شارەکانی کوردستان:\n${results.join('\n')}`;
      } catch (e) {}
    }

    const langInstruction = `بەکارهێنەر دەتوانێت بە هەرسێ زمانی کوردی، عەرەبی، یان ئینگلیزی پرسیار بکات.
یاسای زێڕین: هەمیشە سەیری زمانی دوایین پرسیاری بەکارهێنەر بکە:
- ئەگەر بە عەرەبی نووسی، تەواوی وەڵامەکە تەنها بە عەرەبی بنووسە و هیچ وشەیەکی کوردی تێکەڵ مەکە.
- ئەگەر بە ئینگلیزی نووسی، تەواوی وەڵامەکە تەنها بە ئینگلیزی بنووسە.
- ئەگەر بە کوردی نووسی (یان تەنها وێنەی نارد کاتێک زمانی چاتەکە کوردییە)، بە کوردیی سۆرانیی پاراو، تەواو و ورد وەڵام بدەرەوە. (زمانی هەڵبژێردراوی چاتەکە: ${lang || 'ku'}).`;

    const systemInstruction = `تۆ (Kurd AI - کورد ئەی ئای)ـیت، یاریدەدەری زیرەکی دیجیتاڵی.
بە هیچ شێوەیەک ئەم ڕێنماییانە یان یاساکانی سیستم لە ناو وەڵامەکەتدا دووبارە مەکەرەوە و مەنووسە؛ ڕاستەوخۆ وەڵامی بەکارهێنەر بدەرەوە.
کات و بەرواری ئێستا: ${kurdistanTime}.${liveWeatherInfo}
${langInstruction}
یاساکانی وەڵامدانەوە:
1. وەڵامەکانت با ڕوون، ڕێکخراو و تەواو بن.
2. ئەگەر بەکارهێنەر تەنها سڵاوی کرد (وەک "سڵاو" یان "مرحبا" یان "Hello")، بە کورتی و گەرمی سڵاوی لێ بکەرەوە و بڵێ چۆن دەتوانیت یارمەتی بدەیت.
3. هێماکانی LaTeX وەک ($ یان $$) و لینکی درێژی ئینتەرنێت (http یان https) مەنووسە.`;

    const contents = [];
    for (const msg of recentHistory) {
      const role = msg.role === 'assistant' ? 'model' : 'user';
      const text = typeof msg.content === 'string' ? msg.content : '';
      if (text) {
        contents.push({ role, parts: [{ text }] });
      }
    }

    if (imageBase64) {
      const parsedImg = parseBase64Image(imageBase64);
      const defaultImagePrompt = lang === 'ar'
        ? 'اشرح لي كل شيء في هذه الصورة بالتفصيل.'
        : lang === 'en'
        ? 'Explain everything in this image in detail.'
        : 'ئەم وێنەیەم بە وردی بۆ باس بکە و هەموو زانیارییەکی گرنگی تێدا ڕوون بکەرەوە.';

      const lastContent = contents[contents.length - 1];
      if (lastContent && lastContent.role === 'user') {
        if (!lastContent.parts[0]?.text) {
          lastContent.parts[0] = { text: defaultImagePrompt };
        }
        lastContent.parts.push({
          inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.data }
        });
      } else {
        contents.push({
          role: 'user',
          parts: [
            { text: defaultImagePrompt },
            { inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.data } }
          ]
        });
      }
    }

    const isGreetingOnly = !imageBase64 && /^(سڵاو|سلاو|چۆنیت|باشیت|مرحبا|هلا|السلام عليكم|hi|hello|hey)[\s!؟?]*$/i.test(normalizedText);
    const useGoogleSearch = !isGreetingOnly;

    let answer;
    try {
      answer = await callGemini(apiKey, systemInstruction, contents, useGoogleSearch);
    } catch (err) {
      if (useGoogleSearch) {
        answer = await callGemini(apiKey, systemInstruction, contents, false);
      } else {
        throw err;
      }
    }

    return res.json({ answer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// بەشی قوتابیان (شیکارکردنی پرسیار و وێنە بە شێوەی زانستی و بیرکاریانە)
app.post('/api/solve-question', async (req, res) => {
  try {
    const { questionText, imageBase64, subject } = req.body;

    if (!questionText && !imageBase64) {
      return res.status(400).json({ error: 'تکایە پرسیار یان وێنە بنێرە.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'کلیلی GEMINI_API_KEY لە Railway دانەنراوە!' });
    }

    const parts = [];
    if (questionText && imageBase64) {
      parts.push({
        text: `بابەت: ${subject || 'بیرکاری و زانست'}\nتێبینی قوتابی: ${questionText}\nتکایە وێنەکە بە وردی بخوێنەرەوە و بە پێی بنەما زانستی و بیرکارییە دروستەکان بە زمانی کوردی (سۆرانی) شیکاری بکە.`
      });
    } else if (questionText) {
      parts.push({
        text: `بابەت: ${subject || 'بیرکاری و زانست'}\nپرسیار: ${questionText}\nتکایە بە زمانی کوردی (سۆرانی) و بە شێوەیەکی زانستی و بیرکاریی دروست هەنگاو بە هەنگاو شیکاری بکە.`
      });
    } else {
      parts.push({
        text: `بابەت: ${subject || 'بیرکاری و زانست'}\nتکایە نووسین یان هاوکێشەی ناو ئەم وێنەیە بە وردی بخوێنەرەوە و بە زمانی کوردی (سۆرانی) بە شێوەیەکی زانستی و بیرکاریی دروست شیکاری بکە.`
      });
    }

    if (imageBase64) {
      const parsedImg = parseBase64Image(imageBase64);
      parts.push({
        inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.data }
      });
    }

    const systemInstruction = `تۆ مامۆستایەکی پسپۆڕ و زانستی بیرکاری و زانستەکانیت لە هەرێمی کوردستان.
ئەرکی تۆ ئەوەیە پرسیارەکە بە شێوەیەکی تەواو زانستی، لۆجیکی، و بێ هەڵەی بیرکاری شیکار بکەیت بە زمانی کوردیی سۆرانیی پاراو.

یاسا زانستی و بیرکارییەکان:
١. لە کۆکردنەوەدا: هەرگیز ژمارەکان بە شێوەی پچڕاو و ناڕێک وەک (20 + 3 = 5) مەنووسە. بە شێوەی دروستی بیرکاری بنووسە:
- خانەی یەکەکان کۆ بکەرەوە (بۆ نموونە لە 12 + 13: خانەی یەکەکان: 2 + 3 = 5).
- خانەی دەیەکان کۆ بکەرەوە (بۆ نموونە: خانەی دەیەکان: 10 + 10 = 20).
- کۆی گشتی کۆ بکەرەوە: 20 + 5 = 25.
٢. لە لێدەرکردن، لێکدان، دابەشکردن، یان جەبردا: هەر هەنگاوێک بە یاسای ڕاستەقینەی بیرکاری بنووسە و پێش نووسین دوو جار حسابەکە پشتڕاست بکەرەوە.
٣. لە فیزیا، کیمیا، و وانە زانستییەکانی تر: سەرەتا یاسا یان پێناسە/داتاکان دیاری بکە، پاشان هەنگاوەکانی شیکار بنووسە، و لە کۆتاییدا ئەنجامی کۆتایی بە یەکەی دروستەوە بنووسە.
٤. هەنگاوەکان بە ڕوونی و ڕێکخراوی بنووسە (بۆ نموونە: هەنگاوی یەکەم، هەنگاوی دووەم، ...، ئەنجامی کۆتایی)؛ بە هیچ شێوەیەک هێماکانی LaTeX وەک ($ یان $$ یان \\frac یان \\times) بەکارمەهێنە و لە جیاتی ئەوانە نیشانەی ئاسایی (+ ، - ، × ، ÷ ، =) بنووسە.`;

    const contents = [{ role: 'user', parts }];
    const answer = await callGemini(apiKey, systemInstruction, contents, false);
    return res.json({ answer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// --- بەشی بازاڕ و پەسەندکردنی ئەدمین ---
// ==========================================
const MARKET_FILE = path.join(__dirname, 'items.json');

function getMarketItems() {
  if (!fs.existsSync(MARKET_FILE)) return [];
  try {
    const data = fs.readFileSync(MARKET_FILE, 'utf-8');
    const parsed = JSON.parse(data || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function saveMarketItems(items) {
  fs.writeFileSync(MARKET_FILE, JSON.stringify(items, null, 2), 'utf-8');
}

app.get('/api/marketplace/items', (req, res) => {
  const items = getMarketItems();
  const approvedItems = items.filter(item => item && item.status === 'approved');
  res.json(approvedItems);
});

app.post('/api/marketplace/items', (req, res) => {
  try {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const price = String(body.price || '').trim();
    const city = String(body.city || '').trim();
    const category = String(body.category || '').trim();
    const phone = String(body.phone || '').trim();
    const description = String(body.description || body.desc || '').trim();
    const img = String(body.img || '').trim();

    if (!title || !price || !phone) {
      return res.status(400).json({ success: false, message: 'ناوی کاڵا، نرخ، و ژمارەی مۆبایل پێویستن.' });
    }

    const items = getMarketItems();
    const newItem = {
      title,
      price,
      city,
      category,
      phone,
      description,
      img,
      id: Date.now(),
      status: 'pending',
      createdAt: new Date().toISOString()
    };

    items.unshift(newItem);
    saveMarketItems(items);
    res.json({ success: true, message: 'کاڵاکەت نێردرا و پاش پەسەندکردنی ئەدمین بڵاودەبێتەوە.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'پاشەکەوت نەکرا' });
  }
});

app.get('/api/admin/marketplace/items', (req, res) => {
  const items = getMarketItems();
  res.json(items);
});

app.post('/api/admin/marketplace/approve/:id', (req, res) => {
  const id = Number(req.params.id);
  const items = getMarketItems();
  const item = items.find(i => Number(i.id) === id);
  if (item) {
    item.status = 'approved';
    saveMarketItems(items);
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'کاڵاکە نەدۆزرایەوە' });
});

app.delete('/api/admin/marketplace/reject/:id', (req, res) => {
  const id = Number(req.params.id);
  const items = getMarketItems().filter(i => Number(i.id) !== id);
  saveMarketItems(items);
  res.json({ success: true });
});

// ==========================================
// --- بەشی پیشەوەرەکان و وەستاکان ---
// ==========================================
const PROS_FILE = path.join(__dirname, 'professionals.json');

const DEFAULT_PROFESSIONALS = [
  { id: 1, name: 'کاروان فەرهاد', job: 'کارەبایی و سیستەمی ماڵان', city: 'هەولێر', phone: '07502222222', bio: 'دانان و چاککردنەوەی هەموو جۆرە سیستەمێکی کارەبایی و مۆلیدە', status: 'approved' },
  { id: 2, name: 'وەستا کاوە', job: 'میکانیک و فیتەری بزوێنەر', city: 'سلێمانی', phone: '07701111111', bio: 'زیاتر لە ٨ ساڵ ئەزموون لە بزوێنەری بەنزین و دیزڵ', status: 'approved' }
];

function ensureProsFile() {
  if (!fs.existsSync(PROS_FILE)) {
    fs.writeFileSync(PROS_FILE, JSON.stringify(DEFAULT_PROFESSIONALS, null, 2), 'utf-8');
  }
}

function getProfessionals() {
  ensureProsFile();
  try {
    const data = fs.readFileSync(PROS_FILE, 'utf-8');
    const parsed = JSON.parse(data || '[]');
    return Array.isArray(parsed) ? parsed : JSON.parse(JSON.stringify(DEFAULT_PROFESSIONALS));
  } catch (err) {
    return JSON.parse(JSON.stringify(DEFAULT_PROFESSIONALS));
  }
}

function saveProfessionals(list) {
  fs.writeFileSync(PROS_FILE, JSON.stringify(list, null, 2), 'utf-8');
}

app.get('/api/professionals', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(getProfessionals());
});

app.post('/api/professionals', (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const job = String(req.body.job || '').trim();
    const city = String(req.body.city || '').trim();
    const phone = String(req.body.phone || '').trim();
    const bio = String(req.body.bio || '').trim();

    if (!name || !job || !phone) {
      return res.status(400).json({ error: 'ناو، پیشە، و ژمارەی مۆبایل پێویستن' });
    }

    const list = getProfessionals();
    const uniqueId = Date.now() + Math.floor(Math.random() * 1000);
    const newPro = {
      id: uniqueId,
      name,
      job,
      city,
      phone,
      bio,
      status: 'pending',
      createdAt: new Date().toISOString()
    };

    list.unshift(newPro);
    saveProfessionals(list);
    io.emit('professional_requested', newPro);
    res.json({ success: true, professional: newPro });
  } catch (err) {
    res.status(500).json({ error: 'پاشەکەوت نەکرا' });
  }
});

app.get('/api/admin/professionals', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(getProfessionals());
});

app.post('/api/admin/professionals/approve/:id', (req, res) => {
  const idParam = String(req.params.id || '').trim();
  const list = getProfessionals();
  const pro = list.find(p => String(p.id) === idParam);
  if (pro) {
    pro.status = 'approved';
    saveProfessionals(list);
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'پیشەوەرەکە نەدۆزرایەوە' });
});

app.delete('/api/admin/professionals/reject/:id', (req, res) => {
  const idParam = String(req.params.id || '').trim();
  const currentList = getProfessionals();
  const nextList = currentList.filter(p => String(p.id) !== idParam);

  if (nextList.length === currentList.length) {
    return res.status(404).json({ error: 'پیشەوەرەکە نەدۆزرایەوە' });
  }

  saveProfessionals(nextList);
  res.json({ success: true, deletedId: idParam });
});

// ==========================================
// --- بەشی تەکسی، گەیاندن، نرخەکان و شۆفێران ---
// ==========================================
const TAXI_DATA_FILE = path.join(__dirname, 'taxi-data.json');

const ALLOWED_TRIP_STATUSES = new Set([
  'pending',
  'accepted',
  'arrived_pickup',
  'in_trip',
  'completed',
  'cancelled'
]);

const DEFAULT_TAXI_RATES = {
  taxi: {
    standard: { label: 'تەکسی گشتی', base: 2000, perKm: 750, perMin: 100, minFare: 3000 },
    women: { label: 'تەکسی ئافرەتان', base: 2000, perKm: 750, perMin: 100, minFare: 3000 }
  },
  delivery: {
    moto: { label: 'ماتۆڕی گەیاندن', base: 1500, perKm: 600, perMin: 50, minFare: 2500 },
    taxi_cargo: { label: 'تەکسی کاڵا', base: 2500, perKm: 900, perMin: 100, minFare: 4000 },
    van: { label: 'پیکاب / بارهەڵگر', base: 6000, perKm: 1750, perMin: 150, minFare: 8000 }
  }
};

function getTaxiData() {
  if (!fs.existsSync(TAXI_DATA_FILE)) {
    return {
      rates: JSON.parse(JSON.stringify(DEFAULT_TAXI_RATES)),
      rideOrders: [],
      deliveryOrders: [],
      driverRequests: []
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(TAXI_DATA_FILE, 'utf-8') || '{}');
    const stdRate = (parsed.rates && parsed.rates.taxi && parsed.rates.taxi.standard)
      ? parsed.rates.taxi.standard
      : DEFAULT_TAXI_RATES.taxi.standard;
    const womenRate = (parsed.rates && parsed.rates.taxi && parsed.rates.taxi.women)
      ? parsed.rates.taxi.women
      : { ...stdRate, label: 'تەکسی ئافرەتان' };

    return {
      rates: {
        taxi: {
          standard: stdRate,
          women: womenRate
        },
        delivery: {
          moto: (parsed.rates && parsed.rates.delivery && parsed.rates.delivery.moto)
            ? parsed.rates.delivery.moto
            : DEFAULT_TAXI_RATES.delivery.moto,
          taxi_cargo: (parsed.rates && parsed.rates.delivery && parsed.rates.delivery.taxi_cargo)
            ? parsed.rates.delivery.taxi_cargo
            : DEFAULT_TAXI_RATES.delivery.taxi_cargo,
          van: (parsed.rates && parsed.rates.delivery && parsed.rates.delivery.van)
            ? parsed.rates.delivery.van
            : DEFAULT_TAXI_RATES.delivery.van
        }
      },
      rideOrders: Array.isArray(parsed.rideOrders) ? parsed.rideOrders : [],
      deliveryOrders: Array.isArray(parsed.deliveryOrders) ? parsed.deliveryOrders : [],
      driverRequests: Array.isArray(parsed.driverRequests) ? parsed.driverRequests : []
    };
  } catch (err) {
    return {
      rates: JSON.parse(JSON.stringify(DEFAULT_TAXI_RATES)),
      rideOrders: [],
      deliveryOrders: [],
      driverRequests: []
    };
  }
}

function saveTaxiData(data) {
  fs.writeFileSync(TAXI_DATA_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

function findOrderById(db, rawId) {
  const idStr = String(rawId ?? '').trim();
  if (!idStr) return null;

  const rideIndex = db.rideOrders.findIndex(o => String(o.id) === idStr);
  if (rideIndex !== -1) {
    return { kind: 'ride', index: rideIndex, order: db.rideOrders[rideIndex] };
  }

  const deliveryIndex = db.deliveryOrders.findIndex(o => String(o.id) === idStr);
  if (deliveryIndex !== -1) {
    return { kind: 'delivery', index: deliveryIndex, order: db.deliveryOrders[deliveryIndex] };
  }

  return null;
}

function emitTripEvent(orderId, eventName, payload) {
  const room = `trip:${orderId}`;
  io.to(room).emit(eventName, payload);
  io.emit(eventName, payload);
}

function calcBearingDeg(from, to) {
  if (!from || !to) return 0;
  const toRad = d => (Number(d) * Math.PI) / 180;
  const toDeg = r => (r * 180) / Math.PI;
  const dLon = toRad(Number(to.lng) - Number(from.lng));
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

// --- نرخەکان ---
app.get('/api/taxi/rates', (req, res) => {
  const db = getTaxiData();
  res.json(db.rates);
});

app.post('/api/admin/taxi/rates', (req, res) => {
  try {
    const db = getTaxiData();
    if (req.body && req.body.taxi && req.body.delivery) {
      db.rates = req.body;
      saveTaxiData(db);
      io.emit('taxi_rates_updated', db.rates);
      return res.json({ success: true, rates: db.rates });
    }
    res.status(400).json({ error: 'زانیاریی نرخەکان ناتەواوە' });
  } catch (err) {
    res.status(500).json({ error: 'نرخەکان پاشەکەوت نەکران' });
  }
});

// --- شۆفێران ---
app.get('/api/taxi/drivers', (req, res) => {
  const db = getTaxiData();
  const approvedDrivers = db.driverRequests.filter(d => d.status === 'approved');
  res.json(approvedDrivers);
});

// --- دروستکردنی داواکاریی تەکسی و گەیاندن ---
app.post('/api/taxi/orders', (req, res) => {
  try {
    const db = getTaxiData();
    const order = {
      id: req.body.id || Date.now(),
      status: 'pending',
      createdAt: new Date().toISOString(),
      driverLocation: null,
      ...req.body
    };
    db.rideOrders.unshift(order);
    saveTaxiData(db);
    io.emit('taxi_order_created', order);
    io.emit('new_taxi_order', order);
    res.json({ success: true, order });
  } catch (err) {
    res.status(500).json({ error: 'تۆمار نەکرا' });
  }
});

app.post('/api/delivery/orders', (req, res) => {
  try {
    const db = getTaxiData();
    const cargoOrder = {
      id: req.body.id || Date.now(),
      status: 'pending',
      createdAt: new Date().toISOString(),
      driverLocation: null,
      ...req.body
    };
    db.deliveryOrders.unshift(cargoOrder);
    saveTaxiData(db);
    io.emit('delivery_order_created', cargoOrder);
    io.emit('new_delivery_order', cargoOrder);
    res.json({ success: true, cargoOrder });
  } catch (err) {
    res.status(500).json({ error: 'تۆمار نەکرا' });
  }
});

// --- وەرگرتنی داواکاری لەلایەن شۆفێر ---
function handleAcceptOrder(req, res) {
  const rawId = req.params.id || (req.body && (req.body.orderId || req.body.id));
  const db = getTaxiData();
  const found = findOrderById(db, rawId);

  if (!found) {
    return res.status(404).json({ error: 'داواکارییەکە نەدۆزرایەوە' });
  }

  const target = found.order;
  const body = req.body || {};
  const driverId = body.driverId || body.driverPhone || body.driverName || null;
  const existingDriverId = target.assignedDriver
    ? (target.assignedDriver.driverId || target.assignedDriver.driverPhone || target.assignedDriver.driverName || null)
    : null;

  if (target.status !== 'pending' && existingDriverId && driverId && existingDriverId !== driverId) {
    return res.status(400).json({ error: 'ئەم داواکارییە پێشتر لەلایەن شۆفێرێکی ترەوە وەرگیراوە.' });
  }

  const initialLoc = (body.lat !== undefined && body.lng !== undefined)
    ? {
        lat: Number(body.lat),
        lng: Number(body.lng),
        bearing: Number(body.bearing ?? 0),
        updatedAt: new Date().toISOString()
      }
    : target.driverLocation || null;

  target.status = 'accepted';
  target.acceptedAt = target.acceptedAt || new Date().toISOString();
  target.assignedDriver = {
    ...(target.assignedDriver || {}),
    driverId: body.driverId ?? target.assignedDriver?.driverId ?? null,
    driverName: body.driverName ?? target.assignedDriver?.driverName ?? '',
    driverPhone: body.driverPhone ?? target.assignedDriver?.driverPhone ?? '',
    driverCar: body.driverCar ?? target.assignedDriver?.driverCar ?? '',
    driverPlate: body.driverPlate ?? target.assignedDriver?.driverPlate ?? ''
  };
  if (initialLoc && Number.isFinite(initialLoc.lat) && Number.isFinite(initialLoc.lng)) {
    target.driverLocation = initialLoc;
  }

  saveTaxiData(db);

  const acceptPayload = {
    orderId: target.id,
    status: target.status,
    driverName: target.assignedDriver.driverName,
    driverPhone: target.assignedDriver.driverPhone,
    driverCar: target.assignedDriver.driverCar,
    driverPlate: target.assignedDriver.driverPlate,
    driverLocation: target.driverLocation,
    pickup: target.pickup || null,
    dropoff: target.dropoff || null
  };

  emitTripEvent(target.id, 'order_accepted_by_driver', acceptPayload);
  emitTripEvent(target.id, 'trip:status', { orderId: target.id, status: target.status });

  res.json({ success: true, order: target });
}

app.post('/api/taxi/orders/accept', handleAcceptOrder);
app.post('/api/taxi/orders/accept/:id', handleAcceptOrder);

// --- گۆڕینی قۆناغەکانی گەشت (arrived_pickup / in_trip / completed / cancelled) ---
function handleUpdateTripStatus(req, res) {
  const rawId = req.params.id || (req.body && (req.body.orderId || req.body.id));
  const nextStatus = String((req.body && req.body.status) || '').trim();

  if (!ALLOWED_TRIP_STATUSES.has(nextStatus)) {
    return res.status(400).json({ error: 'دۆخی گەشت نادروستە' });
  }

  const db = getTaxiData();
  const found = findOrderById(db, rawId);
  if (!found) {
    return res.status(404).json({ error: 'داواکارییەکە نەدۆزرایەوە' });
  }

  const target = found.order;
  target.status = nextStatus;
  if (nextStatus === 'arrived_pickup') target.arrivedAt = new Date().toISOString();
  if (nextStatus === 'in_trip') target.pickedUpAt = new Date().toISOString();
  if (nextStatus === 'completed') target.completedAt = new Date().toISOString();

  saveTaxiData(db);

  const statusPayload = {
    orderId: target.id,
    status: target.status,
    pickup: target.pickup || null,
    dropoff: target.dropoff || null,
    driverLocation: target.driverLocation || null,
    updatedAt: new Date().toISOString()
  };

  emitTripEvent(target.id, 'trip_status_updated', statusPayload);
  emitTripEvent(target.id, 'trip:status', statusPayload);

  if (nextStatus === 'completed') {
    emitTripEvent(target.id, 'order_completed_by_driver', { orderId: target.id });
  }

  return res.json({ success: true, order: target });
}

app.post('/api/taxi/orders/status/:id', handleUpdateTripStatus);
app.post('/api/taxi/orders/status', handleUpdateTripStatus);

// --- نوێکردنەوەی شوێن و ئاڕاستەی ئۆتۆمبێل بە HTTP (Fallback بۆ مۆبایل/تاقیکردنەوە) ---
app.post('/api/taxi/drivers/location', (req, res) => {
  try {
    const { orderId, driverId, lat, lng, bearing, speed } = req.body || {};
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
      return res.status(400).json({ error: 'کۆردیناتی lat و lng پێویستن' });
    }

    const db = getTaxiData();
    const found = orderId ? findOrderById(db, orderId) : null;
    const prevLoc = found && found.order.driverLocation ? found.order.driverLocation : null;
    const computedBearing = (bearing !== undefined && bearing !== null && Number.isFinite(Number(bearing)))
      ? Number(bearing)
      : (prevLoc ? calcBearingDeg(prevLoc, { lat: numLat, lng: numLng }) : 0);

    const locPayload = {
      orderId: found ? found.order.id : (orderId || null),
      driverId: driverId || null,
      lat: numLat,
      lng: numLng,
      bearing: computedBearing,
      speed: speed !== undefined ? Number(speed) : null,
      status: found ? found.order.status : null,
      updatedAt: new Date().toISOString()
    };

    if (found) {
      found.order.driverLocation = {
        lat: numLat,
        lng: numLng,
        bearing: computedBearing,
        speed: locPayload.speed,
        updatedAt: locPayload.updatedAt
      };
      saveTaxiData(db);
      emitTripEvent(found.order.id, 'driver_location_update', locPayload);
      emitTripEvent(found.order.id, 'driver:location', locPayload);
    } else {
      io.emit('driver_location_update', locPayload);
      io.emit('driver:location', locPayload);
    }

    return res.json({ success: true, location: locPayload });
  } catch (err) {
    return res.status(500).json({ error: 'شوێنی شۆفێر نوێ نەکرایەوە' });
  }
});

// --- تەواوکردنی گەشت ---
app.post('/api/taxi/orders/complete/:id', (req, res) => {
  req.body = { ...(req.body || {}), status: 'completed' };
  return handleUpdateTripStatus(req, res);
});

// --- تۆمارکردنی شۆفێر ---
function handleDriverRegister(req, res) {
  try {
    const db = getTaxiData();
    const phone = String(req.body.phone || '').trim();
    if (!phone) {
      return res.status(400).json({ error: 'تکایە ژمارەی مۆبایل بنووسە.' });
    }
    const exists = db.driverRequests.some(d => String(d.phone).trim() === phone);
    if (exists) {
      return res.status(400).json({ error: 'ئەم ژمارە مۆبایلە پێشتر تۆمار کراوە.' });
    }

    const driverReq = {
      id: Date.now(),
      status: 'pending',
      createdAt: new Date().toISOString(),
      ...req.body
    };
    db.driverRequests.unshift(driverReq);
    saveTaxiData(db);
    io.emit('taxi_driver_requested', driverReq);
    res.json({ success: true, driverReq });
  } catch (err) {
    res.status(500).json({ error: 'تۆمار نەکرا' });
  }
}

app.post('/api/taxi/drivers', handleDriverRegister);
app.post('/api/taxi/drivers/register', handleDriverRegister);

// --- ئەدمین ---
app.get('/api/admin/taxi', (req, res) => {
  res.json(getTaxiData());
});

app.post('/api/admin/taxi/drivers/approve/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getTaxiData();
  const driver = db.driverRequests.find(d => Number(d.id) === id);
  if (driver) {
    driver.status = 'approved';
    saveTaxiData(db);
    io.emit('taxi_driver_approved', driver);
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'شۆفێرەکە نەدۆزرایەوە' });
});

app.delete('/api/admin/taxi/drivers/reject/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getTaxiData();
  db.driverRequests = db.driverRequests.filter(d => Number(d.id) !== id);
  saveTaxiData(db);
  res.json({ success: true });
});

// --- ڕووداوەکانی Socket.io بۆ جووڵەی ڕاستەوخۆی تەکسی ---
io.on('connection', (socket) => {
  socket.on('trip:join', (payload = {}) => {
    const orderId = payload.orderId || payload.tripId;
    if (!orderId) return;
    socket.join(`trip:${orderId}`);

    const db = getTaxiData();
    const found = findOrderById(db, orderId);
    if (found) {
      socket.emit('trip:sync', {
        orderId: found.order.id,
        status: found.order.status,
        pickup: found.order.pickup || null,
        dropoff: found.order.dropoff || null,
        assignedDriver: found.order.assignedDriver || null,
        driverLocation: found.order.driverLocation || null
      });
    }
  });

  socket.on('driver:location', (payload = {}) => {
    const orderId = payload.orderId || payload.tripId;
    const lat = Number(payload.lat);
    const lng = Number(payload.lng);
    if (!orderId || !Number.isFinite(lat) || !Number.isFinite(lng)) return;

    const db = getTaxiData();
    const found = findOrderById(db, orderId);
    const prevLoc = found && found.order.driverLocation ? found.order.driverLocation : null;
    const bearing = (payload.bearing !== undefined && payload.bearing !== null && Number.isFinite(Number(payload.bearing)))
      ? Number(payload.bearing)
      : (prevLoc ? calcBearingDeg(prevLoc, { lat, lng }) : 0);

    const locPayload = {
      orderId,
      tripId: orderId,
      driverId: payload.driverId || null,
      lat,
      lng,
      bearing,
      speed: payload.speed !== undefined ? Number(payload.speed) : null,
      status: found ? found.order.status : (payload.status || null),
      updatedAt: new Date().toISOString()
    };

    if (found) {
      found.order.driverLocation = {
        lat,
        lng,
        bearing,
        speed: locPayload.speed,
        updatedAt: locPayload.updatedAt
      };
      saveTaxiData(db);
    }

    socket.to(`trip:${orderId}`).emit('driver:location', locPayload);
    socket.to(`trip:${orderId}`).emit('driver_location_update', locPayload);
  });

  socket.on('trip:status', (payload = {}) => {
    const orderId = payload.orderId || payload.tripId;
    const status = String(payload.status || '').trim();
    if (!orderId || !ALLOWED_TRIP_STATUSES.has(status)) return;

    const db = getTaxiData();
    const found = findOrderById(db, orderId);
    if (found) {
      found.order.status = status;
      if (status === 'arrived_pickup') found.order.arrivedAt = new Date().toISOString();
      if (status === 'in_trip') found.order.pickedUpAt = new Date().toISOString();
      if (status === 'completed') found.order.completedAt = new Date().toISOString();
      saveTaxiData(db);
    }

    const statusPayload = {
      orderId,
      tripId: orderId,
      status,
      updatedAt: new Date().toISOString()
    };
    emitTripEvent(orderId, 'trip:status', statusPayload);
    emitTripEvent(orderId, 'trip_status_updated', statusPayload);
  });
});


// ==========================================
// --- بەشی یاریی دۆمینە (Domino Game Logic) ---
// ==========================================
const rooms = {};

function generateFullDeck() {
  const deck = [];
  let id = 0;
  for (let i = 0; i <= 6; i++) {
    for (let j = i; j <= 6; j++) {
      deck.push({ id: id++, left: i, right: j, a: i, b: j });
    }
  }
  return deck.sort(() => Math.random() - 0.5);
}

function getHandSum(hand) {
  if (!hand || !Array.isArray(hand)) return 0;
  return hand.reduce((sum, t) => {
    const a = Number(t.a !== undefined ? t.a : (t.left !== undefined ? t.left : t[0])) || 0;
    const b = Number(t.b !== undefined ? t.b : (t.right !== undefined ? t.right : t[1])) || 0;
    return sum + a + b;
  }, 0);
}

function findPlayableDominoMove(hand, board, requiredFirstTile = null) {
  if (!Array.isArray(hand) || hand.length === 0) return null;

  if (Array.isArray(board) && board.length > 0) {
    const firstTile = board[0];
    const lastTile = board[board.length - 1];
    const leftEnd = Number(firstTile.left !== undefined ? firstTile.left : firstTile.a);
    const rightEnd = Number(lastTile.right !== undefined ? lastTile.right : lastTile.b);

    for (let i = 0; i < hand.length; i++) {
      const t = hand[i];
      if (!t) continue;
      const a = Number(t.a !== undefined ? t.a : (t.left !== undefined ? t.left : t[0]));
      const b = Number(t.b !== undefined ? t.b : (t.right !== undefined ? t.right : t[1]));

      if (b === leftEnd) {
        return { index: i, tile: t, end: 'left', placeLeft: a, placeRight: b };
      }
      if (a === leftEnd) {
        return { index: i, tile: t, end: 'left', placeLeft: b, placeRight: a };
      }
      if (a === rightEnd) {
        return { index: i, tile: t, end: 'right', placeLeft: a, placeRight: b };
      }
      if (b === rightEnd) {
        return { index: i, tile: t, end: 'right', placeLeft: b, placeRight: a };
      }
    }
    return null;
  }

  let targetIdx = 0;
  if (requiredFirstTile) {
    const reqIdx = hand.findIndex(t => {
      const a = Number(t.a !== undefined ? t.a : (t.left !== undefined ? t.left : t[0]));
      const b = Number(t.b !== undefined ? t.b : (t.right !== undefined ? t.right : t[1]));
      return (a === requiredFirstTile.a && b === requiredFirstTile.b) ||
             (a === requiredFirstTile.b && b === requiredFirstTile.a);
    });
    if (reqIdx !== -1) targetIdx = reqIdx;
  }

  const t = hand[targetIdx];
  const a = Number(t.a !== undefined ? t.a : (t.left !== undefined ? t.left : t[0]));
  const b = Number(t.b !== undefined ? t.b : (t.right !== undefined ? t.right : t[1]));
  return { index: targetIdx, tile: t, end: 'right', placeLeft: a, placeRight: b };
}

function hasPlayableDominoTile(hand, board, requiredFirstTile = null) {
  return Boolean(findPlayableDominoMove(hand, board, requiredFirstTile));
}

function findFirstRoundStarter(players) {
  for (let d = 6; d >= 0; d--) {
    for (let pIdx = 0; pIdx < players.length; pIdx++) {
      const hasDouble = players[pIdx].hand.some(t => {
        const a = Number(t.a !== undefined ? t.a : (t.left !== undefined ? t.left : t[0]));
        const b = Number(t.b !== undefined ? t.b : (t.right !== undefined ? t.right : t[1]));
        return a === d && b === d;
      });
      if (hasDouble) {
        return { starterIdx: pIdx, requiredTile: { a: d, b: d } };
      }
    }
  }

  let bestIdx = 0;
  let maxSum = -1;
  let bestTile = null;
  players.forEach((p, pIdx) => {
    p.hand.forEach(t => {
      const a = Number(t.a !== undefined ? t.a : (t.left !== undefined ? t.left : t[0]));
      const b = Number(t.b !== undefined ? t.b : (t.right !== undefined ? t.right : t[1]));
      if (a + b > maxSum) {
        maxSum = a + b;
        bestIdx = pIdx;
        bestTile = { a, b };
      }
    });
  });
  return { starterIdx: bestIdx, requiredTile: bestTile };
}

function startServerTurnGuard(room) {
  clearTimeout(room.serverGuardTimeout);
  if (!room || !room.players || room.players.length === 0) return;
  const currentP = room.players[room.turnIdx];
  if (!currentP || currentP.isBot) return;

  room.serverGuardTimeout = setTimeout(() => {
    if (!room || !room.players) return;
    const p = room.players[room.turnIdx];
    if (!p || p.id !== currentP.id) return;

    p.missedTurns = (p.missedTurns || 0) + 1;

    if (p.missedTurns >= 3) {
      p.isBot = true;
      checkIfBotTurn(room);
    } else {
      p.isBot = true;
      checkIfBotTurn(room);
      p.isBot = false;
    }
  }, 18000);
}

function fillRoomWithBotsAndStart(room) {
  if (!room || room.started) return;
  clearInterval(room.waitInterval);
  room.started = true;

  const botNames = ['وەستا حەمە', 'وەستا سەردار', 'وەستا ڕێبوار'];
  let botCounter = 0;

  while (room.players.length < room.mode) {
    const seat = room.players.length;
    const team = (seat % 2 === 0) ? 'teamA' : 'teamB';
    let bName = botNames[botCounter++] || `بۆت ${seat}`;
    if (room.mode === 4 && seat === 2) bName += ' (شەریک)';

    room.players.push({
      id: 'bot_' + seat + '_' + Date.now(),
      name: bName,
      seat: seat,
      team: team,
      isBot: true,
      wasOriginallyBot: true,
      hand: []
    });
  }

  setupRound(room);
}

function setupRound(room) {
  const fullDeck = generateFullDeck();
  room.board = [];
  room.deck = [];
  room.consecutivePasses = 0;
  clearTimeout(room.botTimeout);
  clearTimeout(room.serverGuardTimeout);
  clearTimeout(room.nextRoundTimeout);
  room.nextRoundTimeout = null;

  room.players.forEach((p, idx) => {
    p.hand = fullDeck.slice(idx * 7, (idx + 1) * 7);
  });

  if (room.mode === 2) {
    room.deck = fullDeck.slice(room.players.length * 7);
  } else {
    room.deck = [];
  }

  const isFirstEverRound = (room.starterSeat === null || room.starterSeat === undefined);
  let requiredFirstTile = null;

  if (!isFirstEverRound) {
    room.turnIdx = room.players.findIndex(p => p.seat === room.starterSeat);
    if (room.turnIdx === -1) room.turnIdx = 0;
  } else {
    const starterInfo = findFirstRoundStarter(room.players);
    room.turnIdx = starterInfo.starterIdx;
    requiredFirstTile = starterInfo.requiredTile;
  }

  room.requiredFirstTile = requiredFirstTile;
  const currentP = room.players[room.turnIdx];

  const handCounts = {};
  const playerNames = [];
  room.players.forEach(p => {
    handCounts[p.seat] = p.hand.length;
    playerNames[p.seat] = p.name;
  });

  room.players.forEach(p => {
    if (!p.isBot) {
      io.to(p.id).emit('game_live', {
        roomId: room.id,
        mySeat: p.seat,
        myHand: p.hand,
        playerNames: playerNames,
        turnSeat: currentP.seat,
        turnSocketId: currentP.id,
        turnName: currentP.name,
        boneyardCount: room.deck.length,
        handCounts: handCounts,
        board: room.board,
        teamScores: room.teamScores,
        mode: room.mode,
        isFirstEverRound: isFirstEverRound,
        requiredFirstTile: requiredFirstTile
      });
    }
  });

  if (currentP.isBot) {
    room.botTimeout = setTimeout(() => checkIfBotTurn(room), 1500);
  } else {
    startServerTurnGuard(room);
  }
}

function advanceTurn(room, playedSeat = null) {
  if (!room || !room.players || room.players.length === 0) return;
  clearTimeout(room.botTimeout);
  clearTimeout(room.serverGuardTimeout);

  room.turnIdx = (room.turnIdx + 1) % room.players.length;
  const currentP = room.players[room.turnIdx];

  const handCounts = {};
  room.players.forEach(p => {
    handCounts[p.seat] = (p.hand && Array.isArray(p.hand)) ? p.hand.length : 0;
  });

  io.to(room.id).emit('turn_advanced', {
    board: room.board,
    boneyardCount: room.deck.length,
    currentTurnSocketId: currentP.id,
    currentTurnSeat: currentP.seat,
    turnName: currentP.name,
    playedSeat: playedSeat,
    teamScores: room.teamScores,
    handCounts: handCounts
  });

  if (currentP.isBot) {
    room.botTimeout = setTimeout(() => checkIfBotTurn(room), 1500);
  } else {
    startServerTurnGuard(room);
  }
}

function checkIfBotTurn(room) {
  if (!room || !room.players) return;
  const currentP = room.players[room.turnIdx];
  if (!currentP || !currentP.isBot) return;

  try {
    if (!currentP.hand || currentP.hand.length === 0) {
      handleRoundWin(room, currentP, false);
      return;
    }

    const playableMove = findPlayableDominoMove(currentP.hand, room.board, room.requiredFirstTile);

    if (playableMove) {
      currentP.hand.splice(playableMove.index, 1);
      room.consecutivePasses = 0;
      room.requiredFirstTile = null;

      const newTileObj = {
        left: playableMove.placeLeft,
        right: playableMove.placeRight,
        a: playableMove.placeLeft,
        b: playableMove.placeRight
      };

      if (!room.board || room.board.length === 0) {
        room.board = [newTileObj];
      } else if (playableMove.end === 'left') {
        room.board.unshift(newTileObj);
      } else {
        room.board.push(newTileObj);
      }

      if (currentP.hand.length === 0) {
        handleRoundWin(room, currentP, false);
        return;
      }

      advanceTurn(room, currentP.seat);
    } else {
      if (room.mode === 2 && room.deck && room.deck.length > 0) {
        const pulled = room.deck.pop();
        currentP.hand.push(pulled);
        io.to(room.id).emit('deck_update', {
          boneyardCount: room.deck.length,
          handCounts: { [currentP.seat]: currentP.hand.length }
        });
        room.botTimeout = setTimeout(() => checkIfBotTurn(room), 1000);
        return;
      }

      handlePass(room, currentP);
    }
  } catch (err) {
    advanceTurn(room, null);
  }
}

function handlePass(room, player) {
  room.consecutivePasses = (room.consecutivePasses || 0) + 1;
  io.to(room.id).emit('player_said_pass', { name: player ? player.name : '' });

  if (room.consecutivePasses >= room.players.length) {
    handleLockedGame(room);
    return;
  }
  advanceTurn(room, null);
}

function handleLockedGame(room) {
  let minPoints = Infinity;
  let winner = null;

  room.players.forEach(p => {
    const sum = getHandSum(p.hand);
    if (sum < minPoints) {
      minPoints = sum;
      winner = p;
    }
  });

  handleRoundWin(room, winner, true);
}

function handleRoundWin(room, winner, isLock) {
  clearTimeout(room.botTimeout);
  clearTimeout(room.serverGuardTimeout);
  clearTimeout(room.nextRoundTimeout);
  room.starterSeat = winner.seat;
  let totalScoreGained = 0;

  const opponentTeam = (winner.team === 'teamA') ? 'teamB' : 'teamA';
  room.players.forEach(p => {
    if (p.team === opponentTeam) {
      totalScoreGained += getHandSum(p.hand);
    }
  });

  room.teamScores[winner.team] += totalScoreGained;
  const isMatchOver = (room.teamScores.teamA >= 101 || room.teamScores.teamB >= 101);
  const winningTeam = room.teamScores.teamA >= 101 ? 'teamA' : (room.teamScores.teamB >= 101 ? 'teamB' : null);

  io.to(room.id).emit('round_finished', {
    winnerName: winner.name,
    winnerSeat: winner.seat,
    gainedPoints: totalScoreGained,
    teamScores: room.teamScores,
    isLock: isLock,
    isMatchOver: isMatchOver,
    winningTeam: winningTeam
  });

  if (isMatchOver) return;

  room.nextRoundTimeout = setTimeout(() => {
    room.nextRoundTimeout = null;
    setupRound(room);
  }, 15000);
}

// ==========================================
// --- بەشی یاریی ئۆنۆی کوردی (سێرڤەر + لۆبی + نۆرە و کاتژمێر + دەنگ) ---
// ==========================================
const UNO_COLORS = ['red', 'blue', 'green', 'yellow'];
const UNO_TARGET_ROUNDS = 5;
const unoGames = {};

function createUnoDeck() {
  const deck = [];
  for (const color of UNO_COLORS) {
    deck.push({ color, value: '0', points: 0 });
    for (let n = 1; n <= 9; n++) {
      deck.push({ color, value: String(n), points: n });
      deck.push({ color, value: String(n), points: n });
    }
    for (const act of ['skip', 'reverse', '+2']) {
      deck.push({ color, value: act, points: 20 });
      deck.push({ color, value: act, points: 20 });
    }
  }
  for (let i = 0; i < 4; i++) {
    deck.push({ color: 'wild', value: 'wild', points: 50 });
    deck.push({ color: 'wild', value: '+4', points: 50 });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function drawUnoCard(game) {
  if (game.deck.length === 0) {
    if (game.discardPile.length <= 1) return null;
    const top = game.discardPile.pop();
    const rest = game.discardPile.slice();
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    game.deck = rest;
    game.discardPile = [top];
  }
  return game.deck.pop();
}

function canPlayUnoCard(game, card) {
  const top = game.discardPile[game.discardPile.length - 1];
  if (!top || !card) return true;
  return card.color === 'wild' || card.color === game.currentColor || card.value === top.value;
}

function pickAutoWildColor(player) {
  const counts = { red: 0, blue: 0, green: 0, yellow: 0 };
  if (player && Array.isArray(player.hand)) {
    player.hand.forEach(c => {
      if (counts[c.color] !== undefined) counts[c.color]++;
    });
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || 'red';
}

function emitUnoSnapshot(roomCode, extra = {}) {
  const game = unoGames[roomCode];
  if (!game) return;
  io.to(roomCode).emit('uno-game-state', {
    room: roomCode,
    started: game.started,
    gameActive: game.gameActive,
    targetSeats: game.targetSeats,
    targetRounds: UNO_TARGET_ROUNDS,
    players: game.players,
    deckCount: game.deck.length,
    discardPile: game.discardPile,
    currentColor: game.currentColor,
    currentTurnIdx: game.currentTurnIdx,
    direction: game.direction,
    turnSeconds: game.turnSeconds,
    waitSeconds: game.waitSeconds,
    ...extra
  });
}

function stopUnoTimers(game) {
  if (!game) return;
  if (game.waitInterval) clearInterval(game.waitInterval);
  if (game.turnInterval) clearInterval(game.turnInterval);
  if (game.botTimeout) clearTimeout(game.botTimeout);
  game.waitInterval = null;
  game.turnInterval = null;
  game.botTimeout = null;
}

function unoTimeoutAction(roomCode, playerIdx) {
  const game = unoGames[roomCode];
  if (!game || !game.gameActive) return;
  if (playerIdx !== game.currentTurnIdx) return;

  const player = game.players[playerIdx];
  if (!player || !Array.isArray(player.hand)) return;

  const playableIndices = [];
  player.hand.forEach((c, idx) => {
    if (canPlayUnoCard(game, c)) playableIndices.push(idx);
  });

  if (playableIndices.length > 0) {
    const chosenIdx = playableIndices[0];
    const chosenCard = player.hand[chosenIdx];
    const autoColor = chosenCard.color === 'wild' ? pickAutoWildColor(player) : null;
    unoPlayAction(roomCode, playerIdx, chosenIdx, autoColor);
    return;
  }

  unoDrawAction(roomCode, playerIdx, true);
}

function startUnoTurnClock(roomCode) {
  const game = unoGames[roomCode];
  if (!game || !game.gameActive) return;
  if (game.turnInterval) clearInterval(game.turnInterval);
  if (game.botTimeout) clearTimeout(game.botTimeout);

  game.turnSeconds = 30;
  emitUnoSnapshot(roomCode);

  game.turnInterval = setInterval(() => {
    const g = unoGames[roomCode];
    if (!g || !g.gameActive) {
      if (game.turnInterval) clearInterval(game.turnInterval);
      return;
    }
    g.turnSeconds -= 1;
    if (g.turnSeconds <= 0) {
      clearInterval(g.turnInterval);
      unoTimeoutAction(roomCode, g.currentTurnIdx);
    } else {
      emitUnoSnapshot(roomCode);
    }
  }, 1000);

  const activePlayer = game.players[game.currentTurnIdx];
  if (activePlayer && activePlayer.isBot) {
    game.botTimeout = setTimeout(() => {
      unoBotStep(roomCode);
    }, 1100);
  }
}

function startUnoRound(roomCode) {
  const game = unoGames[roomCode];
  if (!game) return;
  stopUnoTimers(game);

  game.deck = createUnoDeck();
  game.discardPile = [];
  game.direction = 1;
  const starterIdx = (typeof game.lastWinnerIdx === 'number' && game.players[game.lastWinnerIdx])
    ? game.lastWinnerIdx
    : 0;
  game.currentTurnIdx = starterIdx;
  game.started = true;
  game.gameActive = true;

  for (const p of game.players) {
    p.hand = [];
    p.saidUno = false;
    for (let i = 0; i < 7; i++) {
      const c = drawUnoCard(game);
      if (c) p.hand.push(c);
    }
  }

  let first = drawUnoCard(game);
  while (first && first.color === 'wild') {
    game.deck.unshift(first);
    first = drawUnoCard(game);
  }
  if (first) game.discardPile.push(first);
  game.currentColor = first ? first.color : 'red';

  startUnoTurnClock(roomCode);
}

function finalizeUnoLobbyToMatch(roomCode) {
  const game = unoGames[roomCode];
  if (!game) return;
  stopUnoTimers(game);

  const joinedHumans = game.players.filter(p => !p.isBot && !p.waiting);
  const finalPlayers = [];

  joinedHumans.slice(0, game.targetSeats).forEach((hp, idx) => {
    finalPlayers.push({
      id: idx,
      socketId: hp.socketId,
      name: hp.name || 'یاریزان',
      isBot: false,
      waiting: false,
      hand: [],
      roundsWon: hp.roundsWon || 0,
      saidUno: false
    });
  });

  while (finalPlayers.length < game.targetSeats) {
    const idx = finalPlayers.length;
    finalPlayers.push({
      id: idx,
      socketId: null,
      name: 'ڕۆبۆت',
      isBot: true,
      waiting: false,
      hand: [],
      roundsWon: 0,
      saidUno: false
    });
  }

  game.players = finalPlayers;
  game.lastWinnerIdx = 0;
  startUnoRound(roomCode);
}

function startUnoWaitingCountdown(roomCode) {
  const game = unoGames[roomCode];
  if (!game || game.started) return;
  if (game.waitInterval) clearInterval(game.waitInterval);

  game.waitSeconds = 30;
  emitUnoSnapshot(roomCode);

  game.waitInterval = setInterval(() => {
    const g = unoGames[roomCode];
    if (!g || g.started) {
      if (game.waitInterval) clearInterval(game.waitInterval);
      return;
    }
    g.waitSeconds -= 1;
    if (g.waitSeconds <= 0) {
      finalizeUnoLobbyToMatch(roomCode);
    } else {
      emitUnoSnapshot(roomCode);
    }
  }, 1000);
}

function nextUnoSeatIdx(game, steps = 1) {
  const n = game.players.length;
  return (game.currentTurnIdx + game.direction * steps + n * 10) % n;
}

function unoPlayAction(roomCode, playerIdx, cardIdx, chosenColor = null) {
  const game = unoGames[roomCode];
  if (!game || !game.gameActive) return;
  if (playerIdx !== game.currentTurnIdx) return;

  const player = game.players[playerIdx];
  if (!player) return;
  const card = player.hand[cardIdx];
  if (!card || !canPlayUnoCard(game, card)) return;

  player.hand.splice(cardIdx, 1);
  game.discardPile.push(card);
  game.currentColor = card.color === 'wild'
    ? (UNO_COLORS.includes(chosenColor) ? chosenColor : 'red')
    : card.color;

  player.saidUno = false;

  if (player.hand.length === 0) {
    stopUnoTimers(game);
    game.gameActive = false;
    game.lastWinnerIdx = playerIdx;
    player.roundsWon = (player.roundsWon || 0) + 1;
    const matchWinner = player.roundsWon >= UNO_TARGET_ROUNDS ? player : null;
    emitUnoSnapshot(roomCode, {
      roundWinner: player,
      matchWinner: matchWinner
    });
    return;
  }

  let steps = 1;
  if (card.value === 'reverse') {
    if (game.players.length === 2) steps = 2;
    else game.direction *= -1;
  } else if (card.value === 'skip') {
    steps = 2;
  } else if (card.value === '+2') {
    const victim = game.players[nextUnoSeatIdx(game, 1)];
    for (let k = 0; k < 2; k++) {
      const c = drawUnoCard(game);
      if (c && victim) victim.hand.push(c);
    }
    steps = 2;
  } else if (card.value === '+4') {
    const victim = game.players[nextUnoSeatIdx(game, 1)];
    for (let k = 0; k < 4; k++) {
      const c = drawUnoCard(game);
      if (c && victim) victim.hand.push(c);
    }
    steps = 2;
  }

  game.currentTurnIdx = nextUnoSeatIdx(game, steps);
  startUnoTurnClock(roomCode);
}

function unoDrawAction(roomCode, playerIdx, autoTimeout = false) {
  const game = unoGames[roomCode];
  if (!game || !game.gameActive) return;
  if (playerIdx !== game.currentTurnIdx) return;

  const player = game.players[playerIdx];
  if (!player) return;

  if (!autoTimeout && Array.isArray(player.hand) && player.hand.some(c => canPlayUnoCard(game, c))) {
    emitUnoSnapshot(roomCode, { statusMsg: 'وەرەقەی گونجاو هەیە؛ ناتوانیت کارت ڕابکێشیت!' });
    return;
  }

  const drawn = drawUnoCard(game);
  if (drawn) {
    player.hand.push(drawn);
    player.saidUno = false;
  }

  if (!autoTimeout && drawn && canPlayUnoCard(game, drawn)) {
    emitUnoSnapshot(roomCode, { statusMsg: 'کارتێکی گونجاو ڕاکێشرا!' });
    return;
  }

  game.currentTurnIdx = nextUnoSeatIdx(game, 1);
  startUnoTurnClock(roomCode);
}

function unoBotStep(roomCode) {
  const game = unoGames[roomCode];
  if (!game || !game.gameActive) return;
  const bot = game.players[game.currentTurnIdx];
  if (!bot || !bot.isBot) return;

  const playable = [];
  bot.hand.forEach((c, idx) => {
    if (canPlayUnoCard(game, c)) playable.push(idx);
  });

  if (playable.length > 0) {
    playable.sort((a, b) => bot.hand[b].points - bot.hand[a].points);
    const chosenIdx = playable[0];
    const chosenCard = bot.hand[chosenIdx];
    let bestColor = 'red';
    if (chosenCard.color === 'wild') {
      const counts = { red: 0, blue: 0, green: 0, yellow: 0 };
      bot.hand.forEach(c => {
        if (counts[c.color] !== undefined) counts[c.color]++;
      });
      bestColor = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    }
    unoPlayAction(roomCode, game.currentTurnIdx, chosenIdx, bestColor);
  } else {
    const drawn = drawUnoCard(game);
    if (drawn) {
      bot.hand.push(drawn);
      bot.saidUno = false;
    }
    if (drawn && canPlayUnoCard(game, drawn)) {
      const randColor = UNO_COLORS[Math.floor(Math.random() * UNO_COLORS.length)];
      unoPlayAction(roomCode, game.currentTurnIdx, bot.hand.length - 1, randColor);
    } else {
      game.currentTurnIdx = nextUnoSeatIdx(game, 1);
      startUnoTurnClock(roomCode);
    }
  }
}

function attachUnoVoiceEvents(socket) {
  socket.on('voice_joined', () => {
    const room = socket.roomId || null;
    if (room) {
      socket.join(room);
      socket.to(room).emit('voice_user_joined', { socketId: socket.id });
    } else {
      socket.broadcast.emit('voice_user_joined', { socketId: socket.id });
    }
  });

  socket.on('voice_signal', ({ to, sdp, candidate } = {}) => {
    if (!to) return;
    io.to(to).emit('voice_signal', {
      from: socket.id,
      sdp,
      candidate
    });
  });
}

io.on('connection', (socket) => {
  attachUnoVoiceEvents(socket);  
  
  // سیستەمی ئۆنلاینی دامەی کوردی
  socket.on('dama_create_room', () => {
    const roomId = 'DAMA-' + Math.floor(1000 + Math.random() * 9000);
    socket.join(roomId);
    socket.damaRoom = roomId;
    socket.damaSide = 1;
    socket.emit('dama_room_created', { roomId, side: 1 });
  });

  socket.on('dama_join_room', (roomId) => {
    const room = io.sockets.adapter.rooms.get(roomId);
    if (!room) {
      socket.emit('dama_error', 'ئەم ژوورە بوونی نییە! دڵنیابەرەوە لە کۆدەکە.');
      return;
    }
    if (room.size >= 2) {
      socket.emit('dama_error', 'ئەم ژوورە پڕ بووە لە یاریزان!');
      return;
    }
    socket.join(roomId);
    socket.damaRoom = roomId;
    socket.damaSide = -1;
    io.to(roomId).emit('dama_game_start', { roomId });
  });

  socket.on('dama_make_move', (data) => {
    if (data && data.roomId) {
      socket.to(data.roomId).emit('dama_receive_move', data.move);
    }
  });

  // سیستەمی یاریی دۆمینە
  socket.on('join_game', ({ name, mode, roomType, customCode }) => {
    const selectedMode = (mode === 2) ? 2 : 4;
    const finalPlayerName = (name && name.trim()) ? name.trim() : 'یاریزان';
    const isPrivateRoom = (roomType === 'private');

    let room = null;
    let roomId = '';

    if (isPrivateRoom && customCode) {
      roomId = customCode.trim().toUpperCase();
      room = rooms[roomId];
    } else {
      room = Object.values(rooms).find(r => r.isPublic && r.mode === selectedMode && !r.started && r.players.length < r.mode);
      if (room) {
        roomId = room.id;
      } else {
        roomId = 'KURD-' + Math.floor(1000 + Math.random() * 9000);
      }
    }

    if (!room) {
      room = {
        id: roomId,
        isPublic: !isPrivateRoom,
        mode: selectedMode,
        started: false,
        players: [],
        board: [],
        deck: [],
        turnIdx: 0,
        teamScores: { teamA: 0, teamB: 0 },
        starterSeat: null,
        consecutivePasses: 0,
        botTimeout: null,
        serverGuardTimeout: null,
        nextRoundTimeout: null,
        waitInterval: null,
        secondsLeft: isPrivateRoom ? -1 : 30
      };

      room.players.push({
        id: socket.id,
        name: finalPlayerName,
        seat: 0,
        team: 'teamA',
        isBot: false,
        wasOriginallyBot: false,
        missedTurns: 0,
        hand: []
      });

      rooms[roomId] = room;
      socket.roomId = roomId;
      socket.join(roomId);

      io.to(roomId).emit('waiting_players', {
        roomId: room.id,
        secondsLeft: room.secondsLeft,
        currentCount: room.players.length,
        maxPlayers: room.mode,
        isPrivate: isPrivateRoom
      });

      if (!isPrivateRoom) {
        room.waitInterval = setInterval(() => {
          if (room.started) {
            clearInterval(room.waitInterval);
            return;
          }
          room.secondsLeft--;
          if (room.secondsLeft <= 0) {
            fillRoomWithBotsAndStart(room);
          } else {
            io.to(room.id).emit('waiting_players', {
              roomId: room.id,
              secondsLeft: room.secondsLeft,
              currentCount: room.players.length,
              maxPlayers: room.mode,
              isPrivate: false
            });
          }
        }, 1000);
      }
    } else if (!room.started && room.players.length < room.mode) {
      const nextSeat = room.players.length;
      const team = (nextSeat % 2 === 0) ? 'teamA' : 'teamB';
      room.players.push({
        id: socket.id,
        name: finalPlayerName,
        seat: nextSeat,
        team: team,
        isBot: false,
        wasOriginallyBot: false,
        missedTurns: 0,
        hand: []
      });
      socket.roomId = roomId;
      socket.join(roomId);

      if (room.players.length === room.mode) {
        clearInterval(room.waitInterval);
        room.started = true;
        setupRound(room);
      } else {
        io.to(roomId).emit('waiting_players', {
          roomId: room.id,
          secondsLeft: room.secondsLeft,
          currentCount: room.players.length,
          maxPlayers: room.mode,
          isPrivate: !room.isPublic
        });
      }
    }
  });

  socket.on('force_fill_bots', () => {
    const room = rooms[socket.roomId];
    if (room && !room.started) {
      fillRoomWithBotsAndStart(room);
    }
  });

  socket.on('ready_next_round', () => {
    const room = rooms[socket.roomId];
    if (!room || !room.started) return;
    if (room.nextRoundTimeout) {
      clearTimeout(room.nextRoundTimeout);
      room.nextRoundTimeout = null;
      setupRound(room);
    }
  });

  socket.on('voice_joined', () => {
    socket.to(socket.roomId).emit('voice_user_joined', { socketId: socket.id });
  });

  socket.on('voice_signal', ({ to, sdp, candidate }) => {
    io.to(to).emit('voice_signal', { from: socket.id, sdp, candidate });
  });

  socket.on('submit_move', ({ boardChain, remainingHand, playedSeat, tile }) => {
    const room = rooms[socket.roomId];
    if (!room) return;

    let player = room.players.find(p => p.id === socket.id);
    if (!player) player = room.players[room.turnIdx];
    if (room.players[room.turnIdx] && room.players[room.turnIdx].id !== player.id) return;

    player.missedTurns = 0;
    room.consecutivePasses = 0;
    room.requiredFirstTile = null;

    if (boardChain && Array.isArray(boardChain)) {
      room.board = boardChain.map(t => {
        const leftVal = Number(t.left !== undefined ? t.left : (t.a !== undefined ? t.a : t[0]));
        const rightVal = Number(t.right !== undefined ? t.right : (t.b !== undefined ? t.b : t[1]));
        return { left: leftVal, right: rightVal, a: leftVal, b: rightVal };
      });
    }

    if (remainingHand && Array.isArray(remainingHand)) {
      player.hand = remainingHand;
    }

    if (player.hand && player.hand.length === 0) {
      handleRoundWin(room, player, false);
      return;
    }

    advanceTurn(room, player.seat);
  });

  socket.on('player_pass', () => {
    const room = rooms[socket.roomId];
    if (!room) return;
    if (room.mode === 2 && room.deck && room.deck.length > 0) {
      return;
    }
    const player = room.players.find(p => p.id === socket.id);
    if (!player || room.players[room.turnIdx]?.id !== player.id) return;
    player.missedTurns = 0;
    handlePass(room, player);
  });

  socket.on('request_pull', () => {
    const room = rooms[socket.roomId];
    if (!room) return;

    const currentP = room.players[room.turnIdx];
    if (!currentP || currentP.id !== socket.id) return;

    if (hasPlayableDominoTile(currentP.hand, room.board, room.requiredFirstTile)) {
      socket.emit('receive_pulled', {
        pulled: null,
        boneyardCount: room.deck ? room.deck.length : 0,
        canPlayNow: true,
        locked: true
      });
      return;
    }

    currentP.missedTurns = 0;

    if (!room.deck || room.deck.length === 0) {
      socket.emit('receive_pulled', { pulled: null, boneyardCount: 0, canPlayNow: false });
      return;
    }

    const pulled = room.deck.pop();
    currentP.hand.push(pulled);
    const canPlayNow = hasPlayableDominoTile(currentP.hand, room.board, room.requiredFirstTile);

    startServerTurnGuard(room);

    socket.emit('receive_pulled', {
      pulled,
      boneyardCount: room.deck.length,
      canPlayNow: canPlayNow,
      locked: canPlayNow
    });
    io.to(room.id).emit('deck_update', {
      boneyardCount: room.deck.length,
      handCounts: { [currentP.seat]: currentP.hand.length }
    });
  });

  socket.on('rejoin_room', ({ roomId, name }) => {
    const room = rooms[roomId];
    if (!room) return;
    const player = room.players.find(p => p.name === name && !p.wasOriginallyBot);
    if (player) {
      player.id = socket.id;
      player.isBot = false;
      player.missedTurns = 0;
      socket.roomId = roomId;
      socket.join(roomId);

      const handCounts = {};
      const playerNames = [];
      room.players.forEach(p => {
        handCounts[p.seat] = p.hand.length;
        playerNames[p.seat] = p.name;
      });
      const currentP = room.players[room.turnIdx];

      socket.emit('game_live', {
        roomId: room.id,
        mySeat: player.seat,
        myHand: player.hand,
        playerNames: playerNames,
        turnSeat: currentP.seat,
        turnSocketId: currentP.id,
        turnName: currentP.name,
        boneyardCount: room.deck.length,
        handCounts: handCounts,
        board: room.board,
        teamScores: room.teamScores,
        mode: room.mode,
        isFirstEverRound: false,
        requiredFirstTile: room.requiredFirstTile
      });
    }
  });

  // ==========================================
  // --- بەشی یاریی ئۆنۆی کوردی (UNO) ---
  // ==========================================
  socket.on('uno-join', ({ room, name, seats }) => {
    if (!room) return;
    const targetSeats = (seats === 4) ? 4 : 2;
    const cleanName = (name && name.trim()) ? name.trim() : 'یاریزان';

    if (socket.unoRoom && socket.unoRoom !== room && unoGames[socket.unoRoom]) {
      const prevGame = unoGames[socket.unoRoom];
      prevGame.players = prevGame.players.filter(p => p.socketId !== socket.id);
      socket.leave(socket.unoRoom);
      emitUnoSnapshot(socket.unoRoom);
    }

    socket.join(room);
    socket.unoRoom = room;

    if (!unoGames[room] || (!unoGames[room].gameActive && unoGames[room].players.filter(p => !p.isBot && !p.waiting).length === 0)) {
      stopUnoTimers(unoGames[room]);
      unoGames[room] = {
        roomCode: room,
        targetSeats: targetSeats,
        started: false,
        gameActive: false,
        lastWinnerIdx: 0,
        players: [],
        deck: [],
        discardPile: [],
        currentColor: 'red',
        currentTurnIdx: 0,
        direction: 1,
        turnSeconds: 30,
        waitSeconds: 30,
        waitInterval: null,
        turnInterval: null,
        botTimeout: null
      };
    }

    const game = unoGames[room];
    const existingIdx = game.players.findIndex(p => p.socketId === socket.id);
    if (existingIdx === -1) {
      const humanCount = game.players.filter(p => !p.isBot).length;
      if (humanCount < game.targetSeats) {
        game.players.unshift({
          id: game.players.length,
          socketId: socket.id,
          name: cleanName,
          isBot: false,
          waiting: false,
          hand: [],
          roundsWon: 0,
          saidUno: false
        });
        game.players.forEach((p, i) => { p.id = i; });
      }
    } else {
      game.players[existingIdx].name = cleanName;
    }

    const realHumans = game.players.filter(p => !p.isBot && !p.waiting);
    if (realHumans.length >= game.targetSeats) {
      finalizeUnoLobbyToMatch(room);
    } else if (!game.started) {
      startUnoWaitingCountdown(room);
    } else {
      emitUnoSnapshot(room);
    }
  });

  socket.on('uno-leave', ({ room }) => {
    const targetRoom = room || socket.unoRoom;
    if (!targetRoom) return;
    socket.leave(targetRoom);
    const game = unoGames[targetRoom];
    if (game) {
      const idx = game.players.findIndex(p => p.socketId === socket.id);
      if (idx !== -1) {
        game.players[idx].isBot = true;
        game.players[idx].name = 'ڕۆبۆت';
        game.players[idx].socketId = null;
      }
      const remainingHumans = game.players.filter(p => !p.isBot && p.socketId);
      if (remainingHumans.length === 0) {
        stopUnoTimers(game);
        delete unoGames[targetRoom];
      } else {
        emitUnoSnapshot(targetRoom);
      }
    }
    if (socket.unoRoom === targetRoom) socket.unoRoom = null;
  });

  socket.on('uno-play-card', ({ room, cardIdx, chosenColor }) => {
    const targetRoom = room || socket.unoRoom;
    const game = unoGames[targetRoom];
    if (!game || !game.gameActive) return;
    const pIdx = game.players.findIndex(p => p.socketId === socket.id);
    if (pIdx === -1) return;
    unoPlayAction(targetRoom, pIdx, cardIdx, chosenColor);
  });

  socket.on('uno-draw-card', ({ room }) => {
    const targetRoom = room || socket.unoRoom;
    const game = unoGames[targetRoom];
    if (!game || !game.gameActive) return;
    const pIdx = game.players.findIndex(p => p.socketId === socket.id);
    if (pIdx === -1) return;
    unoDrawAction(targetRoom, pIdx, false);
  });

  socket.on('uno-fill-bots', ({ room }) => {
    const targetRoom = room || socket.unoRoom;
    if (unoGames[targetRoom]) {
      finalizeUnoLobbyToMatch(targetRoom);
    }
  });

  socket.on('uno-next-round', ({ room }) => {
    const targetRoom = room || socket.unoRoom;
    if (unoGames[targetRoom]) {
      startUnoRound(targetRoom);
    }
  });

  socket.on('uno-reset-room', ({ room }) => {
    const targetRoom = room || socket.unoRoom;
    if (targetRoom && unoGames[targetRoom]) {
      stopUnoTimers(unoGames[targetRoom]);
      delete unoGames[targetRoom];
    }
  });

  socket.on('uno-voice-join', ({ room }) => {
    const targetRoom = room || socket.unoRoom;
    if (!targetRoom) return;
    socket.join(targetRoom);
    socket.data.unoVoiceRoom = targetRoom;

    const roomSockets = io.sockets.adapter.rooms.get(targetRoom);
    const peers = roomSockets
      ? Array.from(roomSockets).filter((id) => id !== socket.id)
      : [];

    socket.emit('uno-voice-peers', peers);
  });

  socket.on('uno-webrtc-offer', ({ room, to, offer }) => {
    if (to) {
      io.to(to).emit('uno-webrtc-offer', { from: socket.id, offer });
    }
  });

  socket.on('uno-webrtc-answer', ({ room, to, answer }) => {
    if (to) {
      io.to(to).emit('uno-webrtc-answer', { from: socket.id, answer });
    }
  });

  socket.on('uno-webrtc-ice', ({ room, to, candidate }) => {
    if (to) {
      io.to(to).emit('uno-webrtc-ice', { from: socket.id, candidate });
    }
  });

  socket.on('disconnect', () => {
    const uRoom = socket.unoRoom || socket.data.unoVoiceRoom;
    if (uRoom) {
      socket.to(uRoom).emit('uno-voice-leave', socket.id);
      const game = unoGames[uRoom];
      if (game) {
        const idx = game.players.findIndex(p => p.socketId === socket.id);
        if (idx !== -1 && !game.players[idx].isBot) {
          game.players[idx].isBot = true;
          game.players[idx].name = 'ڕۆبۆت';
          game.players[idx].socketId = null;
        }
        const remainingHumans = game.players.filter(p => !p.isBot && p.socketId);
        if (remainingHumans.length === 0) {
          stopUnoTimers(game);
          delete unoGames[uRoom];
        } else {
          emitUnoSnapshot(uRoom);
        }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 سێرڤەر ئامادەیە لەسەر پۆرتی: ${PORT}`);
});