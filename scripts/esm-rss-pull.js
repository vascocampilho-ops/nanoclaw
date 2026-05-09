#!/usr/bin/env node

/**
 * ESM RSS pull script
 * Fetches ESM feeds: press releases, conferences, speeches, interviews, articles, blog, briefs
 * Writes to vault Inbox for processing by vault processor at 3am
 */

import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FEEDS = [
  { name: 'Press Releases', url: 'https://rss.app/feeds/YsmdOFZgmdwEgdix.xml' },
  { name: 'Press Conferences', url: 'https://rss.app/feeds/MKUPMUwsq12EbTL1.xml' },
  { name: 'Speeches', url: 'https://rss.app/feeds/QNPJhFdkv4tv6yqd.xml' },
  { name: 'Interviews', url: 'https://rss.app/feeds/Hkjdnubd4E7vGCYa.xml' },
  { name: 'Articles / Op-Eds', url: 'https://rss.app/feeds/UYNdSB967bY26tkJ.xml' },
  { name: 'Blog', url: 'https://rss.app/feeds/vIYtqASTPXlDNgHA.xml' },
  { name: 'Briefs', url: 'https://rss.app/feeds/498vfqrvePPAnamS.xml' },
];

const VAULT_PATH = '/home/claude-agent/vault';
const INBOX_PATH = path.join(VAULT_PATH, 'Inbox', 'feeds');

// Format date as YYYY-MM-DD
const getToday = () => {
  const d = new Date();
  return d.toISOString().split('T')[0];
};

// Fetch and parse a single RSS feed
async function fetchFeed(feedUrl) {
  return new Promise((resolve, reject) => {
    https.get(feedUrl, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          const items = parseRSSXML(data);
          resolve(items);
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

// Strip CDATA wrappers and HTML tags from RSS field content
function cleanRSSField(raw) {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1') // unwrap CDATA
    .replace(/<[^>]*>/g, '')                        // strip remaining HTML tags
    .trim();
}

// Simple RSS XML parser — extracts item title, link, description, pubDate
function parseRSSXML(xmlText) {
  const items = [];
  // Extract each <item> block
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;

  while ((match = itemRegex.exec(xmlText)) !== null) {
    const itemText = match[1];

    // Extract title
    const titleMatch = itemText.match(/<title[^>]*>([\s\S]*?)<\/title>/);
    const title = titleMatch ? cleanRSSField(titleMatch[1]) : '';

    // Extract link — RSS <link> is often plain text or inside CDATA
    const linkMatch = itemText.match(/<link[^>]*>([\s\S]*?)<\/link>/);
    const link = linkMatch ? cleanRSSField(linkMatch[1]) : '';

    // Extract description
    const descMatch = itemText.match(/<description[^>]*>([\s\S]*?)<\/description>/);
    const description = descMatch ? cleanRSSField(descMatch[1]) : '';

    // Extract pubDate
    const pubDateMatch = itemText.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/);
    const pubDate = pubDateMatch ? cleanRSSField(pubDateMatch[1]) : '';

    if (title && link) {
      items.push({ title, link, description, pubDate });
    }
  }

  return items;
}

// Fetch all feeds, deduplicate, and filter to items from the last 48 hours
async function fetchAllFeeds() {
  const allItems = [];
  const seen = new Set();
  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000); // 48 hours ago

  for (const feed of FEEDS) {
    try {
      const items = await fetchFeed(feed.url);
      for (const item of items) {
        // Deduplicate by URL
        if (seen.has(item.link)) continue;
        seen.add(item.link);

        // Filter by pubDate — include if recent or if pubDate is missing/unparseable
        if (item.pubDate) {
          const pub = new Date(item.pubDate);
          if (!isNaN(pub.getTime()) && pub < cutoff) continue;
        }

        allItems.push({ ...item, source: feed.name });
      }
    } catch (err) {
      console.error(`Error fetching ${feed.name}: ${err.message}`);
    }
  }

  // Sort by feed name, then alphabetically
  return allItems.sort((a, b) => {
    if (a.source !== b.source) {
      return FEEDS.findIndex((f) => f.name === a.source) -
             FEEDS.findIndex((f) => f.name === b.source);
    }
    return a.title.localeCompare(b.title);
  });
}

// Format articles as markdown
function formatMarkdown(items) {
  if (!items || items.length === 0) {
    return '## ESM sources\n\n_No items found today._\n';
  }

  let md = '## ESM sources\n\n';
  let currentSource = '';

  for (const item of items) {
    if (item.source !== currentSource) {
      currentSource = item.source;
      md += `### ${currentSource}\n\n`;
    }

    const title = item.title || 'Untitled';
    const link = item.link || '#';
    const desc = item.description || 'No summary available';

    // Truncate description to ~2 lines (150 chars)
    const summary = desc.substring(0, 150).trim();

    md += `- **[${title}](${link})**\n`;
    if (summary) {
      md += `  ${summary}${summary.length === 150 ? '...' : ''}\n`;
    }
    md += '\n';
  }

  return md;
}

// Write to Inbox
async function writeToInbox(markdown) {
  if (!fs.existsSync(INBOX_PATH)) {
    fs.mkdirSync(INBOX_PATH, { recursive: true });
  }

  const filename = `esm-rss-${getToday()}.md`;
  const filepath = path.join(INBOX_PATH, filename);

  fs.writeFileSync(filepath, markdown, 'utf8');
  console.log(`✓ Written to ${filepath}`);
  return filepath;
}

// Main
async function main() {
  try {
    console.log(`[${new Date().toISOString()}] Pulling ESM RSS feeds...`);

    const items = await fetchAllFeeds();
    console.log(`✓ Fetched ${items.length} items`);

    const markdown = formatMarkdown(items);
    await writeToInbox(markdown);

    console.log('✓ Done');
    process.exit(0);
  } catch (error) {
    console.error(`✗ Error: ${error.message}`);
    process.exit(1);
  }
}

main();
