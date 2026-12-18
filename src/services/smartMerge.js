import { convertYamlProxyToObject } from '../parsers/convertYamlProxyToObject.js';
import { accountKey, parseNodes } from './nodeCombinations.js';
import { InvalidConfigError } from './errors.js';
import { googleAIRules } from './googleAI.js';

const exits = {
    smart: '智能分流',
    relay: '中转原出口',
    novix: '诺联固定出口',
    webshare: 'Webshare固定出口',
    other: '其他线路'
};

// Only explicit, trusted inputs can join a managed exit. Remote feeds may reuse any name.
function exitOf(node) {
    if (node.type !== 'vless' || !node.tls?.reality?.enabled) return 'other';
    if (/^DMIT-AI(?:-IPv[46])?$/.test(node.tag)) return 'smart';
    if (/^DMIT-Direct(?:-IPv[46])?$/.test(node.tag)) return 'relay';
    const name = node.tag.replace(/^(?:VMISS|诺联中转|DMIT) · /, '').replace(/ · IPv[46]$/, '');
    if (name === '诺联分流') return 'smart';
    return Object.keys(exits).find(key => exits[key] === name) || 'other';
}

// Only send known relay labels in the summary, never arbitrary subscription text.
function relayLabel(tag) {
    return tag.match(/^(VMISS|诺联中转|DMIT) · /)?.[1]
        || tag.match(/^DMIT-(?:AI|Direct)(?:-IPv[46])?$/)?.[0];
}

async function readSources(input, defaults, origin, services, ua, sources) {
    const records = new Map();
    let duplicates = 0;
    let userinfo;
    let assignedRole;
    const googleRules = new Set();
    function add(node, trusted) {
        if (!node?.server || !Number.isInteger(node.server_port) || node.server_port < 1 || node.server_port > 65535
            || node.detour || (node.type === 'vless' && !node.uuid)) {
            throw new InvalidConfigError('请使用独立节点，已串联的节点不能再次合并。');
        }
        if (/^(localhost\.?|127\..*|::1|0\.0\.0\.0)$/i.test(node.server)) {
            throw new InvalidConfigError('节点地址指向本机。请粘贴本站已有的 Clash 订阅短链，或将节点的 localhost 改为中转服务器公网地址，保留端口和其他参数。');
        }
        const key = accountKey(node);
        const role = assignedRole || (trusted ? exitOf(node) : 'other');
        const previous = records.get(key);
        if (previous) {
            duplicates++;
            if (previous.role !== 'other' && role !== 'other' && previous.role !== role) {
                throw new InvalidConfigError('同一节点被标为不同出口，请核对来源。');
            }
            if (role === 'other') return;
            if (previous.role !== 'other') {
                // The full template has the relay name even when the default feed only names the exit.
                if (relayLabel(node.tag) && !relayLabel(previous.node.tag)) previous.node.tag = node.tag;
                if (node.support_x25519mlkem768) previous.node.support_x25519mlkem768 = true;
                return;
            }
        }
        if (role !== 'other' && node.tag.startsWith('DMIT-')) {
            node.support_x25519mlkem768 ??= true;
        }
        if (role === 'webshare') node.udp = false;
        records.set(key, { node, role });
    }

    async function parse(source, trusted, lineNumber) {
        let result;
        try {
            result = await parseNodes(source, '', ua);
        } catch {
            throw new InvalidConfigError(lineNumber
                ? '第 ' + lineNumber + ' 行无法读取独立节点，请检查链接、订阅有效期和链式设置。'
                : '站点中转出口无法读取，请检查默认订阅。');
        }
        userinfo ||= result.subscriptionUserinfo;
        for (const node of result.nodes) add(node, trusted);
    }

    if (defaults) await parse(defaults, true);
    async function readLine(line, index, depth = 0) {
        let url;
        try { url = new URL(line); } catch { /* Individual proxy links can have non-URL syntax. */ }
        if (url?.origin !== origin) {
            await parse(line, line.startsWith('vless://'), index + 1);
            return;
        }

        // Read the template as well as config: a fusion short link may store just one seed URI.
        const code = url.pathname.match(/^\/[cxngb]\/([\w.-]+)$/)?.[1];
        const invalid = () => new InvalidConfigError('第 ' + (index + 1) + ' 行需要有效的本站 Clash 原始订阅或融合模板短链。');
        if (!code || depth > 1) throw invalid();
        const stored = await services.shortLinks?.resolveShortCode(code);
        if (!stored) throw new InvalidConfigError('第 ' + (index + 1) + ' 行的本站短链已失效或不存在，请更换来源。');
        const params = new URLSearchParams(stored);
        const id = params.get('configId');
        const source = params.get('config') || '';
        if (params.get('chain') === 'true' || params.get('fixedNodes') || params.get('landingNodes')) throw invalid();
        if (params.get('server_exits') === 'true') {
            const fixed = await services.defaultExits();
            await parse(fixed, true, index + 1);
        } else if (!id && !source.trim()) throw invalid();
        if (id) {
            const config = id.startsWith('clash_') && await services.configStorage?.getConfigById(id);
            if (!config?.proxies?.length || Object.keys(config['proxy-providers'] || {}).length) throw invalid();
            for (const proxy of config.proxies) add(convertYamlProxyToObject(proxy), true);
            for (const rule of config.rules || []) {
                if (/^DOMAIN(?:-SUFFIX)?,[\w.-]+,Google AI 出口$/.test(rule)) googleRules.add(rule);
            }
        }
        for (const item of source.split(/\r?\n/).map(value => value.trim()).filter(Boolean)) {
            await readLine(item, index, depth + 1);
        }
    }
    for (const source of sources || [{ input }]) {
        assignedRole = source.role === 'ai-only' ? '' : source.role || '';
        const lines = source.input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        for (const [index, line] of lines.entries()) await readLine(line, index);
    }
    if (!records.size) throw new InvalidConfigError('请添加订阅或启用站点中转出口。');
    return { records, duplicates, userinfo, googleRules };
}

