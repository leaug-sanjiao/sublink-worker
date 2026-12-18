import { generateWebPath } from '../utils.js';
import { MissingDependencyError, ServiceError } from './errors.js';

export class ShortLinkService {
    constructor(kv, options = {}) {
        this.kv = kv;
        this.options = options;
    }

    ensureKv() {
        if (!this.kv) {
            throw new MissingDependencyError('Short link service requires a KV store');
        }
        return this.kv;
    }

    async createShortLink(queryString, providedCode) {
        const kv = this.ensureKv();
        const shortCode = providedCode || generateWebPath();
        if (/^(?:library|security):/.test(shortCode)) throw new ServiceError('Reserved short code', 400);
        const existing = await kv.get(shortCode);
        const previous = new URLSearchParams(existing || '');
        const next = new URLSearchParams(queryString);
        if (existing !== null && existing !== undefined
            && (['config', 'fixedNodes', 'landingNodes', 'smart_merge'].some(key => (previous.get(key) || '') !== (next.get(key) || ''))
                || (next.get('smart_merge') === 'true' && previous.get('server_exits') !== next.get('server_exits')))) {
            throw new ServiceError('This short code belongs to another subscription. Use a different short code.', 409);
        }
        const ttl = this.options.shortLinkTtlSeconds;
        const putOptions = ttl ? { expirationTtl: ttl } : undefined;
        await kv.put(shortCode, queryString, putOptions);
        return shortCode;
    }

    async resolveShortCode(code) {
        if (/^(?:library|security):/.test(code)) return null;
        const kv = this.ensureKv();
        return kv.get(code);
    }
}
