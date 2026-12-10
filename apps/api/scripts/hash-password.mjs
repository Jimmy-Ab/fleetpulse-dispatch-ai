// Prints a DISPATCHER_USERS password hash. Reads the password from stdin so it never lands in shell history.
// Usage: npm run hash-password -w apps/api   (then type the password and press Enter)
import { randomBytes, scryptSync } from 'node:crypto';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY });
process.stderr.write('Password: ');
rl.once('line', (password) => {
  rl.close();
  if (password.length < 12) {
    process.stderr.write('\nUse at least 12 characters.\n');
    process.exit(1);
  }
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  process.stdout.write(`\nscrypt$${salt.toString('base64url')}$${hash.toString('base64url')}\n`);
});
