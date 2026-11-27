import bcrypt from 'bcryptjs';

const password = process.argv[2];
if (!password) {
  console.error('Usage: npm run hash-password -- "your-password"');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Use a password of at least 8 characters.');
  process.exit(1);
}
const hash = await bcrypt.hash(password, 10);
console.log('\nAdd this to Render (and backend/.env):\n');
console.log(`ADMIN_PASSWORD_HASH=${hash}\n`);
