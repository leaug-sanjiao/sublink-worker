import { InvalidConfigError, ServiceError } from './errors.js';
import qrcode from 'qrcode-generator';

const keyPattern = /^[0-9a-f]{64}$/;
const formats = ['clash', 'android', 'windows', 'nodes'];
const roles = ['', 'smart', 'relay', 'novix', 'webshare', 'other'];
const deny = () => { throw new ServiceError('订阅不存在或已停用', 404); };
const randomKey = () => crypto.randomUUID().replace(/-/g, '');
const aiOnly = (library, ids) => library.sources.some(s => ids.includes(s.id) && s.role === 'ai-only');
const feedPath = (id, user, format) => '/feed/' + id + '/' + user.id + '/' + format;
const available = (library, user, format) => formats.includes(format) && (format !== 'nodes' || !aiOnly(library, user.sources));

export function isFeedRequest(request) {
    const url = new URL(request.url);
    return request.method === 'GET' && !url.search && !url.href.includes('?')
        && /^\/feed\/[a-f0-9]{64}\/[a-f0-9]{32}\/(clash|android|windows|nodes)$/.test(url.pathname);
}

async function digest(key) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function label(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 64 || /[\r\n]/.test(name)) throw new InvalidConfigError('请填写 1 至 64 字的名称。');
    return name;
}

function sourceInput(input, origin) {
    if (typeof input !== 'string' || !input.trim() || input.length > 64000) throw new InvalidConfigError('请检查来源内容，单个来源最多 64000 字符。');
    return [...new Set(input.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
        if (/^(vless|vmess|ss|trojan|hy2|hysteria2|tuic|anytls):\/\//i.test(line)) return line;
        let url;
        try { url = new URL(line); } catch { throw new InvalidConfigError('每行填写一条节点或 HTTPS 订阅地址。'); }
        if (url.origin === origin) {
            if (!/^\/[cxngb]\/[\w.-]+$/.test(url.pathname)) throw new InvalidConfigError('本站来源请使用原订阅短链，不能嵌套用户更新链接。');
            return url.origin + url.pathname;
        }
        if (url.protocol !== 'https:' || url.username || url.password || /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|\[)/i.test(url.hostname)) {
            throw new InvalidConfigError('外部来源请使用公开的 HTTPS 订阅地址。');
        }
        return line;
    }))].join('\n');
}

function userPlan(data, library, existing) {
    const ids = [...new Set(Array.isArray(data.sources) ? data.sources : [])];
    if (!ids.length || ids.some(id => !library.sources.some(s => s.id === id))) throw new InvalidConfigError('请选择有效来源。');
    const user = { id: existing?.id || randomKey(), name: label(data.name), sources: ids, enabled: data.enabled !== false };
    for (const field of ['main_exit', 'ai_exit', 'google_exit', 'gemini_exit']) {
        const value = data[field] || '';
        if (!roles.includes(value)) throw new InvalidConfigError('出口选项无效。');
        user[field] = value;
    }
    if (aiOnly(library, ids)) {
        if (ids.length !== 1) throw new InvalidConfigError('AI 双选择来源必须单独使用。');
        user.main_exit = 'relay';
        user.google_exit = '';
        user.ai_exit ||= 'relay';
        user.gemini_exit ||= 'webshare';
    }
    return user;
}

// The stored user ID is part of the download credential. Never expose it in lists.
const managementId = user => digest('manage-user:' + user.id);
const canShare = (library, user, format) => user.enabled && available(library, user, format)
    && (format === 'clash' || user.mobile !== 'unsupported');

async function publicView(library) {
    return {
        revision: library.revision,
        sources: library.sources.map(({ id, name, role, input }) => ({ id, name, role, lines: input.split('\n').length })),
        users: await Promise.all(library.users.map(async user => ({
            id: await managementId(user), name: user.name, sources: user.sources,
            enabled: user.enabled, mobile: user.mobile, main_exit: user.main_exit,
            ai_exit: user.ai_exit, google_exit: user.google_exit, gemini_exit: user.gemini_exit,
            formats: formats.filter(format => canShare(library, user, format))
        })))
    };
}

async function load(kv, id) {
    if (!kv) throw new ServiceError('站点未配置存储。', 503);
    const data = await kv.get('library:' + id);
    return data ? JSON.parse(data) : null;
}

