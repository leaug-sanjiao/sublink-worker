import { convertYamlProxyToObject } from '../parsers/convertYamlProxyToObject.js';
import { encodeBase64 } from '../utils.js';
import { InvalidConfigError } from '../services/errors.js';
import { generateV2rayNSubscription } from './v2rayNSubscription.js';

export function vlessUri(p) {
    const params = new URLSearchParams({ encryption: p.encryption || 'none', type: p.network || 'tcp' });
    if (p.flow) params.set('flow', p.flow);
    if (p.tls) {
        const reality = p['reality-opts'];
        params.set('security', reality ? 'reality' : 'tls');
        if (p.servername) params.set('sni', p.servername);
        if (p['client-fingerprint']) params.set('fp', p['client-fingerprint']);
        if (p['skip-cert-verify']) params.set('allowInsecure', '1');
        if (p.alpn?.length) params.set('alpn', p.alpn.join(','));
        if (reality) {
            params.set('pbk', reality['public-key']);
            params.set('sid', reality['short-id'] || '');
            if (reality['support-x25519mlkem768']) params.set('support-x25519mlkem768', 'true');
        }
    }
    if (p.network === 'ws') {
        params.set('path', p['ws-opts']?.path || '/');
        if (p['ws-opts']?.headers?.Host) params.set('host', p['ws-opts'].headers.Host);
    }
    if (p.network === 'grpc') params.set('serviceName', p['grpc-opts']?.['grpc-service-name'] || '');
    const host = p.server.includes(':') ? '[' + p.server + ']' : p.server;
    return 'vless://' + p.uuid + '@' + host + ':' + p.port + '?' + params + '#' + encodeURIComponent(p.name);
}

function outbound(p, tag) {
    const reality = p['reality-opts'];
    return {
        tag, protocol: 'vless',
        settings: { vnext: [{ address: p.server, port: p.port, users: [
            { id: p.uuid, encryption: 'none', flow: p.flow || '' }
        ] }] },
        streamSettings: { network: 'tcp', security: 'reality', realitySettings: {
            serverName: p.servername, publicKey: reality['public-key'], shortId: reality['short-id'] || '',
            fingerprint: p['client-fingerprint'] || 'chrome'
        } }
    };
}

