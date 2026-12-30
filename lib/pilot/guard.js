'use strict';

const http = require('node:http');
const net = require('node:net');
const { lookup } = require('node:dns/promises');

const blocked = new net.BlockList();
for (const [address, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, bits, 'ipv4');
// ::/96 covers loopback, unspecified and IPv4-compatible; 64:ff9b and 2002 wrap IPv4 addresses.
for (const [address, bits] of [['::', 96], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) {
    blocked.addSubnet(address, bits, 'ipv6');
}

// BlockList checks IPv4-mapped IPv6 (::ffff:a.b.c.d) against the IPv4 rules.
const isPrivate = (ip) => blocked.check(ip, net.isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** The public address to connect to for a host, or null when it is private or unknown. */
async function publicAddress(hostname) {
    const host = hostname.replace(/^\[|\]$/g, '');
    const list = net.isIP(host)
        ? [host]
        : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    return list.length && !list.some(isPrivate) ? list[0] : null;
}

/** A plain sentence when an address must not be opened, else null. Private networks only matter in production. */
async function blockReason(address, production) {
    let url;
    try { url = new URL(address); } catch { return 'That is not a web address.'; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'I only open http and https pages.';
    if (!production) return null;
    return (await publicAddress(url.hostname)) ? null : `${url.hostname} is private or unknown, so I will not open it.`;
}

/**
 * A forward proxy that the local browser is pointed at in production. Every request, redirect and
 * socket goes through it, and it connects to the exact address it checked, so DNS rebinding cannot slip past.
 */
async function startGuardProxy() {
    const sockets = new Set();
    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url);
            const ip = await publicAddress(url.hostname);
            if (url.protocol !== 'http:' || !ip) return res.writeHead(403).end('Blocked');
            const upstream = http.request({
                host: ip, port: url.port || 80, path: url.pathname + url.search, method: req.method,
                headers: { ...req.headers, host: url.host },
            }, (answer) => {
                res.writeHead(answer.statusCode, answer.headers);
                answer.pipe(res);
            });
            upstream.on('error', () => res.destroy());
            req.pipe(upstream);
        } catch {
            res.writeHead(400).end();
        }
    });
    server.on('connect', async (req, client, head) => {
        client.on('error', () => {});
        const at = req.url.lastIndexOf(':');
        const ip = await publicAddress(req.url.slice(0, at));
        if (!ip) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        const upstream = net.connect(Number(req.url.slice(at + 1)), ip, () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            upstream.write(head);
            client.pipe(upstream).pipe(client);
        });
        sockets.add(upstream).add(client);
        upstream.on('error', () => client.destroy());
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    server.unref();
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close() {
            for (const s of sockets) s.destroy();
            server.closeAllConnections();
            server.close();
        },
    };
}

module.exports = { blockReason, isPrivate, startGuardProxy };
