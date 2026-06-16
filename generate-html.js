const https = require('https');
const cheerio = require('cheerio');
const fs = require('fs');

// ===== HTTP 请求 =====
function fetchHTML(url) {
  return new Promise((resolve, reject) => {
    https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

// ===== 观点网 爬虫 =====
function parseGuandian(html) {
  const $ = cheerio.load(html);
  const items = [];
  $('li').each((_, el) => {
    const $el = $(el);
    const $h3 = $el.find('h3').first();
    if (!$h3.length) return;
    const title = $h3.text().trim();
    if (!title || title.length < 4) return;
    const $link = $el.find('a[href*="/article/"]').first();
    let href = $link.attr('href');
    if (href && !href.startsWith('http')) href = 'https://www.guandian.cn' + href;
    const summary = ($el.find('p').first().text() || '').trim();
    let image = '';
    const $img = $el.find('img').first();
    if ($img.length) {
      image = $img.attr('src') || '';
      if (image && !image.startsWith('http')) image = 'https://www.guandian.cn' + image;
    }
    const tags = [];
    $el.find('#keyword a').each((_, t) => {
      const tag = $(t).text().trim();
      if (tag && !tags.includes(tag)) tags.push(tag);
    });
    let pubDate = '';
    const $ds = $el.find('#keyword span').first();
    if ($ds.length) pubDate = $ds.text().trim();
    if (!pubDate) pubDate = new Date().toISOString().split('T')[0] + ' 00:00';
    const m = href.match(/\/article\/\d+\/(\d+)\.html/);
    items.push({ title, link: href, description: summary || title, pubDate, guid: m ? m[1] : href, tags, image });
  });
  const seen = new Set();
  return items.filter(i => seen.has(i.link) ? false : (seen.add(i.link), true)).slice(0, 20);
}

// ===== 财联社 爬虫 =====
function fetchCLS() {
  return new Promise((resolve) => {
    console.log('[CLS] 抓取财联社房地产头条...');
    https.get('https://www.cls.cn/subject/1106', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
        'Referer': 'https://www.cls.cn/',
      },
      timeout: 20000,
    }, (res) => {
      console.log('[CLS] 响应状态:', res.statusCode);
      // 处理重定向
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        console.log('[CLS] 重定向到:', res.headers.location);
        const url = res.headers.location.startsWith('http') ? res.headers.location : 'https://www.cls.cn' + res.headers.location;
        https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' } }, (r2) => {
          let d2 = '';
          r2.on('data', c => d2 += c);
          r2.on('end', () => parseCLS(d2, resolve));
        }).on('error', () => resolve([]));
        return;
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => parseCLS(data, resolve));
    }).on('error', (e) => {
      console.log('[CLS] 请求失败:', e.message);
      resolve([]);
    });
  });
}

function parseCLS(html, resolve) {
  try {
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) { console.log('[CLS] 未找到 __NEXT_DATA__'); resolve([]); return; }
    const json = JSON.parse(match[1]);
    const articles = json.props?.pageProps?.data?.articles;
    if (!articles || !Array.isArray(articles)) { 
      console.log('[CLS] articles 字段为空或非数组, data keys:', json.props?.pageProps?.data ? Object.keys(json.props.pageProps.data).join(',') : 'no data');
      resolve([]); return; 
    }
    console.log('[CLS] 获取到', articles.length, '篇文章');
    const items = articles.map(a => ({
      title: a.article_title || '',
      link: 'https://www.cls.cn/detail/' + a.article_id,
      description: (a.article_brief || '').substring(0, 300),
      pubDate: a.article_time ? toBJ(a.article_time) : '',
      guid: 'cls-' + a.article_id,
      tags: (a.subjects || []).map(s => s.subject_name || '').filter(Boolean),
      image: a.article_img || '',
    }));
    const seen = new Set();
    resolve(items.filter(i => seen.has(i.link) ? false : (seen.add(i.link), true)).slice(0, 20));
  } catch (e) {
    console.log('[CLS] 解析异常:', e.message);
    resolve([]);
  }
}

