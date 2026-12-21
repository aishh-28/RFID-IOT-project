// Usage: npm run ports   -> shows the serial (COM) ports on this computer
const { SerialPort } = require('serialport');

SerialPort.list().then(ports => {
  if (!ports.length) return console.log('No serial ports found. Is the Arduino plugged in?');
  for (const p of ports) {
    console.log(`${p.path.padEnd(14)} ${p.manufacturer || ''} ${p.vendorId ? `(VID ${p.vendorId}, PID ${p.productId})` : ''}`);
  }
});
