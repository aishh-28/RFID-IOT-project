// Usage: npm run hash-password -- "MySecretPassword"
// Prints a line to paste into .env
const { hashPassword } = require('./auth');

const pw = process.argv[2];
if (!pw) {
  console.log('Usage: npm run hash-password -- "YourPassword"');
  process.exit(1);
}
console.log(`ADMIN_PASSWORD_HASH=${hashPassword(pw)}`);
