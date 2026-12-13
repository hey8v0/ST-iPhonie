// Keep addresses and keys paired, including when an embedding provider is switched.
export function resolveSearchEndpoint(vector, custom = {}, phone = {}) {
    const independent = custom.source === 'custom' || (!custom.source && custom.baseUrl);
    const target = independent ? custom : vector.embeddingProvider === 'phone'
        ? phone : vector.embeddingProvider === 'custom-openai' ? vector.customApi : null;
    return {
        baseUrl: String(target?.baseUrl || '').trim().replace(/\/+$/, ''),
        apiKey: String(target?.apiKey || '').trim(),
    };
}