export async function buildSmartClash(builder, c, services, sources, plan) {
    const aiOnly = sources?.some(s => s.role === 'ai-only');
    if (aiOnly && sources.length !== 1) throw new InvalidConfigError('AI 双选择来源必须单独使用。');
    const { records, duplicates, userinfo, googleRules } = await readSources(
        builder.inputString, c.get('serverExitsInput'), new URL(c.req.url).origin, services, builder.userAgent, sources
    );
    builder.subscriptionUserinfo = userinfo;
    const members = new Map(Object.keys(exits).map(key => [key, []]));
    const relays = {};
    for (const { node, role } of records.values()) {
        const proxy = builder.convertProxy(node);
        if (!proxy) throw new InvalidConfigError('存在无法转换的 Clash 节点。');
        proxy.name = '线路 · ' + node.tag;
        const count = builder.getProxies().length;
        builder.addProxyToConfig(proxy);
        if (builder.getProxies().length === count) throw new InvalidConfigError('节点转换后发生冲突，请检查来源。');
        members.get(role).push(proxy.name);
        const label = role !== 'other' && relayLabel(node.tag);
        if (label) (relays[role] ??= []).push(label);
    }

    const choices = [];
    const groups = [];
    const counts = {};
    for (const [key, lines] of members) {
        if (!lines.length) continue;
        const name = exits[key];
        counts[key] = lines.length;
        choices.push(name);
        const selector = { name, type: 'select', proxies: [...lines] };
        groups.push(selector);
        if (lines.length > 1 && key !== 'other') {
            const auto = name + ' · 自动';
            groups.push({ name: auto, type: 'url-test', proxies: lines, url: 'https://www.gstatic.com/generate_204', interval: 300 });
            if (!plan && c.req.query('relay_mode') === 'manual') selector.proxies.push(auto);
            else selector.proxies.unshift(auto);
        }
    }

    if (aiOnly && (choices.length !== 3 || !counts.relay || !counts.novix || !counts.webshare)) {
        throw new InvalidConfigError('AI 双选择来源需要中转原出口、诺联固定出口和 Webshare固定出口三类自建节点。');
    }
    const selected = param => {
        const key = plan ? plan[param] : c.req.query(param);
        if (!key) return null;
        if (!Object.hasOwn(counts, key)) throw new InvalidConfigError('所选出口缺少对应中转。当前可选出口为' + choices.join('、') + '。');
        return exits[key];
    };
    const main = builder.t('outboundNames.Node Select');
    const ai = builder.t('outboundNames.AI Services');
    const gemini = selected('gemini_exit') || (aiOnly && exits.webshare);
    if (gemini || googleRules.size) {
        const destination = gemini || (counts.webshare ? exits.webshare : main);
        const options = aiOnly ? choices : [main, ...choices];
        groups.push({ name: 'Google AI 出口', type: 'select', proxies: [destination, ...options.filter(n => n !== destination)] });
        if (plan && !googleRules.size) {
            for (const rule of googleAIRules) googleRules.add(rule);
        } else {
            for (const host of ['gemini.google.com', 'aistudio.google.com', 'generativelanguage.googleapis.com',
                'geminiweb-pa.clients6.google.com', 'robinfrontend-pa.googleapis.com', 'ai.google.dev']) {
                googleRules.add('DOMAIN-SUFFIX,' + host + ',Google AI 出口');
            }
        }
    }
    const preferences = new Map([
        [main, aiOnly ? exits.relay : selected('main_exit')],
        [ai, selected('ai_exit') || (aiOnly && exits.relay)],
        [builder.t('outboundNames.Google'), aiOnly ? null : selected('google_exit')],
        [builder.t('outboundNames.Ad Block'), 'REJECT']
    ]);
    builder.addSelectors();
    const selectors = builder.config['proxy-groups'];
    const names = [...selectors, ...groups, ...builder.getProxies()].map(item => item.name);
    if (new Set(names).size !== names.length) throw new InvalidConfigError('分组重名，请修改自定义规则名称。');
    for (const group of selectors) {
        const first = preferences.get(group.name) || (group.proxies[0] === 'DIRECT' ? 'DIRECT' : null);
        const options = aiOnly
            ? (group.name === ai ? choices : [first || main])
            : [...(group.name === main ? [] : [main]), ...choices, 'DIRECT', 'REJECT'];
        group.proxies = first ? [first, ...options.filter(item => item !== first)] : options;
    }
    selectors.splice(1, 0, ...groups);
    c.header('X-Smart-Merge', encodeURIComponent(JSON.stringify({ counts, duplicates, relays })));
    return [...googleRules];
}
