const scoped = 'private:v1\n';

export class CloudflareKVAdapter {
    constructor(binding, legacy = false) {
        this.binding = binding;
        this.legacy = legacy;
    }

    async get(key) {
        if (key.startsWith('security:') || (this.legacy && key.startsWith('library:'))) return null;
        const value = await this.binding.get(key);
        if (!value?.startsWith(scoped)) return value;
        return this.legacy ? null : value.slice(scoped.length);
    }

    async put(key, value, options = {}) {
        if (this.legacy || key.startsWith('security:')) throw new Error('Access denied');
        // Preserve legacy bindings when their owners update an existing subscription.
        // New records must not become readable with a shared legacy token.
        const previous = key.startsWith('library:') ? null : await this.binding.get(key);
        const restricted = previous == null || previous.startsWith(scoped);
        return this.binding.put(key, restricted ? scoped + value : value, options);
    }

    async delete(key) {
        if (this.legacy || key.startsWith('security:')) throw new Error('Access denied');
        return this.binding.delete(key);
    }
}
