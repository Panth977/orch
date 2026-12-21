// HTTPS for the page (owner feedback): a browser gives the microphone only to a secure page, and the owner opens
// orch on the tailnet address (http://100.x.y.z:4790), which is not one. The engine also serves the same
// page on https (cfg.httpsPort) with its own certificate, made here with openssl for every address of this
// Mac (tailnet, LAN, localhost, host names). The browser warns once ("not private": press Advanced, then
// Proceed); after that the page is secure enough for the mic. To skip the warning, trust
// state/tls/cert.pem on that device (served at /tls/cert.pem).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every name and address this Mac answers to, sorted, so a new address makes a new certificate.
export function altNames(extra = []) {
  const ips = new Set(['127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) for (const n of list ?? []) if (n.family === 'IPv4') ips.add(n.address);
  const dns = new Set(['localhost', os.hostname(), ...extra].filter(Boolean).map((d) => d.replace(/\.$/, '')));
  return [...[...dns].sort().map((d) => `DNS:${d}`), ...[...ips].sort().map((i) => `IP:${i}`)];
}

// The tailnet name (<host>.<tailnet>.ts.net), when Tailscale is there.
function tailnetName() {
  for (const bin of ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']) {
    if (!fs.existsSync(bin)) continue;
    try { return JSON.parse(execFileSync(bin, ['status', '--json'], { timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] })).Self?.DNSName ?? null; } catch { return null; }
  }
  return null;
}

// { key, cert, names } for https.createServer; made again when this Mac's addresses change.
export function ensureCert(dir, { openssl = 'openssl', names = altNames([tailnetName()].filter(Boolean)) } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const seen = path.join(dir, 'names.txt');
  const want = names.join(',');
  const have = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : '';
  // A new address must be in the certificate, but a gone one (a Wi-Fi left) is no reason to warn the owner again.
  const covered = have && names.every((n) => have.split(',').includes(n));
  if (!covered || !fs.existsSync(key) || !fs.existsSync(cert)) {
    const all = [...new Set([...(have ? have.split(',') : []), ...names])].join(',');
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '825',
      '-keyout', key, '-out', cert, '-subj', '/CN=orch (the product release engine)',
      '-addext', `subjectAltName=${all}`, '-addext', 'extendedKeyUsage=serverAuth', '-addext', 'basicConstraints=critical,CA:FALSE'], { stdio: 'ignore' });
    fs.chmodSync(key, 0o600);
    fs.writeFileSync(seen, all);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert), names: fs.readFileSync(seen, 'utf8').split(',') };
}
