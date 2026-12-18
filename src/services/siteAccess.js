const encoder = new TextEncoder();
const cookieName = '__Host-sublink-admin';
const lifetime = 12 * 3600;
const signingKey = 'security:downloads:v1';
const sessionKey = digest => 'security:session:' + digest;
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sha = async text => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
const downloadPath = /^\/(?:(?:clash|android|xray|singbox|surge|v2rayn|subconverter)|[bcxsgn]\/[^/]+)$/;

function equal(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

function error(status) {
    return new Response(({ 400: 'Bad request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not found',
        405: 'Method not allowed', 429: 'Too many requests', 503: 'Temporarily unavailable' })[status], {
        status, headers: status === 429 ? { 'Retry-After': '60' } : {}
    });
}

export function protect(response) {
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(response.body, { status: response.status, headers });
}

function sessionCookie(value) {
    return cookieName + '=' + value + '; Path=/; Max-Age=' + (value ? lifetime : 0) + '; HttpOnly; Secure; SameSite=Strict';
}

function sessionId(request) {
    const item = (request.headers.get('Cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith(cookieName + '='));
    const id = item?.slice(cookieName.length + 1);
    return /^[a-f0-9]{64}$/.test(id || '') ? id : null;
}

async function authenticated(env, request) {
    const id = sessionId(request);
    if (!id) return false;
    const record = await env.SUBLINK_KV.get(sessionKey(await sha(id)));
    return equal(record, env.ADMIN_KEY_SHA256);
}

async function login(env, request) {
    const data = await request.json().catch(() => null);
    const key = typeof data?.key === 'string' ? data.key.trim() : '';
    if (key.length !== 64 || !equal(await sha(key), env.ADMIN_KEY_SHA256)) return error(401);
    // Keep the subscription signer independent of both the legacy token and the login session.
    if (!await env.SUBLINK_KV.get(signingKey)) {
        await env.SUBLINK_KV.put(signingKey, await sha('sublink-download-v1:' + key));
    }
    const id = random();
    await env.SUBLINK_KV.put(sessionKey(await sha(id)), env.ADMIN_KEY_SHA256, { expirationTtl: lifetime });
    return new Response(null, { status: 204, headers: { 'Set-Cookie': sessionCookie(id) } });
}

async function signature(env, url) {
    const secret = await env.SUBLINK_KV.get(signingKey);
    if (!secret) throw new Error('Signing unavailable');
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const canonical = url.origin + url.pathname + '?' + url.searchParams.toString();
    return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(canonical)));
}

async function signLinks(env, request, origin) {
    const data = await request.json().catch(() => null);
    if (!Array.isArray(data?.urls) || !data.urls.length || data.urls.length > 10) return error(400);
    const urls = [];
    for (const value of data.urls) {
        if (typeof value !== 'string' || !URL.canParse(value)) return error(400);
        const url = new URL(value);
        if (url.origin !== origin || url.username || url.password || !downloadPath.test(url.pathname) ||
            url.searchParams.has('token') || url.searchParams.has('sig') || url.hash) return error(400);
        url.searchParams.set('sig', await signature(env, url));
        urls.push(url.href);
    }
    return Response.json({ urls });
}

function loginPage(manage, status = 200) {
    const to = manage ? '/manage' : '/';
    return new Response(`<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>管理员登录 · Sublink</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f7fa;color:#162b3e;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;min-height:100dvh;display:grid;place-items:center;padding:18px}
main{width:min(420px,100%);padding:clamp(22px,6vw,36px);background:white;border:1px solid #dbe4ec;border-radius:18px;box-shadow:0 9px 32px #102b4309}
h1{font-size:25px;margin:16px 0 4px}strong{color:#0066a6;font-size:20px}p{margin:0 0 20px;color:#52677b}
input,button{display:block;font:inherit;width:100%;padding:11px 14px;border-radius:9px;border:1px solid #bdcdd9;margin-top:8px}
button{color:white;background:#0069a9;font-weight:600;cursor:pointer;border:0;margin-top:20px}button:disabled{opacity:.65}
#status{color:#b03628;margin:10px 0 0}input:focus-visible,button:focus-visible{outline:3px solid #6dbbeb}
</style></head><body><main><strong>Sublink</strong><h1>管理员登录</h1>
<p>登录后可管理来源和生成订阅。客户端更新订阅无需登录。</p>
<form><label>管理员密钥<input required type="password" autocomplete="current-password" maxlength="128" autofocus></label>
<button>登录</button><p role="alert" id="status"></p></form></main>
<script>
document.querySelector('form').onsubmit=async event=>{
event.preventDefault();
const field=document.querySelector('input'),button=document.querySelector('button'),status=document.getElementById('status');
button.disabled=true;status.textContent='';
try{
const r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:field.value})});
if(r.ok){location.replace('${to}');return}
status.textContent=r.status===429?'尝试次数过多，请一分钟后再试。':r.status===401?'密钥不正确，请重新输入。':'登录暂时不可用。';
}catch{status.textContent='网络异常，请稍后重试。'}finally{field.value='';button.disabled=false}
};
</script></body></html>`, { status, headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    } });
}

