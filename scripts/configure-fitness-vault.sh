#!/bin/bash
# Configure telegram_fitness to mount the vault

set -e

DB_PATH="$HOME/.config/nanoclaw/nanoclaw.db"

if [ ! -f "$DB_PATH" ]; then
  echo "❌ Database not found at $DB_PATH"
  exit 1
fi

# Use Node.js to update the database
node --input-type=module << 'EOF'
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(process.env.HOME, '.config/nanoclaw/nanoclaw.db');

try {
  const db = new Database(dbPath);

  // Check if the database has the registered_groups table
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='registered_groups'"
  ).all();

  if (tables.length === 0) {
    console.log('⚠️  registered_groups table not found. Database may not be initialized.');
    process.exit(1);
  }

  const containerConfig = {
    additionalMounts: [
      {
        hostPath: '/home/claude-agent/vault',
        containerPath: 'vault',
        readonly: false
      }
    ]
  };

  const result = db.prepare(`
    UPDATE registered_groups
    SET container_config = json(?)
    WHERE name = ?
  `).run(JSON.stringify(containerConfig), 'telegram_fitness');

  if (result.changes > 0) {
    console.log('✅ telegram_fitness configured with vault mount');
  } else {
    console.log('⚠️  No rows updated. Group may not exist yet.');
  }

  db.close();
} catch (err) {
  console.error('❌ Error:', err.message);
  process.exit(1);
}
EOF
