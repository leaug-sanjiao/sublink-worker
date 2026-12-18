function manageSubscriptions() {
    const el = id => document.getElementById(id);
    const node = (tag, text, cls) => {
        const n = document.createElement(tag);
        if (text != null) n.textContent = text;
        if (cls) n.className = cls;
        return n;
    };
    const roles = { smart: '智能分流', relay: '中转原出口', novix: '诺联固定出口', webshare: 'Webshare 固定出口', other: '其他线路' };
    const fields = { main_exit: '主出口', ai_exit: 'AI 出口', google_exit: 'Google 出口', gemini_exit: 'Google AI 出口' };
    const options = (select, first) => {
        for (const [value, name] of Object.entries({ '': first, ...roles })) select.add(new Option(name, value));
    };
    options(el('role'), '根据自建节点识别');
    el('role').add(new Option('仅 AI 和 Google AI 可切换（独立使用）', 'ai-only'));
    for (const [id, name] of Object.entries(fields)) {
        const label = node('label', name);
        const select = node('select');
        select.id = id;
        options(select, id === 'main_exit' ? '优先智能分流' : id === 'gemini_exit' ? '沿用来源策略' : '跟随主出口');
        label.append(select);
        el('fields').append(label);
    }
    let state, currentTab = 'users', editing = '', busy = false;
    const message = (text, error = false) => {
        const box = el('editor').open ? el('editorMessage') : el('message');
        box.textContent = text;
        box.className = error ? 'error' : 'notice';
    };
    const api = async (action, payload = {}) => {
        const res = await fetch('/manage/api', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Library': '1' },
            body: JSON.stringify({ action, revision: state?.revision, ...payload })
        });
        if (res.status === 401 && !res.headers.get('content-type')?.includes('json')) throw new Error('站点登录已失效，请重新登录。');
        const data = await res.json();
        if (data.locked && action === 'load') return data;
        if (!res.ok) throw new Error(data.error || '管理密钥无效，请重新打开来源库。');
        return data;
    };
    async function task(fn) {
        if (busy) return;
        busy = true;
        document.body.setAttribute('aria-busy', 'true');
        message('');
        try { await fn(); } catch (e) { message(e.message, true); }
        finally { busy = false; el('loading').hidden = true; document.body.removeAttribute('aria-busy'); }
    }
    function button(text, fn, cls = 'outline') {
        const b = node('button', text, cls);
        b.type = 'button';
        b.onclick = fn;
        return b;
    }
    function copyLink(item, format) {
        return task(async () => {
            const { path } = await api('link', { id: item.id, format });
            if (!path?.startsWith('/feed/')) throw new Error('请刷新管理页后重试。');
            const text = location.origin + path;
            try {
                await navigator.clipboard.writeText(text);
                message(clients[format] + ' 链接已复制，请只发送给使用者。');
            } catch {
                el('copyText').value = text;
                el('fallback').showModal();
                el('copyText').select();
            }
        });
    }
    const clients = { android: 'v2rayNG', clash: 'Clash', windows: 'v2rayN', nodes: '普通节点' };
    const scanner = el('scanner');
    let qrRequest = 0;
    scanner.onclose = () => {
        qrRequest++;
        el('qrImage').removeAttribute('src');
        el('qrClients').replaceChildren();
    };
    el('qrClose').onclick = () => scanner.close();
    window.addEventListener('pagehide', () => {
        scanner.close();
        el('fallback').close();
        el('copyText').value = '';
    });
    function showScanner(item) {
        const keys = Object.keys(clients).filter(key => item.formats.includes(key));
        const image = el('qrImage');
        const status = el('qrStatus');
        const tabs = el('qrClients');
        async function select(key) {
            const request = ++qrRequest;
            for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.value === key));
            image.hidden = true;
            image.removeAttribute('src');
            status.textContent = '正在生成二维码…';
            try {
                const data = await api('qr', { id: item.id, format: key });
                if (request !== qrRequest || !scanner.open) return;
                image.alt = item.name + ' · ' + clients[key] + ' 订阅二维码';
                image.src = data.image;
                image.hidden = false;
                status.textContent = '请用' + (key === 'nodes' ? '客户端' : ' ' + clients[key] + ' ') + '扫码导入订阅';
            } catch (error) {
                if (request === qrRequest) status.textContent = error.message;
            }
        }
        el('qrTitle').textContent = item.name;
        tabs.replaceChildren(...keys.map(key => {
            const tab = button(clients[key], () => select(key));
            tab.value = key;
            return tab;
        }));
        scanner.showModal();
        select(keys[0]);
    }
    function pickTab(tab) {
        currentTab = tab;
        for (const id of ['users', 'sources']) el(id).setAttribute('aria-pressed', String(id === tab));
        el('add').textContent = tab === 'users' ? '＋ 新建订阅' : '＋ 添加来源';
        el('hint').textContent = tab === 'users' ? '每位用户有独立地址，更新订阅时读取最新来源。' : '一个来源可供多个用户使用。替换前请核对引用它的用户。';
        draw();
    }
    function syncChoices() {
        const inputs = [...el('choices').querySelectorAll('input')];
        const selected = inputs.filter(cb => cb.checked);
        const restricted = selected.some(cb => cb.dataset.role === 'ai-only');
        for (const cb of inputs) cb.disabled = !cb.checked && selected.length > 0 && (restricted || cb.dataset.role === 'ai-only');
        for (const field of Object.keys(fields)) {
            const select = el(field);
            select.disabled = restricted && ['main_exit', 'google_exit'].includes(field);
            for (const option of select.options) {
                option.disabled = restricted && !['relay', 'novix', 'webshare'].includes(option.value);
            }
            if (restricted && (select.disabled || select.selectedOptions[0]?.disabled)) {
                select.value = field === 'gemini_exit' ? 'webshare' : 'relay';
            }
        }
    }
    function openEditor(item) {
        const user = currentTab === 'users';
        if (user && !state.sources.length) { pickTab('sources'); return openEditor(); }
        editing = item?.id || '';
        el('title').textContent = user ? editing ? '编辑用户订阅' : '新建用户订阅' : editing ? '编辑来源' : '添加来源';
        el('nameLabel').textContent = user ? '用户或设备名称' : '来源名称';
        el('name').value = item?.name || '';
        el('name').placeholder = user ? '例如 个人手机' : '例如 DMIT 用户 1';
        el('sourceFields').hidden = user;
        el('userFields').hidden = !user;
        el('preview').hidden = !user;
        el('editorMessage').textContent = '';
        el('role').value = item?.role || '';
        el('input').value = '';
        el('input').placeholder = editing ? '留空保留原内容。填写后会替换整个来源。' : '每行填写一个节点链接、外部 HTTPS 订阅或本站原始短链';
        const affected = state.users.filter(u => u.sources.includes(editing)).map(u => u.name);
        el('affected').textContent = !user && affected.length ? '使用此来源的用户有 ' + affected.join('、') : '';
        el('enabled').checked = item?.enabled !== false;
        for (const field of Object.keys(fields)) el(field).value = item?.[field] || '';
        el('choices').replaceChildren();
        for (const source of state.sources) {
            const l = node('label', null, 'choice');
            const cb = node('input');
            cb.type = 'checkbox';
            cb.value = source.id;
            cb.dataset.role = source.role;
            cb.onchange = syncChoices;
            cb.checked = user && !!item?.sources?.includes(source.id);
            l.append(cb, node('span', source.name + (source.role === 'ai-only' ? '（单独使用）' : '')));
            el('choices').append(l);
        }
        if (user) syncChoices();
        el('editor').showModal();
        el('name').focus();
    }
    function draw() {
        const list = el('list');
        list.replaceChildren();
        el('sourceCount').textContent = state.sources.length;
        el('userCount').textContent = state.users.length;
        const user = currentTab === 'users';
        const rows = state[currentTab];
        if (!rows.length) {
            const empty = node('div', null, 'empty');
            empty.append(node('h2', user ? '还没有用户订阅' : '添加第一个来源'),
                node('p', user ? '勾选来源并设置出口，生成手机和电脑各自的更新地址。' : '可以导入本站已有的 Clash 订阅，也可以粘贴节点或机场订阅。'),
                button(user ? '新建订阅' : '添加来源', () => openEditor(), 'primary'));
            list.append(empty);
        }
        for (const item of rows) {
            const row = node('article'), head = node('div', null, 'line'), title = node('h2', item.name);
            const details = user ? item.sources.map(id => state.sources.find(s => s.id === id)?.name).join(' · ')
                : (item.role === 'ai-only' ? 'AI 双选择' : roles[item.role] || '自动识别') + ' · ' + item.lines + ' 条输入 · ' + state.users.filter(u => u.sources.includes(item.id)).length + ' 个用户';
            if (user) title.append(node('span', item.enabled ? '启用中' : '已停用', item.enabled ? 'on' : 'off'));
            head.append(title, button('编辑', () => openEditor(item)));
            row.append(head, node('p', details));
            if (user) {
                const policy = node('div', null, 'policy');
                for (const [field, title] of Object.entries(fields)) {
                    const value = item[field];
                    policy.append(node('span', title + ' · ' + (roles[value] || (field === 'main_exit' ? '自动' : field === 'gemini_exit' ? '沿用来源' : '跟随主出口'))));
                }
                row.append(policy);
                const links = node('div', null, 'links');
                if (item.enabled) {
                    links.append(button('扫码订阅', () => showScanner(item), 'primary'));
                    for (const key of item.formats) {
                        links.append(button('复制 ' + clients[key], () => copyLink(item, key), 'soft'));
                    }
                    if (item.mobile !== 'routing') row.append(node('p', item.mobile === 'nodes' ? '此组合在手机端仅提供节点列表。' : '此组合暂不支持手机输出。'));
                }
                links.append(button('重置链接', () => {
                    if (!confirm('确定重置「' + item.name + '」的全部订阅地址？旧地址在同步后失效，所有设备需要换用新地址。已下载的节点不会撤销。')) return;
                    task(async () => {
                        update(await api('rotate', { id: item.id }));
                        message('已更换此用户的订阅密钥。请重新复制链接，边缘节点同步需要一些时间。');
                    });
                }));
                row.append(links);
            }
            list.append(row);
        }
    }
    function update(data) {
        state = data;
        el('loading').hidden = true;
        el('entry').hidden = !data.locked;
        el('workspace').hidden = !!data.locked;
        el('logout').hidden = !!data.locked;
        el('key').value = '';
        if (data.locked) return;
        if (data.recovery) {
            el('copyText').value = data.recovery;
            delete data.recovery;
            el('copyTitle').textContent = '保存你的管理密钥';
            el('copyHint').textContent = '仅在创建时显示一次。换浏览器或登录过期后，用它重新打开来源库。不要把它发给订阅用户。';
            el('fallback').showModal();
            el('copyText').select();
        }
        pickTab(data.sources.length ? currentTab : 'sources');
    }
    function formData() {
        const value = { id: editing, name: el('name').value };
        if (currentTab === 'users') {
            value.sources = [...el('choices').querySelectorAll('input:checked')].map(c => c.value);
            value.enabled = el('enabled').checked;
            for (const field of Object.keys(fields)) value[field] = el(field).value;
        } else {
            value.input = el('input').value;
            value.role = el('role').value;
        }
        return value;
    }
    function closeEdit() { el('input').value = ''; el('editor').close(); }
    el('editor').addEventListener('cancel', e => { if (busy) e.preventDefault(); });
    el('editor').addEventListener('close', () => { el('input').value = ''; });
    el('cancel').onclick = closeEdit;
    el('fallback').addEventListener('close', () => {
        el('copyText').value = '';
        el('copyTitle').textContent = '复制链接';
        el('copyHint').textContent = '请复制下方内容并妥善保管。';
    });
    el('copied').onclick = () => el('fallback').close();
    el('users').onclick = () => pickTab('users');
    el('sources').onclick = () => pickTab('sources');
    el('add').onclick = () => openEditor();
    el('logout').onclick = () => {
        if (confirm('退出后需要管理密钥才能重新打开，确认已保存？')) task(async () => update(await api('logout')));
    };
    el('signout').onclick = () => task(async () => {
        if (!confirm('退出管理员登录并关闭来源库？请确保已保存来源库管理密钥。')) return;
        const r = await fetch('/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!r.ok && r.status !== 401) throw new Error('退出失败，请稍后重试。');
        location.replace('/login?next=manage');
    });
    el('create').onclick = () => task(async () => update(await api('create')));
    el('open').onclick = () => task(async () => update(await api('open', { key: el('key').value.trim() })));
    el('preview').onclick = () => task(async () => {
        message('正在读取所选来源…');
        const r = await api('preview', formData());
        message('Clash ' + r.nodes + ' 个节点 · ' + r.groups + ' 个分组 · ' + r.exits.join('、') + '。' +
            ({ routing: 'v2rayN 和 v2rayNG 可用 ' + r.mobileNodes + ' 份分流配置。', nodes: '仅输出普通节点。', unsupported: '仅支持 Clash。' })[r.mobile]);
    });
    el('form').onsubmit = e => {
        e.preventDefault();
        task(async () => {
            message('正在检查来源并保存…');
            const data = await api(currentTab === 'users' ? 'user' : 'source', formData());
            closeEdit();
            update(data);
            message('已保存，客户端下次更新时生效。');
        });
    };
    task(async () => update(await api('load')));
}

