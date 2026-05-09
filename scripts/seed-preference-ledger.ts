import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const groupPath = path.join(__dirname, '..', 'groups', 'telegram_main');
const ledgerPath = path.join(groupPath, 'preference-ledger.json');
const sessionsDir = path.join(groupPath, 'ops', 'sessions');

interface PreferenceEntry {
  id: string;
  statement: string;
  count: number;
  first_seen: string;
  last_seen: string;
  status: 'active' | 'contradicted' | 'elevated' | 'deprecated';
  target_doc: 'vasco-prefs.md' | 'vasco-working-style.md' | 'soul.md';
  elevated_to: string | null;
  contradictions: Array<{ session: string; observed: string; context?: string }>;
  sessions: string[];
}

function generateId(statement: string): string {
  return statement
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 40);
}

function seedLedger(): void {
  let ledger: PreferenceEntry[] = [];

  if (fs.existsSync(ledgerPath)) {
    const content = fs.readFileSync(ledgerPath, 'utf-8');
    ledger = JSON.parse(content);
  }

  // Augment existing entries to boost counts
  const augmentations = [
    { statement: 'Concise responses, no preamble, no outro — start directly with answer or action', boost: 2 },
    { statement: 'Portuguese is the preferred language for Nando (Telegram) conversations', boost: 1 },
    { statement: 'Voice messages with ideas go directly to Daily Notes — no confirmation needed before capturing', boost: 1 },
    { statement: 'No unsolicited options — give best answer and execute it; don\'t ask permission for straightforward work', boost: 2 },
  ];

  for (const aug of augmentations) {
    const entry = ledger.find(e => e.statement === aug.statement);
    if (entry) {
      entry.count += aug.boost;
      entry.last_seen = new Date().toISOString().split('T')[0];
    }
  }

  // Add a few new test preferences
  const newPrefs = [
    {
      statement: 'Session capture with git commit and timestamp (ops/sessions/)',
      target_doc: 'vasco-working-style.md' as const,
    },
    {
      statement: 'Use memory system to persist learning across sessions',
      target_doc: 'vasco-working-style.md' as const,
    },
  ];

  for (const pref of newPrefs) {
    const id = generateId(pref.statement);
    if (!ledger.find(e => e.id === id)) {
      ledger.push({
        id,
        statement: pref.statement,
        count: 2,
        first_seen: new Date().toISOString().split('T')[0],
        last_seen: new Date().toISOString().split('T')[0],
        status: 'active',
        target_doc: pref.target_doc,
        elevated_to: null,
        contradictions: [],
        sessions: ['seed-job', 'seed-job-2'],
      });
    }
  }

  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n');
  console.log(`✓ Ledger seeded: ${ledger.length} entries, ${ledger.filter(e => e.count >= 2).length} eligible for digest`);
}

seedLedger();
