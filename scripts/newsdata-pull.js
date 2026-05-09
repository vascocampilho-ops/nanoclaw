#!/usr/bin/env node

/**
 * NewsData.io pull script
 * Fetches top 10 articles about ESM, EFSF, euro, Eurogroup, stablecoins
 * Writes to vault Inbox for processing by vault processor at 3am
 */

import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const API_KEY = 'pub_94f313c6c076417fa0f75c74cbf35858';
const API_URL = 'https://newsdata.io/api/1/news';
// More specific keywords to avoid generic results (focused on EU institutional/financial)
const KEYWORDS = [
  'ESM',
  'EFSF',
  'Eurogroup',
  'European Central Bank',
  'stablecoins',
  'EUR/USD',
  'eurozone',
  'Pierre Gramegna',
  'Kyriakos Pierrakakis',
  'Christine Lagarde',
  'Valdis Dombrovskis',
];
const VAULT_PATH = '/home/claude-agent/vault';
const INBOX_PATH = path.join(VAULT_PATH, 'Inbox', 'feeds');

// Format date as YYYY-MM-DD
const getToday = () => {
  const d = new Date();
  return d.toISOString().split('T')[0];
};

// Fetch articles from NewsData
async function fetchNews() {
  // Build query with individual keywords, try each one
  const allArticles = [];
  const seen = new Set();

  for (const keyword of KEYWORDS) {
    const params = new URLSearchParams({
      apikey: API_KEY,
      q: keyword,
      language: 'en',
      size: 10,
    });

    const result = await new Promise((resolve, reject) => {
      const url = `${API_URL}?${params}`;

      https.get(url, (res) => {
        let data = '';

        res.on('data', (chunk) => {
          data += chunk;
        });

        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (json.status === 'success' && json.results) {
              resolve(json.results || []);
            } else {
              reject(new Error(`API error for "${keyword}": ${json.status}`));
            }
          } catch (e) {
            reject(new Error(`Parse error for "${keyword}": ${e.message}`));
          }
        });
      }).on('error', reject);
    });

    // Deduplicate by article_id
    for (const article of result) {
      if (!seen.has(article.article_id)) {
        seen.add(article.article_id);
        allArticles.push(article);
      }
    }
  }

  // Return top 10 by date
  return allArticles
    .sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate))
    .slice(0, 10);
}

// Format articles as markdown
function formatMarkdown(articles) {
  if (!articles || articles.length === 0) {
    return '## News digest\n\n_No articles found today._\n';
  }

  let md = '## News digest\n\n';

  articles.forEach((article) => {
    const title = article.title || 'Untitled';
    const link = article.link || '#';
    const desc = article.description || article.content || 'No summary available';

    // Truncate description to ~2 lines (150 chars)
    const summary = desc.substring(0, 150).trim();
    const source = article.source_name || article.source_id || 'Unknown source';

    md += `- **[${title}](${link})** — ${source}\n`;
    md += `  ${summary}${summary.length === 150 ? '...' : ''}\n`;
    md += '\n';
  });

  return md;
}

// Write to Inbox
async function writeToInbox(markdown) {
  if (!fs.existsSync(INBOX_PATH)) {
    fs.mkdirSync(INBOX_PATH, { recursive: true });
  }

  const filename = `newsdata-${getToday()}.md`;
  const filepath = path.join(INBOX_PATH, filename);

  fs.writeFileSync(filepath, markdown, 'utf8');
  console.log(`✓ Written to ${filepath}`);
  return filepath;
}

// Main
async function main() {
  try {
    console.log(`[${new Date().toISOString()}] Pulling NewsData...`);

    const articles = await fetchNews();
    console.log(`✓ Fetched ${articles.length} articles`);

    const markdown = formatMarkdown(articles);
    await writeToInbox(markdown);

    console.log('✓ Done');
    process.exit(0);
  } catch (error) {
    console.error(`✗ Error: ${error.message}`);
    process.exit(1);
  }
}

main();