function xrayProfiles(config, nodes, aiOnly) {
    const groups = new Map(config['proxy-groups'].map(g => [g.name, g.proxies]));
    const resolve = name => {
        const seen = new Set();
        while (groups.has(name) && !seen.has(name)) {
            seen.add(name);
            name = groups.get(name)?.[0];
        }
        return nodes.find(n => n.name === name);
    };
    const service = key => config.rules.find(r => r.startsWith('RULE-SET,' + key + ','))?.split(',')[2];
    const googleDomains = config.rules.filter(r => r.endsWith(',Google AI 出口')).map(r => {
        const [type, host] = r.split(',');
        return (type === 'DOMAIN' ? 'full:' : 'domain:') + host;
    });
    const primary = resolve(config['proxy-groups'][0].name) || nodes[0];
    // Both clients import independent profiles. Prefer IPv4 for the initial connection.
    const ordered = [...nodes].sort((a, b) => Number(a.server.includes(':')) - Number(b.server.includes(':')));
    const preferred = p => ordered.find(n => n.uuid === p?.uuid);
    const first = preferred(primary);
    if (first) ordered.unshift(...ordered.splice(ordered.indexOf(first), 1));
    const variants = aiOnly
        ? groups.get(service('category-ai-!cn')).flatMap(ai => groups.get('Google AI 出口').map(google => ({
            node: first, aiNode: preferred(resolve(ai)), googleAI: preferred(resolve(google)),
            remarks: 'AI · ' + ai + ' / Google AI · ' + google
        })))
        : ordered.map(node => ({ node, remarks: node.name, googleAI: resolve('Google AI 出口') }));
    return variants.map(({ node, remarks, aiNode, googleAI }) => {
        const rules = [];
        const outbounds = [outbound(node, 'proxy')];
        const target = p => {
            if (!p || p === node) return 'proxy';
            const tag = 'exit-' + nodes.indexOf(p);
            if (!outbounds.some(o => o.tag === tag)) outbounds.push(outbound(p, tag));
            return tag;
        };
        if (service('category-ads-all') && groups.get(service('category-ads-all'))?.[0] === 'REJECT') {
            rules.push({ type: 'field', domain: ['geosite:category-ads-all'], outboundTag: 'block' });
        }
        if (googleDomains.length) {
            const follow = groups.get('Google AI 出口')?.[0] === config['proxy-groups'][0].name;
            const sameRelay = googleAI?.uuid === node.uuid;
            rules.push({ type: 'field', domain: googleDomains, outboundTag: follow || sameRelay ? 'proxy' : target(googleAI) });
        }
        for (const rule of config.rules) {
            const [kind, key, group] = rule.split(',');
            if (kind !== 'RULE-SET' || key === 'category-ads-all') continue;
            if (aiNode && key === 'category-ai-!cn') {
                rules.push({ type: 'field', domain: ['geosite:' + key], outboundTag: target(aiNode) });
                continue;
            }
            const choice = groups.get(group)?.[0];
            const selected = resolve(group);
            const tag = choice === 'DIRECT' ? 'direct' : choice === 'REJECT' ? 'block'
                : choice === config['proxy-groups'][0].name || selected?.uuid === node.uuid ? 'proxy' : target(selected);
            if (tag === 'proxy' && !['category-ai-!cn', 'google', 'youtube'].includes(key)) continue;
            const match = key.endsWith('-ip') ? { ip: ['geoip:' + key.slice(0, -3)] } : { domain: ['geosite:' + key] };
            rules.push({ type: 'field', ...match, outboundTag: tag });
        }
        outbounds.push({ tag: 'direct', protocol: 'freedom' }, { tag: 'block', protocol: 'blackhole' });
        return {
            remarks, log: { loglevel: 'warning' },
            inbounds: [{ tag: 'socks', listen: '127.0.0.1', port: 10808, protocol: 'socks',
                settings: { auth: 'noauth', udp: true }, sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] } }],
            outbounds, routing: { domainStrategy: 'AsIs', rules }
        };
    });
}

export function mobileOutput(config, format, aiOnly = false) {
    const nodes = config.proxies || [];
    if (!nodes.length || nodes.some(n => n['dialer-proxy'] || !n.server || /^(localhost|127\..*|::1)$/i.test(n.server))) {
        throw new InvalidConfigError('手机订阅需要可独立连接的公网节点，请检查地址和链式配置。');
    }
    const vless = nodes.every(n => n.type === 'vless' && n.uuid && ['tcp', 'ws', 'grpc'].includes(n.network || 'tcp'));
    if (['android', 'windows'].includes(format) && vless && nodes.every(n => (n.network || 'tcp') === 'tcp' && n['reality-opts']?.['public-key'] && !n.encryption)) {
        const profiles = xrayProfiles(config, nodes, aiOnly);
        return { body: JSON.stringify(profiles), mode: 'routing', count: profiles.length };
    }
    if (aiOnly && format !== 'nodes') throw new InvalidConfigError('AI 双选择需要 VLESS TCP REALITY 节点。');
    if (vless && format !== 'native') {
        return { body: encodeBase64(nodes.map(vlessUri).join('\n')), mode: 'nodes', count: nodes.length };
    }
    const converted = nodes.map(convertYamlProxyToObject).filter(Boolean);
    const result = generateV2rayNSubscription({ nodes: converted, fronts: converted, chain: false });
    const count = converted.length - result.excludedFrontCount;
    if (!count) throw new InvalidConfigError('没有兼容的手机节点，请检查来源协议。');
    return { body: result.content, mode: 'nodes', count };
}