// ===== 转义 =====
function esc(s) { const d = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }; return String(s).replace(/[&<>"]/g, c => d[c]); }
function escAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function toBJ(ts) { const d = new Date((ts + 8 * 3600) * 1000); return d.toISOString().replace('T', ' ').substring(0, 16); }

// ===== 渲染新闻列表 HTML =====
function renderNewsList(items, indexOffset) {
  let html = '';
  items.forEach((item, i) => {
    const num = indexOffset + i + 1;
    const tagsHtml = item.tags.slice(0, 4).map(t => `<span class="news-tag">${esc(t)}</span>`).join('');
    html += `<article class="news-item" onclick="window.open('${escAttr(item.link)}','_blank')" data-tags="${escAttr(item.tags.join(','))}">
      <div class="news-num">${num}</div>
      <div class="news-body">
        <h3 class="news-title">${esc(item.title)}</h3>
        <p class="news-summary">${esc(item.description)}</p>
        <div class="news-meta">
          <span class="news-date">${esc(item.pubDate)}</span>
          <div class="news-tags">${tagsHtml}</div>
        </div>
      </div>
    </article>`;
  });
  return html;
}

// ===== 生成 HTML =====
async function generate() {
  console.log('抓取观点网 + 财联社...');
  const [gdData, clsData] = await Promise.all([
    fetchHTML('https://www.guandian.cn/real_estate/').then(parseGuandian).catch((e) => { console.log('[GD] 失败:', e.message); return []; }),
    fetchCLS(),
  ]);
  console.log(`观点网 ${gdData.length} 条 + 财联社 ${clsData.length} 条`);

  const gdHtml = renderNewsList(gdData, 0);
  const clsHtml = renderNewsList(clsData, 0);

  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const dateStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>房地产新闻聚合 · 观点网 + 财联社</title>
<style>
:root {
  --bg: #f0ede6;
  --card-bg: #ffffff;
  --text: #1a1814;
  --text-secondary: #5c5544;
  --text-muted: #999080;
  --border: #e4ddd0;
  --gd-accent: #c0392b;
  --gd-light: #fef5f4;
  --gd-bg: #fdf8f6;
  --cls-accent: #1a56db;
  --cls-light: #f0f6ff;
  --cls-bg: #f8faff;
  --shadow: 0 1px 2px rgba(0,0,0,0.04);
  --shadow-hover: 0 2px 8px rgba(0,0,0,0.06);
  --radius: 6px;
}
* { margin: 0; padding: 0; box-sizing: border-box; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
  min-height: 100vh;
}

/* Header */
.header {
  background: #fff;
  border-bottom: 1px solid var(--border);
  padding: 12px 0;
  position: sticky;
  top: 0;
  z-index: 100;
}
.header-inner {
  max-width: 1300px;
  margin: 0 auto;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.header-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.header-logo {
  font-size: 24px;
}
.header-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.5px;
}
.header-meta {
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 16px;
}
.header-meta span {
  display: flex;
  align-items: center;
  gap: 4px;
}
.header-refresh {
  background: #f5f3ef;
  border: 1px solid var(--border);
  color: var(--text-secondary);
  padding: 6px 16px;
  border-radius: 16px;
  cursor: pointer;
  font-size: 12px;
  transition: all .2s;
  font-family: inherit;
}
.header-refresh:hover { background: #e8e2d5; }

/* Main */
.main {
  max-width: 1300px;
  margin: 0 auto;
  padding: 16px 20px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

/* Column */
.column {
  background: #fff;
  border-radius: 10px;
  overflow: hidden;
  box-shadow: 0 1px 4px rgba(0,0,0,0.04);
  display: flex;
  flex-direction: column;
}
.column-head {
  padding: 14px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border);
  font-weight: 700;
  font-size: 15px;
}
.column-head-gd {
  background: linear-gradient(135deg, var(--gd-bg), #fff);
  color: var(--gd-accent);
}
.column-head-cls {
  background: linear-gradient(135deg, var(--cls-bg), #fff);
  color: var(--cls-accent);
}
.column-head .col-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 8px;
  display: inline-block;
}
.col-dot-gd { background: var(--gd-accent); }
.col-dot-cls { background: var(--cls-accent); }
.col-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-muted);
}

/* News List */
.column-list {
  flex: 1;
  max-height: calc(100vh - 140px);
  overflow-y: auto;
  padding: 6px 0;
}
.column-list::-webkit-scrollbar { width: 5px; }
.column-list::-webkit-scrollbar-thumb { background: #d5ccbb; border-radius: 3px; }

.news-item {
  display: flex;
  gap: 12px;
  padding: 12px 18px;
  cursor: pointer;
  transition: background 0.15s;
  border-bottom: 1px solid #f5f2ec;
}
.news-item:last-child { border-bottom: none; }
.news-item:hover { background: #faf8f5; }
.news-item.hidden { display: none; }

.news-num {
  width: 24px;
  min-width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  margin-top: 2px;
}
.column-list .news-item:nth-child(-n+3) .news-num { background: var(--gd-accent); }
.column-list .news-item:nth-child(n+4) .news-num { background: #c5bdaa; }
.cls-list .news-item:nth-child(-n+3) .news-num { background: var(--cls-accent); }
.cls-list .news-item:nth-child(n+4) .news-num { background: #95aed4; }

.news-body { flex: 1; min-width: 0; }
.news-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  margin-bottom: 4px;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.news-item:hover .news-title { color: var(--gd-accent); }
.cls-list .news-item:hover .news-title { color: var(--cls-accent); }

.news-summary {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
  margin-bottom: 6px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.news-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.news-date {
  font-size: 11px;
  color: var(--text-muted);
}
.news-tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.news-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: #f5f2ec;
  color: #8a7e6b;
}

/* Footer */
.footer {
  text-align: center;
  padding: 16px;
  color: var(--text-muted);
  font-size: 11px;
}
.footer a { color: var(--text-secondary); text-decoration: none; }
.footer a:hover { color: var(--gd-accent); }

/* Responsive */
@media (max-width: 900px) {
  .main { grid-template-columns: 1fr; }
  .column-list { max-height: none; }
}
</style>
</head>
<body>

<header class="header">
  <div class="header-inner">
    <div class="header-brand">
      <span class="header-logo">🏠</span>
      <span class="header-title">房地产新闻聚合</span>
    </div>
    <div class="header-meta">
      <span>观点网 ${gdData.length} 条</span>
      <span>财联社 ${clsData.length} 条</span>
      <span>更新于 ${timeStr}</span>
      <span>${dateStr}</span>
    </div>
    <button class="header-refresh" onclick="location.reload()">🔄 刷新</button>
  </div>
</header>

<div class="main">
  <!-- 观点网 -->
  <div class="column">
    <div class="column-head column-head-gd">
      <span><span class="col-dot col-dot-gd"></span>观点网 · 房地产</span>
      <span class="col-count">${gdData.length} 条</span>
    </div>
    <div class="column-list" id="gdList">
${gdHtml}    </div>
  </div>

  <!-- 财联社 -->
  <div class="column">
    <div class="column-head column-head-cls">
      <span><span class="col-dot col-dot-cls"></span>财联社 · 房地产头条</span>
      <span class="col-count">${clsData.length} 条</span>
    </div>
    <div class="column-list cls-list" id="clsList">
${clsHtml}    </div>
  </div>
</div>

<footer class="footer">
  新闻来源：<a href="https://www.guandian.cn/real_estate/" target="_blank">观点网</a> · <a href="https://www.cls.cn/subject/1106" target="_blank">财联社</a> ｜ 实时聚合 ｜ <a href="http://localhost:3000/rss.xml" target="_blank">RSS 源</a>
</footer>

<script>
// ===== 服务端注入最新数据时重新渲染 =====
(function() {
  if (!window.__GD_DATA__ && !window.__CLS_DATA__) return;
  var gd = window.__GD_DATA__ || [];
  var cls = window.__CLS_DATA__ || [];
  window.__GD_DATA__ = window.__CLS_DATA__ = null;

  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  function escAttr(s) { return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

  function renderList(data, containerId) {
    var html = '';
    data.forEach(function(item, i) {
      var tagsHtml = item.tags.slice(0, 4).map(function(t) { return '<span class="news-tag">' + esc(t) + '</span>'; }).join('');
      html += '<article class="news-item" onclick="window.open(\\'' + escAttr(item.link) + '\\',\\'_blank\\')" data-tags="' + escAttr(item.tags.join(',')) + '">' +
        '<div class="news-num">' + (i + 1) + '</div>' +
        '<div class="news-body">' +
          '<h3 class="news-title">' + esc(item.title) + '</h3>' +
          '<p class="news-summary">' + esc(item.description) + '</p>' +
          '<div class="news-meta">' +
            '<span class="news-date">' + esc(item.pubDate) + '</span>' +
            '<div class="news-tags">' + tagsHtml + '</div>' +
          '</div>' +
        '</div>' +
      '</article>';
    });
    document.getElementById(containerId).innerHTML = html;
    document.querySelector('#' + containerId).closest('.column').querySelector('.col-count').textContent = data.length + ' 条';
  }

  if (gd.length) renderList(gd, 'gdList');
  if (cls.length) renderList(cls, 'clsList');

  // Update header counts
  var stats = document.querySelectorAll('.header-meta span');
  if (gd.length && stats[0]) stats[0].textContent = '观点网 ' + gd.length + ' 条';
  if (cls.length && stats[1]) stats[1].textContent = '财联社 ' + cls.length + ' 条';
})();
</script>

</body>
</html>`;

  fs.writeFileSync(__dirname + '/index.html', html, 'utf-8');
  console.log(`Generated: ${__dirname}/index.html`);
  console.log(`  观点网 ${gdData.length} + 财联社 ${clsData.length} 条`);
}

generate().catch(err => { console.error('Error:', err.message); process.exit(1); });
