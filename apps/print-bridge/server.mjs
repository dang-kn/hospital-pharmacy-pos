import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';

/**
 * Optional Counter Local Print Bridge (ESC/POS 80mm / 58mm).
 * Listens ONLY on loopback (127.0.0.1:19100) and forwards base64 ESC/POS payloads
 * from the Pharmacy PWA to a LAN thermal printer (TCP 9100) or OS printer device path.
 *
 * Environment variables:
 *   PRINT_BRIDGE_PORT=19100
 *   PRINTER_HOST=192.168.1.50   (TCP/IP thermal printer)
 *   PRINTER_PORT=9100
 *   PRINTER_DEVICE=/dev/usb/lp0 (or Windows shared printer path)
 */

const PORT = Number(process.env.PRINT_BRIDGE_PORT || 19100);
const PRINTER_HOST = process.env.PRINTER_HOST || '';
const PRINTER_PORT = Number(process.env.PRINTER_PORT || 9100);
const PRINTER_DEVICE = process.env.PRINTER_DEVICE || '';

function sendToTcpPrinter(host, port, buffer) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.write(buffer, () => {
        socket.end();
        resolve();
      });
    });
    socket.setTimeout(5000);
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error(`Printer ${host}:${port} timed out.`));
    });
    socket.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        mode: PRINTER_HOST ? `tcp://${PRINTER_HOST}:${PRINTER_PORT}` : PRINTER_DEVICE || 'dry-run',
      }),
    );
    return;
  }

  if (req.method === 'POST' && req.url === '/print') {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const parsed = JSON.parse(body || '{}');
      if (!parsed.escPosBase64 || typeof parsed.escPosBase64 !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'escPosBase64 is required.' }));
        return;
      }
      const raw = Buffer.from(parsed.escPosBase64, 'base64');
      if (PRINTER_HOST) {
        await sendToTcpPrinter(PRINTER_HOST, PRINTER_PORT, raw);
      } else if (PRINTER_DEVICE) {
        await fs.writeFile(PRINTER_DEVICE, raw);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          printed: true,
          bytes: raw.length,
          target: PRINTER_HOST ? `tcp://${PRINTER_HOST}:${PRINTER_PORT}` : PRINTER_DEVICE || 'dry-run',
        }),
      );
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err?.message || 'Print failed.' }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Thermal Print Bridge listening on http://127.0.0.1:${PORT}`);
});
