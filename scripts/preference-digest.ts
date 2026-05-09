import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  PreferenceEntry,
  filterActivePreferences,
  formatDigestMessage,
} from '../dist/preference-digest-processor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const groupFolder = process.env.GROUP_FOLDER || 'telegram_main';
const groupPath = path.join(__dirname, '..', 'groups', groupFolder);
const ledgerPath = path.join(groupPath, 'preference-ledger.json');

export async function runPreferenceDigest(): Promise<string> {
  if (!fs.existsSync(ledgerPath)) {
    return '_Preference ledger not found._';
  }

  const ledgerText = fs.readFileSync(ledgerPath, 'utf-8');
  let ledger: PreferenceEntry[];
  try {
    ledger = JSON.parse(ledgerText);
  } catch (err) {
    return `_Erro: preference ledger malformed. ${err instanceof Error ? err.message : String(err)}_`;
  }
  const active = filterActivePreferences(ledger);

  return formatDigestMessage(active);
}

// CLI entry point
if (import.meta.url === `file://${process.argv[1]}`) {
  runPreferenceDigest().then((message) => {
    console.log(message);
  });
}
