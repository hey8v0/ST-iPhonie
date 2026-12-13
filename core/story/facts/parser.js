/**
 * Public entrypoint for parsing the model's <factCards> block.
 * Delegates to the unified Model Output Adapter (output-adapter.js) so syntax recovery,
 * structural normalization, operation validation, and dependency checks share one pipeline.
 */
import { adaptFactOutput, extractFactCardsBlock } from './output-adapter.js';

export { adaptFactOutput, extractFactCardsBlock };

export function parseFactCards(raw, diagnostic = {}, options = {}) {
    const adapted = adaptFactOutput(raw, { ...options, diagnostic });
    if (adapted.verdict === 'failed') {
        const first = adapted.quarantined[0];
        const message = first?.reason || '整理结果的字段格式异常，未写入。';
        throw Object.assign(new Error(message), {
            code: 'invalid_fields',
            stage: 'validation',
            adapted,
        });
    }
    if (adapted.verdict === 'empty_unconfirmed') {
        throw Object.assign(new Error('模型只返回空结果，未明确确认没有变化。保留本批材料，未推进进度。'), {
            code: 'empty_update',
            stage: 'validation',
            adapted,
        });
    }
    return adapted.plan;
}