export async function dispatch(request, env, serve, feed) {
    const url = new URL(request.url);
    const path = url.pathname;
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n');
    const limiter = path === '/auth/login' ? env.LOGIN_LIMIT : env.REQUEST_LIMIT;
    if (limiter && !(await limiter.limit({ key: ip })).success) return error(429);
    if (feed) return serve(request, false);
    if (path === '/access-token') return error(404);
    if (!env.SUBLINK_KV || !/^[0-9a-f]{64}$/.test(env.ADMIN_KEY_SHA256 || '')) return error(503);
    if (request.method === 'POST') {
        const origin = request.headers.get('Origin');
        if (origin && origin !== url.origin) return error(403);
        if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return error(403);
        if (path.startsWith('/auth/') && !request.headers.get('Content-Type')?.startsWith('application/json')) return error(403);
        if (path === '/auth/login') return login(env, request);
    }
    if (path === '/login' && request.method === 'GET') return loginPage(url.searchParams.get('next') === 'manage');
    const download = request.method === 'GET' && downloadPath.test(path);
    if (download && url.searchParams.has('sig')) {
        const provided = url.searchParams.get('sig');
        if (url.searchParams.getAll('sig').length !== 1 || !/^[a-f0-9]{64}$/.test(provided)) return error(401);
        url.searchParams.delete('sig');
        if (!equal(provided, await signature(env, url))) return error(401);
        return serve(new Request(url, request), false);
    }
    // Old subscriptions remain read-only. Neither the previous cookie nor a download
    // token may open a management session, create short codes or resolve their inputs.
    const legacy = url.searchParams.get('token') || request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (download && equal(legacy, env.ACCESS_TOKEN)) {
        url.searchParams.delete('token');
        return serve(new Request(url, request), true);
    }
    if (path === '/shorten-v2' && request.method !== 'POST') return error(405);
    const browser = request.method === 'GET' && ['/', '/manage'].includes(path);
    if (browser && url.searchParams.has('token')) return Response.redirect(url.origin + path, 303);
    if (!await authenticated(env, request)) {
        if (browser && request.headers.get('Accept')?.includes('text/html')) {
            return Response.redirect(url.origin + '/login' + (path === '/manage' ? '?next=manage' : ''), 303);
        }
        return error(401);
    }
    if (path === '/auth/logout' && request.method === 'POST') {
        await env.SUBLINK_KV.delete(sessionKey(await sha(sessionId(request))));
        const headers = new Headers({ 'Set-Cookie': sessionCookie('') });
        headers.append('Set-Cookie', 'sub_manager=; Path=/manage; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
        headers.append('Set-Cookie', 'sublink_auth=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
        return new Response(null, { status: 204, headers });
    }
    if (path === '/auth/sign' && request.method === 'POST') return signLinks(env, request, url.origin);
    return serve(request, false);
}
