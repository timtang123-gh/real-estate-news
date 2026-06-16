const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

// ===== 配置 =====
const PORT = 3000;
const CACHE_DURATION = 5 * 60 * 1000; // 5分钟缓存
const TARGET_URL = 'https://www.guandian.cn/real_estate/';

let rssCache = { xml: '', html: '', items: [], timestamp: 0 };

// ===== MIME 类型 =====
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/rss+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// ===== HTTP 请求封装 =====
function fetchHTML(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
      timeout: 15000,
    }, (res) => {
      // 处理重定向
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchHTML(res.headers.location.startsWith('http') ? res.headers.location : new URL(res.headers.location, url).href)
          .then(resolve).catch(reject);
        return;
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// ===== 解析观点网房地产栏目 =====
function parseNewsList(html) {
  const $ = cheerio.load(html);
  const items = [];

  // 观点网结构: li 中包含 con_l_con_l (图片) 和 con_l_con_r (标题/摘要/标签/日期)
  const $items = $('li').filter((_, el) => $(el).find('a[href*="/article/"]').length > 0);

  $items.each((_, el) => {
    const $el = $(el);

    // 标题（h3 标签）
    const $h3 = $el.find('h3').first();
    if (!$h3.length) return;
    const title = $h3.text().trim();
    if (!title || title.length < 4) return;

    // 文章链接
    const $link = $el.find('a[href*="/article/"]').first();
    let href = $link.attr('href');
    if (href && !href.startsWith('http')) {
      href = 'https://www.guandian.cn' + href;
    }

    // 摘要（p 标签）
    const $p = $el.find('p').first();
    const summary = $p.length ? $p.text().trim() : '';

    // 图片
    let image = '';
    const $img = $el.find('img').first();
    if ($img.length) {
      image = $img.attr('src') || '';
      if (image && !image.startsWith('http')) {
        image = 'https://www.guandian.cn' + image;
      }
    }

    // 标签（id="keyword" 内部的 a 标签）
    const tags = [];
    $el.find('#keyword a').each((_, tagEl) => {
      const tag = $(tagEl).text().trim();
      if (tag && !tags.includes(tag)) {
        tags.push(tag);
      }
    });

    // 日期（id="keyword" 内部的 span）
    let pubDate = '';
    const $dateSpan = $el.find('#keyword span').first();
    if ($dateSpan.length) {
      pubDate = $dateSpan.text().trim();
    }
    if (!pubDate) {
      pubDate = new Date().toISOString().split('T')[0] + ' 00:00';
    }

    // 文章ID
    const idMatch = href.match(/\/article\/\d+\/(\d+)\.html/);
    const guid = idMatch ? idMatch[1] : href;

    items.push({
      title,
      link: href,
      description: summary || title,
      pubDate,
      guid,
      tags,
      image,
      source: '观点网',
    });
  });

  // 去重 + 最多50条
  const seen = new Set();
  return items.filter(item => {
    if (seen.has(item.link)) return false;
    seen.add(item.link);
    return true;
  }).slice(0, 50);
}

// ===== 解析财联社房地产头条 (subject/1106, SSR) =====
function fetchCLSNews() {
  return new Promise((resolve, reject) => {
    https.get('https://www.cls.cn/subject/1106', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      timeout: 15000,
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const match = data.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
          if (!match) { resolve([]); return; }
          const json = JSON.parse(match[1]);
          const articles = json.props?.pageProps?.data?.articles;
          if (!articles || !Array.isArray(articles)) { resolve([]); return; }

          const items = articles.map(a => ({
            title: a.article_title || '',
            link: 'https://www.cls.cn/detail/' + a.article_id,
            description: (a.article_brief || '').substring(0, 300),
            pubDate: a.article_time ? toBeijingTime(a.article_time) : '',
            guid: 'cls-' + a.article_id,
            tags: (a.subjects || []).map(s => s.subject_name || '').filter(Boolean),
            image: a.article_img || '',
            source: '财联社',
          }));

          const seen = new Set();
          resolve(items.filter(i => seen.has(i.link) ? false : (seen.add(i.link), true)).slice(0, 20));
        } catch (e) { resolve([]); }
      });
    }).on('error', () => resolve([]));
  });
}