export function mountLibrary(app, kv, render) {
    app.post('/manage/api', async c => {
        c.header('Cache-Control', 'no-store');
        try {
            const req = c.req.raw;
            const origin = new URL(req.url).origin;
            if (req.headers.get('Origin') && req.headers.get('Origin') !== origin) return c.text('Forbidden', 403);
            if (req.headers.get('X-Library') !== '1') return c.text('Forbidden', 403);
            const data = await c.req.json();
            const cookie = req.headers.get('Cookie')?.match(/(?:^|;\s*)sub_manager=([0-9a-f]{64})(?:;|$)/)?.[1];
            const create = data.action === 'create';
            const key = create ? randomKey() + randomKey() : data.action === 'open' ? data.key : cookie;
            if (!keyPattern.test(key || '')) return c.json({ locked: true }, 401);
            const id = await digest(key);
            let library = await load(kv, id);
            if (create) {
                if (cookie || library) throw new ServiceError('已有来源库，请先退出再新建。', 409);
                library = { sources: [], users: [], revision: randomKey() };
                await kv.put('library:' + id, JSON.stringify(library));
            }
            if (!library) throw new ServiceError('找不到来源库，请检查管理密钥或稍后重试。', 404);
            const userById = async () => {
                const ids = await Promise.all(library.users.map(managementId));
                return library.users[ids.indexOf(data.id)];
            };
            if (data.action === 'qr' || data.action === 'link') {
                const user = await userById();
                if (!user || !canShare(library, user, data.format)) deny();
                if (data.revision !== library.revision) throw new ServiceError('订阅已更新，请刷新后重试。', 409);
                const path = feedPath(id, user, data.format);
                if (data.action === 'link') return c.json({ path });
                const qr = qrcode(0, 'M');
                qr.addData(origin + path);
                qr.make();
                return c.json({ image: qr.createDataURL(8, 32) });
            }
            if (create || data.action === 'open' || data.action === 'logout') {
                const logout = data.action === 'logout';
                c.header('Set-Cookie', 'sub_manager=' + (logout ? '' : key) + '; HttpOnly; SameSite=Strict; Path=/manage; Max-Age=' +
                    (logout ? 0 : 2592000) + (origin.startsWith('https:') ? '; Secure' : ''));
                if (logout) return c.json({ locked: true });
            }
            if (['source', 'user', 'preview', 'rotate'].includes(data.action)) {
                if (library.revision !== data.revision) throw new ServiceError('内容已更新，请刷新后再保存。', 409);
                const source = data.action === 'source';
                const list = source ? library.sources : library.users;
                const existing = !data.id ? null : source ? list.find(item => item.id === data.id) : await userById();
                if (data.id && !existing) throw new InvalidConfigError('记录不存在。');
                if (!existing && list.length >= 100) throw new InvalidConfigError('当前来源库已满。');
                if (data.action === 'rotate' && !existing) throw new InvalidConfigError('请选择要重置的用户。');
                const value = data.action === 'rotate' ? { ...existing, id: randomKey() } : source ? {
                    id: existing?.id || randomKey(), name: label(data.name),
                    input: existing && !data.input?.trim() ? existing.input : sourceInput(data.input, origin),
                    role: roles.includes(data.role) || data.role === 'ai-only' ? data.role : ''
                } : userPlan(data, library, existing);
                if (list.some(i => i !== existing && i.name === value.name)) throw new InvalidConfigError('名称重复，请换一个名称。');
                if (existing) list[list.indexOf(existing)] = value;
                else list.push(value);
                if (data.action === 'preview') return c.json(await render(c, library, value, 'preview'));
                if (source && (data.input?.trim() || existing?.role !== value.role)) {
                    const affected = library.users.filter(u => u.enabled && u.sources.includes(value.id));
                    if (!affected.length) await render(c, library, { sources: [value.id] }, 'preview');
                    for (const user of affected) {
                        const report = await render(c, library, user, 'preview');
                        user.mobile = report.mobile;
                    }
                }
                if (data.action === 'user' && value.enabled) value.mobile = (await render(c, library, value, 'preview')).mobile;
                const current = await load(kv, id);
                if (current?.revision !== library.revision) throw new ServiceError('内容已更新，请刷新后再保存。', 409);
                library.revision = randomKey();
                await kv.put('library:' + id, JSON.stringify(library));
            }
            return c.json({ ...await publicView(library), ...(create ? { recovery: key } : {}) });
        } catch (error) {
            return c.json({ error: error instanceof ServiceError ? error.message : '来源读取或保存失败，请稍后重试。' }, error instanceof ServiceError ? error.status : 400);
        }
    });

    app.get('/feed/:id/:user/:format', async c => {
        c.header('Cache-Control', 'private, no-store');
        c.header('Referrer-Policy', 'no-referrer');
        try {
            if (!isFeedRequest(c.req.raw)) deny();
            const library = await load(kv, c.req.param('id'));
            const user = library?.users.find(item => item.id === c.req.param('user') && item.enabled);
            if (!user || !available(library, user, c.req.param('format'))) deny();
            return await render(c, library, user, c.req.param('format'));
        } catch (error) {
            if (error instanceof ServiceError && error.status === 404) return c.text('Not found', 404);
            return c.text('Subscription unavailable. Keep the previous configuration and retry later.', 503);
        }
    });
}
