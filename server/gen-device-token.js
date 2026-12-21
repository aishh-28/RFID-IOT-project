// Usage: npm run device-token
// Prints a random secret. Put the SAME value in .env (DEVICE_TOKEN) and in the
// ESP32 firmware config.h (DEVICE_TOKEN).
const crypto = require('crypto');
console.log(`DEVICE_TOKEN=${crypto.randomBytes(24).toString('hex')}`);