// ===== 生成 RSS 2.0 XML =====
function generateRSS(items) {
  const now = new Date().toUTCString();

  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>房地产新闻聚合 · 观点网 + 财联社</title>
  <link>https://www.guandian.cn/real_estate/</link>
  <description>观点网房地产栏目 + 财联社房地产头条，双源聚合，涵盖住宅开发、土地市场、商业地产、资本金融等领域</description>
  <language>zh-CN</language>
  <lastBuildDate>${now}</lastBuildDate>
  <generator>Guandian RSS Reader</generator>
  <atom:link href="http://localhost:${PORT}/rss.xml" rel="self" type="application/rss+xml"/>
  <image>
    <url>https://www.guandian.cn/favicon.ico</url>
    <title>观点网 - 房地产新闻</title>
    <link>https://www.guandian.cn/real_estate/</link>
  </image>
`;

  for (const item of items) {
    const pubDate = parseDate(item.pubDate);
    const tagsXml = item.tags.map(t => `    <category>${escapeXml(t)}</category>`).join('\n');
    const imageXml = item.image ? `    <enclosure url="${escapeXml(item.image)}" type="image/jpeg"/>` : '';

    xml += `  <item>
    <title>${escapeXml(item.title)}</title>
    <link>${escapeXml(item.link)}</link>
    <description>${escapeXml(item.description)}</description>
    <guid isPermaLink="false">${item.guid}</guid>
    <pubDate>${pubDate}</pubDate>
    <source url="${escapeXml(item.link)}">${escapeXml(item.source || '')}</source>
${tagsXml}
${imageXml}
  </item>
`;
  }

  xml += `</channel>
</rss>`;

  return xml;
}

function escapeXml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Unix时间戳 → 北京时间字符串 (YYYY-MM-DD HH:mm)
function toBeijingTime(ts) {
  const d = new Date((ts + 8 * 3600) * 1000);
  return d.toISOString().replace('T', ' ').substring(0, 16);
}

function parseDate(dateStr) {
  try {
    const d = new Date(dateStr.replace(' ', 'T') + ':00+08:00');
    if (isNaN(d.getTime())) throw new Error('Invalid date');
    return d.toUTCString();
  } catch {
    return new Date().toUTCString();
  }
}

// ===== 静态文件服务 =====
function serveStatic(res, filePath) {
  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
}

// ===== HTTP 服务器 =====
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // RSS 端点
  if (pathname === '/rss.xml') {
    try {
      // 检查缓存
      const now = Date.now();
      if (rssCache.xml && (now - rssCache.timestamp) < CACHE_DURATION) {
        res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', 'X-Cache': 'HIT' });
        res.end(rssCache.xml);
        return;
      }

      console.log('[RSS] 正在抓取观点网 + 财联社...');
      const [gdItems, clsItems] = await Promise.all([
        fetchHTML(TARGET_URL).then(parseNewsList).catch(() => []),
        fetchCLSNews(),
      ]);
      const allItems = [...gdItems, ...clsItems]
        .sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || ''))
        .slice(0, 50);
      console.log(`[RSS] 观点网 ${gdItems.length} + 财联社 ${clsItems.length} → ${allItems.length} 条`);

      const xml = generateRSS(allItems);
      rssCache = { xml, items: allItems, timestamp: now, html: '' };

      res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', 'X-Cache': 'MISS' });
      res.end(xml);
    } catch (err) {
      console.error('[RSS] 错误:', err.message);
      // 如果有缓存，返回过期缓存
      if (rssCache.xml) {
        res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', 'X-Cache': 'STALE' });
        res.end(rssCache.xml);
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('获取新闻失败，请稍后重试');
    }
    return;
  }

  // 首页 - 实时抓取最新数据并动态渲染 HTML
  if (pathname === '/' || pathname === '/index.html') {
    try {
      // 首页缓存1分钟，避免频繁抓取
      const now = Date.now();
      const HOME_CACHE = 60 * 1000;
      if (rssCache.html && (now - rssCache.timestamp) < HOME_CACHE) {
        console.log(`[WWW] 返回缓存 (${Math.round((now - rssCache.timestamp)/1000)}s 前)`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Cache': 'HIT' });
        res.end(rssCache.html);
        return;
      }

      console.log('[WWW] 实时抓取观点网 + 财联社最新新闻...');
      const [gdItems, clsItems] = await Promise.all([
        fetchHTML(TARGET_URL).then(parseNewsList).catch(() => []),
        fetchCLSNews(),
      ]);
      
      // 合并用于 RSS
      const allItems = [...gdItems, ...clsItems]
        .sort((a, b) => (b.pubDate || '').localeCompare(a.pubDate || ''))
        .slice(0, 50);
      
      console.log(`[WWW] 观点网 ${gdItems.length} 条 + 财联社 ${clsItems.length} 条 → 合并 ${allItems.length} 条`);

      // 生成 RSS（顺便更新 RSS 缓存）
      const xml = generateRSS(allItems);
      rssCache.xml = xml;
      rssCache.items = allItems;
      rssCache.timestamp = now;

      // 读取 HTML 模板并分别注入两源数据
      fs.readFile(path.join(__dirname, 'index.html'), 'utf-8', (err, template) => {
        if (err) {
          res.writeHead(500);
          res.end('Template error');
          return;
        }
        const gdJson = JSON.stringify(gdItems);
        const clsJson = JSON.stringify(clsItems);
        const rendered = template.replace('</head>',
          `<script>window.__GD_DATA__ = ${gdJson};\nwindow.__CLS_DATA__ = ${clsJson};</script>\n</head>`);
        rssCache.html = rendered; // 缓存渲染后的 HTML
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Cache': 'MISS' });
        res.end(rendered);
      });
    } catch (err) {
      console.error('[WWW] 错误:', err.message);
      // 降级：返回缓存的 HTML 或静态文件
      if (rssCache.html) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Cache': 'STALE' });
        res.end(rssCache.html);
      } else {
        serveStatic(res, path.join(__dirname, 'index.html'));
      }
    }
    return;
  }

  // 其他静态文件
  const filePath = path.join(__dirname, pathname);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    serveStatic(res, filePath);
    return;
  }

  // 404
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

server.listen(PORT, () => {
  console.log(`\n🏠 房地产新闻双源聚合阅读器 (观点网 + 财联社)`);
  console.log(`   RSS 源:  http://localhost:${PORT}/rss.xml`);
  console.log(`   阅读器:  http://localhost:${PORT}/\n`);
});
