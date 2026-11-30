import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { loadConfig } from './config.mjs';
import { Store } from './store.mjs';
import { hashPassword, validateOwnerUsername, validateStrongPassword } from './auth.mjs';

if (!stdin.isTTY) { console.error('Run npm run owner in an interactive terminal. Passwords must not be passed in command arguments.'); process.exit(1); }
const config = loadConfig();
const store = new Store(config.dataDir);
let muted = false;
const output = new Writable({ write(chunk, _encoding, done) { if (!muted) stdout.write(chunk); done(); } });
const rl = createInterface({ input: stdin, output, terminal: true });
async function ask(label, hidden = false) {
  stdout.write(label); muted = hidden;
  const answer = await new Promise(resolve => rl.question('', resolve));
  muted = false; if (hidden) stdout.write('\n');
  return answer;
}
try {
  if (store.owner()) {
    const confirmation = await ask('An owner already exists. Type RESET to change the login, clear passkeys, and revoke all sessions: ');
    if (confirmation !== 'RESET') { console.log('No changes made.'); process.exitCode = 0; }
    else await configure(true);
  } else await configure(false);
} finally { rl.close(); store.close(); }
async function configure(isReset) {
  const username = validateOwnerUsername(await ask('Owner username: '));
  const password = validateStrongPassword(await ask('Password (at least 12 characters; hidden): ', true), username);
  if (password !== await ask('Confirm password: ', true)) throw new Error('Passwords did not match.');
  store.setOwner(username, await hashPassword(password));
  store.recordEvent(isReset ? 'owner_reset_cli' : 'owner_created', 'Local terminal command', 'local');
  console.log('Owner saved. Existing sessions have been revoked. Open the dashboard to sign in.');
}
