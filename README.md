# 🏠 房地产新闻双源聚合阅读器

实时聚合**观点网**和**财联社**的房地产新闻，双栏展示，自动更新。

## 数据源

| 来源 | 栏目 | 更新 |
|------|------|------|
| 观点网 | 房地产 (guandian.cn/real_estate) | HTML 解析 (cheerio) |
| 财联社 | 房地产头条 (cls.cn/subject/1106) | SSR JSON 解析 |

## 本地运行

```bash
# 安装依赖
npm install

# 生成静态 HTML（一次性）
npm run generate

# 启动本地服务（http://localhost:3000）
npm start
```

## 自动部署

通过 GitHub Actions 每 15 分钟自动抓取最新新闻并部署到 GitHub Pages。

在仓库 Settings → Pages 中，将 Source 设为 **GitHub Actions**。