export function managementPage() {
    return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>订阅管理 · Sublink</title>
<style>
*{box-sizing:border-box} [hidden],:empty.notice,:empty.error{display:none!important}
:root{color-scheme:light dark;--bg:#f4f7fa;--paper:#fff;--ink:#162b3e;--sub:#52677b;--line:#dbe4ec;--blue:#0066a6;--soft:#eaf5fd;--good:#087356;--warn:#a62c20}
@media(prefers-color-scheme:dark){:root{--bg:#0f1924;--paper:#182738;--ink:#eef6fd;--sub:#b7c8d7;--line:#33465a;--blue:#88cefc;--soft:#153954;--good:#82d8bf;--warn:#ffad9e}}
body{margin:0;color:var(--ink);background:var(--bg);font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}
main,nav{width:min(940px,92%);margin:auto}header{background:var(--paper);border-bottom:1px solid var(--line)}
nav,.line,.bar,.links,.buttons,.policy{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
nav{min-height:64px}nav strong{font-size:20px;letter-spacing:-.6px}a{color:var(--blue);text-decoration:none}
nav a{margin-right:auto;padding-left:14px;border-left:1px solid var(--line)}
h1{font-size:30px;margin:34px 0 18px;letter-spacing:-.5px}h2{font-size:18px;margin:0;overflow-wrap:anywhere}p{color:var(--sub);margin:6px 0 12px;overflow-wrap:anywhere}
button,input,textarea,select{font:inherit;color:inherit;border:1px solid var(--line);border-radius:9px;background:var(--paper);padding:10px 13px;max-width:100%}
button{cursor:pointer;font-weight:600;font-size:14px;white-space:nowrap}button:hover{border-color:var(--blue)}:focus-visible{outline:3px solid #50adf9;outline-offset:2px}
input,textarea,select{display:block;width:100%;margin-top:6px;font-weight:400}textarea{font:13px/1.6 ui-monospace,monospace;resize:vertical}
input[type=checkbox]{width:17px;height:17px;margin:0;accent-color:#0069a9;flex-shrink:0}
.primary{background:#0069a9;color:white;border-color:transparent}.primary:hover{background:#005a92}.soft,.bar button[aria-pressed=true]{color:var(--blue);background:var(--soft);border-color:transparent}
.bar button[aria-pressed=false],#logout{color:var(--sub);background:none;border-color:transparent}
.bar span{margin-left:6px;font-variant-numeric:tabular-nums}.bar #add{margin-left:auto}.bar{gap:3px}
#hint{font-size:14px;margin:15px 0}#list{display:grid;gap:12px;margin-bottom:50px}
article,dialog,#entry,.empty{border:1px solid var(--line);border-radius:16px;padding:22px 25px;background:var(--paper);box-shadow:0 3px 8px #102b4304}
.line,.buttons{justify-content:space-between;flex-wrap:nowrap}.line button{padding:6px 14px}.links{padding-top:15px;border-top:1px solid var(--line);margin-top:16px}
.policy{color:var(--sub);font-size:13px;column-gap:20px}.on,.off{display:inline-block;font-size:12px;margin-left:12px;color:var(--good);font-weight:500}.off{color:var(--sub)}
.empty{text-align:center;padding:48px 18px}.empty button{margin-top:10px}#entry{max-width:620px;margin:32px auto}#entry .line{align-items:end;gap:8px}#entry label{flex:1;margin:0}
hr{border:0;border-top:1px solid var(--line);margin:24px 0}dialog{width:min(550px,96%);max-height:94dvh;color:var(--ink);padding:26px}
dialog::backdrop{background:#0c223a66}label{display:block;margin:15px 0;font-size:14px;font-weight:600}#fields{display:grid;grid-template-columns:1fr 1fr;column-gap:14px}
#fields label{margin:5px 0;min-width:0}.choice{display:flex;gap:10px;align-items:center;font-weight:400;margin:9px 0;overflow-wrap:anywhere}
#choices{padding:2px 12px;max-height:180px;overflow:auto;border:1px solid var(--line);border-radius:10px;margin-bottom:12px}
#affected,#editorMessage,.notice,.error{font-size:14px;overflow-wrap:anywhere}.notice,.error{padding:10px 12px;border-radius:9px;background:var(--soft);color:var(--blue);margin:12px 0}.error,#affected{color:var(--warn)}
.buttons{margin-top:20px}.buttons #cancel{margin-left:auto}body[aria-busy] button{pointer-events:none;opacity:.65}
@media(max-width:550px){nav strong{font-size:17px}nav a{padding-left:8px;font-size:13px}nav{gap:8px}#logout{padding:6px}h1{font-size:25px;margin:20px 0 14px}article,dialog,#entry{padding:17px}.bar button,.links button{font-size:13px;padding:9px}.links{gap:6px}.bar span{margin-left:3px}#fields{grid-template-columns:1fr}input,textarea,select{font-size:16px}.buttons{gap:6px}.buttons button{padding:9px 10px}}
#scanner{width:min(460px,96%);text-align:center}#scanner h2{text-align:left}
#qrClients{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin:18px 0 8px}
#qrClients button{padding:7px 10px;font-size:14px}#qrClients [aria-pressed=true]{background:#0069a9;color:white;border-color:transparent}
#qrImage{display:block;width:min(100%,342px);height:auto;margin:auto;image-rendering:pixelated}
#qrStatus{margin:12px 0;color:var(--ink)}#scanner small{display:block;margin-top:12px;color:var(--sub)}
</style></head>
<body><header><nav><strong>Sublink</strong><a href="/">返回转换器</a><button id="logout" hidden>退出来源库</button><button id="signout">退出登录</button></nav></header>
<main><h1>订阅管理</h1>
<div id="message" role="status" aria-live="polite"></div><p id="loading">正在读取来源库…</p>
<section id="entry" hidden><h2>统一管理节点和订阅源</h2>
<p>先添加节点或订阅地址，再为用户选择来源。换节点时只需改一次，各设备继续使用原来的更新链接。</p>
<button class="primary" id="create">创建私密来源库</button><hr>
<div class="line"><label>已有来源库<input id="key" type="password" autocomplete="off" placeholder="输入管理密钥"></label><button id="open">打开</button></div></section>
<section id="workspace" hidden><div class="bar"><button id="users">用户订阅<span id="userCount"></span></button><button id="sources">来源管理<span id="sourceCount"></span></button><button id="add" class="primary"></button></div>
<p id="hint"></p><div id="list"></div></section></main>
<dialog id="scanner" aria-labelledby="qrTitle">
<div class="line"><h2 id="qrTitle"></h2><button id="qrClose" type="button">关闭</button></div>
<div id="qrClients" role="group" aria-label="选择客户端"></div>
<p id="qrStatus" role="status"></p><img id="qrImage" hidden alt="">
<small>二维码包含私密订阅地址，请勿公开分享。</small></dialog>
<dialog id="editor" aria-labelledby="title"><form id="form">
<h2 id="title"></h2><label><span id="nameLabel"></span><input id="name" required maxlength="64" autocomplete="off"></label>
<div id="sourceFields"><label>节点或订阅地址<textarea id="input" rows="5" spellcheck="false" autocomplete="off"></textarea></label>
<p>优先粘贴本站已有的 Clash 订阅短链，可保留双栈和分流来源。单条节点地址应为服务器公网地址，不能用 localhost。已保存的凭据不会回显。</p>
<label>来源用途<select id="role"></select></label><p>混合来源请用自动识别。手动指定出口时，该来源的所有节点都会加入同一组。</p>
<p>AI 双选择需包含中转原出口、诺联固定出口和 Webshare固定出口。普通代理流量走中转原出口，两个 AI 分组可独立选择。v2rayN 和 v2rayNG 以 9 份组合配置切换。</p>
<p id="affected"></p></div>
<div id="userFields"><p>勾选此用户可以使用的来源</p><div id="choices"></div><div id="fields"></div>
<label class="choice"><input id="enabled" type="checkbox">启用此用户的更新链接</label>
<p>停用只阻止后续下载，无法收回已导入的节点。</p></div>
<div id="editorMessage" role="status"></div>
<div class="buttons"><button type="button" id="preview" class="soft">预览组合</button><button id="cancel" type="button">取消</button><button type="submit" class="primary">保存</button></div>
</form></dialog>
<dialog id="fallback"><h2 id="copyTitle">复制链接</h2><p id="copyHint">请复制下方内容并妥善保管。</p><textarea readonly id="copyText" rows="3"></textarea><div class="buttons"><button class="primary" id="copied">我已保存</button></div></dialog>
<script>var __name = function(fn){ return fn; };(${manageSubscriptions.toString()})();</script></body></html>`;
}
