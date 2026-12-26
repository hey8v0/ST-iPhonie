/**
 * Phase E4 — Declarative Versioned Custom RPG Templates, Stable-ID Entities,
 * Typed Range-Validated Fields, Unknown-Data Preservation, and Field Locks.
 *
 * Pure module: zero DOM, zero network, zero eval/Function/script execution, zero regex lookbehinds.
 * Guarantees:
 * - Strictly declarative JSON (`templateSchemaVersion: 1`): rejects script/code/eval/handler keys
 *   and dangerous prototype keys anywhere in the payload (`SCRIPT_EXECUTION_FORBIDDEN` / `UNSAFE_PAYLOAD`).
 * - Supports `party`, `character`, `location`, `warehouse`, `faction`, `reputation`, `custom` entities.
 * - Entities are keyed strictly by stable `id`, NEVER by display `name`: renaming an entity to the
 *   exact same display name as another entity NEVER merges them.
 * - Old saves missing newly introduced fields hydrate declared defaults (or `null` unknown) while
 *   preserving all existing values and unknown extra fields (`unknownFields` / `unknownPreserved`).
 * - Failed template upgrades validate atomically on a transaction clone and leave the original save
 *   100% untouched.
 */

import {
    ALLOWED_AUTHORITIES,
    ALLOWED_CUSTOM_ENTITY_KINDS,
    ALLOWED_CUSTOM_FIELD_TYPES,
    ALLOWED_CUSTOM_VISIBILITIES,
    CUSTOM_TEMPLATE_ACTIONS,
    DEFAULT_ACTOR,
    TEMPLATE_SCHEMA_VERSION,
    hasDangerousKeys,
    hasOwn,
    isDangerousToken,
    normalizeActorToken,
    normalizeEntityToken,
    parseSafePositiveInt,
    safeAddInt,
    sanitizePlainObject,
} from './schema.js';

export {
    ALLOWED_CUSTOM_ENTITY_KINDS,
    ALLOWED_CUSTOM_FIELD_TYPES,
    ALLOWED_CUSTOM_VISIBILITIES,
    CUSTOM_TEMPLATE_ACTIONS,
    TEMPLATE_SCHEMA_VERSION,
};

const FORBIDDEN_SCRIPT_KEYS = new Set([
    'script', 'scripts', 'code', 'eval', 'fn', 'func', 'function',
    'handler', 'handlers', 'onchange', 'onupdate', 'oncommit',
    'formula', 'expression', 'exec', 'run', 'javascript', 'js',
]);

const FORBIDDEN_SCRIPT_VALUE_RE = /(?:javascript\s*:|<\s*script\b|\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\()/i;

export function detectForbiddenScriptContent(value, depth = 0, options = {}) {
    if (depth > 20 || value === null || value === undefined) return null;
    if (typeof value === 'function') return '包含可执行函数';
    if (typeof value === 'string') {
        if (FORBIDDEN_SCRIPT_VALUE_RE.test(value)) {
            return `包含禁止执行的脚本片段（${value.slice(0, 48)}）`;
        }
        return null;
    }
    if (typeof value !== 'object') return null;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
            const hit = detectForbiddenScriptContent(value[i], depth + 1, options);
            if (hit) return hit;
        }
        return null;
    }
    const allowErrorCodeKey = options.allowErrorCodeKey === true;
    for (const [k, v] of Object.entries(value)) {
        const lower = String(k).toLowerCase();
        const isSafeStatusCode = allowErrorCodeKey && lower === 'code' && typeof v === 'string' && /^[A-Z0-9_]{2,64}$/.test(v);
        if (!isSafeStatusCode && FORBIDDEN_SCRIPT_KEYS.has(lower)) {
            return `包含禁止的脚本/表达式字段 "${k}"`;
        }
        const hit = detectForbiddenScriptContent(v, depth + 1, options);
        if (hit) return hit;
    }
    return null;
}

export function validateTypedFieldValue(fieldDef, value) {
    if (value === null) {
        return { ok: true, value: null };
    }
    const type = fieldDef.type;
    if (type === 'int') {
        if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
            return { ok: false, code: 'TYPE_MISMATCH', reason: `字段「${fieldDef.label}」要求安全整数（int）` };
        }
        if (fieldDef.min !== null && fieldDef.min !== undefined && value < fieldDef.min) {
            return { ok: false, code: 'VALUE_OUT_OF_RANGE', reason: `字段「${fieldDef.label}」值 ${value} 低于下限 ${fieldDef.min}` };
        }
        if (fieldDef.max !== null && fieldDef.max !== undefined && value > fieldDef.max) {
            return { ok: false, code: 'VALUE_OUT_OF_RANGE', reason: `字段「${fieldDef.label}」值 ${value} 超过上限 ${fieldDef.max}` };
        }
        return { ok: true, value };
    }
    if (type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return { ok: false, code: 'TYPE_MISMATCH', reason: `字段「${fieldDef.label}」要求有限数值（number）` };
        }
        const rounded = Math.round(value * 10000) / 10000;
        if (fieldDef.min !== null && fieldDef.min !== undefined && rounded < fieldDef.min) {
            return { ok: false, code: 'VALUE_OUT_OF_RANGE', reason: `字段「${fieldDef.label}」值 ${rounded} 低于下限 ${fieldDef.min}` };
        }
        if (fieldDef.max !== null && fieldDef.max !== undefined && rounded > fieldDef.max) {
            return { ok: false, code: 'VALUE_OUT_OF_RANGE', reason: `字段「${fieldDef.label}」值 ${rounded} 超过上限 ${fieldDef.max}` };
        }
        return { ok: true, value: rounded };
    }
    if (type === 'boolean') {
        if (typeof value !== 'boolean') {
            return { ok: false, code: 'TYPE_MISMATCH', reason: `字段「${fieldDef.label}」要求布尔值（boolean）` };
        }
        return { ok: true, value };
    }
    if (type === 'string') {
        if (typeof value !== 'string') {
            return { ok: false, code: 'TYPE_MISMATCH', reason: `字段「${fieldDef.label}」要求文本（string）` };
        }
        const scriptHit = detectForbiddenScriptContent(value);
        if (scriptHit) {
            return { ok: false, code: 'SCRIPT_EXECUTION_FORBIDDEN', reason: `字段「${fieldDef.label}」${scriptHit}` };
        }
        return { ok: true, value: value.trim().slice(0, 200) };
    }
    if (type === 'enum') {
        if (typeof value !== 'string' || !Array.isArray(fieldDef.enumValues) || !fieldDef.enumValues.includes(value)) {
            return { ok: false, code: 'VALUE_OUT_OF_RANGE', reason: `字段「${fieldDef.label}」值 "${String(value)}" 不在允许枚举项中（${(fieldDef.enumValues || []).join(' / ')}）` };
        }
        return { ok: true, value };
    }
    return { ok: false, code: 'INVALID_TEMPLATE', reason: `不支持的字段类型：${type}` };
}

/**
 * Strictly validates and normalizes a declarative custom RPG template JSON object.
 * Pure function — zero side effects, zero script execution.
 */
export function validateDeclarativeTemplate(rawTemplate) {
    if (!rawTemplate || typeof rawTemplate !== 'object' || Array.isArray(rawTemplate)) {
        return { ok: false, code: 'INVALID_TEMPLATE', reason: '模板必须是合法的声明式 JSON 对象' };
    }
    if (hasDangerousKeys(rawTemplate)) {
        return { ok: false, code: 'UNSAFE_PAYLOAD', reason: '模板包含危险原型键（__proto__/prototype/constructor），已拒绝' };
    }
    const scriptIssue = detectForbiddenScriptContent(rawTemplate);
    if (scriptIssue) {
        return { ok: false, code: 'SCRIPT_EXECUTION_FORBIDDEN', reason: `模板安全校验失败：${scriptIssue}（严禁外部脚本）` };
    }
    if (rawTemplate.templateSchemaVersion !== TEMPLATE_SCHEMA_VERSION) {
        return {
            ok: false,
            code: 'UNSUPPORTED_TEMPLATE_VERSION',
            reason: `不支持的模板协议版本：${String(rawTemplate.templateSchemaVersion)}（当前支持 ${TEMPLATE_SCHEMA_VERSION}）`,
        };
    }
    const templateId = normalizeEntityToken(rawTemplate.templateId ?? rawTemplate.id, '');
    if (!templateId || isDangerousToken(templateId)) {
        return { ok: false, code: 'INVALID_TEMPLATE', reason: '模板缺少安全有效的 templateId' };
    }
    const version = parseSafePositiveInt(rawTemplate.version ?? 1);
    if (version === null) {
        return { ok: false, code: 'INVALID_TEMPLATE', reason: '模板版本号（version）必须为正整数' };
    }
    const name = normalizeEntityToken(rawTemplate.name ?? templateId, templateId);
    const rawEntities = Array.isArray(rawTemplate.entities) ? rawTemplate.entities : [];
    if (!rawEntities.length) {
        return { ok: false, code: 'INVALID_TEMPLATE', reason: '模板必须声明至少一个实体定义（entities）' };
    }

    const entities = [];
    const seenEntityIds = new Set();
    for (let i = 0; i < rawEntities.length; i += 1) {
        const ent = rawEntities[i];
        if (!ent || typeof ent !== 'object' || Array.isArray(ent)) {
            return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体定义 #${i + 1} 格式无效` };
        }
        const entId = normalizeEntityToken(ent.id, '');
        if (!entId || isDangerousToken(entId)) {
            return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体 #${i + 1} 缺少安全有效的稳定 ID` };
        }
        if (seenEntityIds.has(entId)) {
            return { ok: false, code: 'DUPLICATE_ENTITY_ID', reason: `模板内存在重复实体 ID：${entId}` };
        }
        seenEntityIds.add(entId);
        const kind = ALLOWED_CUSTOM_ENTITY_KINDS.includes(ent.kind) ? ent.kind : '';
        if (!kind) {
            return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体 ${entId} 的类型 "${String(ent.kind)}" 不在允许列表中（${ALLOWED_CUSTOM_ENTITY_KINDS.join('/')}）` };
        }
        const entVisibility = ent.visibility
            ? (ALLOWED_CUSTOM_VISIBILITIES.includes(ent.visibility) ? ent.visibility : '')
            : 'public';
        if (!entVisibility) {
            return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体 ${entId} 的可见范围 "${String(ent.visibility)}" 无效` };
        }
        const visibleTo = Array.isArray(ent.visibleTo)
            ? ent.visibleTo.map(v => normalizeEntityToken(v, '')).filter(v => v && !isDangerousToken(v))
            : [];
        const rawFields = Array.isArray(ent.fields) ? ent.fields : [];
        if (!rawFields.length) {
            return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体 ${entId} 必须至少定义一个字段（fields）` };
        }
        const fields = [];
        const seenFieldIds = new Set();
        for (let j = 0; j < rawFields.length; j += 1) {
            const f = rawFields[j];
            if (!f || typeof f !== 'object' || Array.isArray(f)) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体 ${entId} 字段 #${j + 1} 格式无效` };
            }
            const fieldId = normalizeEntityToken(f.id, '');
            if (!fieldId || isDangerousToken(fieldId) || seenFieldIds.has(fieldId)) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `实体 ${entId} 存在无效或重复字段 ID：${fieldId}` };
            }
            seenFieldIds.add(fieldId);
            const type = ALLOWED_CUSTOM_FIELD_TYPES.includes(f.type) ? f.type : '';
            if (!type) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 的类型 "${String(f.type)}" 无效` };
            }
            let min = null;
            let max = null;
            if (f.min !== undefined && f.min !== null) {
                if (typeof f.min !== 'number' || !Number.isFinite(f.min)) {
                    return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 的 min 必须为有限数字` };
                }
                min = f.min;
            }
            if (f.max !== undefined && f.max !== null) {
                if (typeof f.max !== 'number' || !Number.isFinite(f.max)) {
                    return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 的 max 必须为有限数字` };
                }
                max = f.max;
            }
            if (min !== null && max !== null && min > max) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 的 min(${min}) 大于 max(${max})` };
            }
            let enumValues = null;
            if (type === 'enum') {
                if (!Array.isArray(f.enumValues) || !f.enumValues.length || f.enumValues.some(v => typeof v !== 'string' || !v.trim())) {
                    return { ok: false, code: 'INVALID_TEMPLATE', reason: `枚举字段 ${entId}.${fieldId} 必须提供非空字符串数组 enumValues` };
                }
                enumValues = [...new Set(f.enumValues.map(v => v.trim()))];
            }
            const visibility = f.visibility
                ? (ALLOWED_CUSTOM_VISIBILITIES.includes(f.visibility) ? f.visibility : '')
                : entVisibility;
            if (!visibility) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 的可见范围无效` };
            }
            const fieldVisibleTo = Array.isArray(f.visibleTo)
                ? f.visibleTo.map(v => normalizeEntityToken(v, '')).filter(v => v && !isDangerousToken(v))
                : null;
            const authority = f.authority
                ? (ALLOWED_AUTHORITIES.includes(f.authority) ? f.authority : '')
                : 'story';
            if (!authority) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 的主来源 "${String(f.authority)}" 无效` };
            }
            const defaultAllowed = (type === 'int' || type === 'number') ? ['set', 'adjust'] : ['set'];
            const allowedActions = Array.isArray(f.allowedActions)
                ? [...new Set(f.allowedActions.filter(act => ['set', 'adjust'].includes(act)))]
                : defaultAllowed;
            if (!allowedActions.length) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `字段 ${entId}.${fieldId} 缺少合法的 allowedActions` };
            }
            if ((type !== 'int' && type !== 'number') && allowedActions.includes('adjust')) {
                return { ok: false, code: 'INVALID_TEMPLATE', reason: `非数值字段 ${entId}.${fieldId} 不能允许 adjust 动作` };
            }
            const fieldDef = {
                id: fieldId,
                label: normalizeEntityToken(f.label ?? fieldId, fieldId),
                type,
                defaultValue: f.defaultValue === undefined ? null : f.defaultValue,
                min,
                max,
                enumValues,
                unit: normalizeEntityToken(f.unit, ''),
                visibility,
                ...(fieldVisibleTo ? { visibleTo: fieldVisibleTo } : {}),
                authority,
                allowedActions,
            };
            const defCheck = validateTypedFieldValue(fieldDef, fieldDef.defaultValue);
            if (!defCheck.ok) {
                return { ok: false, code: defCheck.code, reason: `字段 ${entId}.${fieldId} 默认值非法：${defCheck.reason}` };
            }
            fieldDef.defaultValue = defCheck.value;
            fields.push(fieldDef);
        }

        entities.push({
            id: entId,
            kind,
            name: normalizeEntityToken(ent.name ?? entId, entId),
            visibility: entVisibility,
            visibleTo,
            fields,
        });
    }

    return {
        ok: true,
        template: {
            templateSchemaVersion: TEMPLATE_SCHEMA_VERSION,
            templateId,
            version,
            name,
            description: normalizeEntityToken(rawTemplate.description, ''),
            entities,
        },
    };
}

export function validateCustomTemplateActionInput(action, input, rawArgs, { userName = '' } = {}) {
    const actorInfo = normalizeActorToken(input.actor ?? rawArgs.actor ?? DEFAULT_ACTOR, userName);

    if (action === 'template_apply') {
        const rawTpl = rawArgs.template ?? rawArgs;
        const checked = validateDeclarativeTemplate(rawTpl);
        if (!checked.ok) {
            return {
                ok: false,
                status: 'rejected',
                code: checked.code,
                reason: checked.reason,
                suggestion: '请修正声明式模板 JSON 后重试，原有存档未受影响。',
            };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                template: checked.template,
                overwriteNames: rawArgs.overwriteNames === true,
                allowDowngrade: rawArgs.allowDowngrade === true,
            },
            targetFieldKeys: [`template:${checked.template.templateId}`],
        };
    }

    if (action === 'custom_entity_rename') {
        const entityId = normalizeEntityToken(rawArgs.entityId ?? rawArgs.id, '');
        const newName = normalizeEntityToken(rawArgs.name ?? rawArgs.newName, '');
        if (!entityId || isDangerousToken(entityId) || !newName || isDangerousToken(newName)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '重命名实体需要安全有效的 entityId 与新名称', suggestion: '' };
        }
        const scriptHit = detectForbiddenScriptContent(newName);
        if (scriptHit) {
            return { ok: false, status: 'rejected', code: 'SCRIPT_EXECUTION_FORBIDDEN', reason: scriptHit, suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                entityId,
                newName,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`custom:${entityId}`],
        };
    }

    if (action === 'custom_field_set') {
        const entityId = normalizeEntityToken(rawArgs.entityId, '');
        const fieldId = normalizeEntityToken(rawArgs.fieldId, '');
        if (!entityId || !fieldId || isDangerousToken(entityId) || isDangerousToken(fieldId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '设置自定义字段必须提供安全有效的 entityId 与 fieldId', suggestion: '' };
        }
        if (!Object.prototype.hasOwnProperty.call(rawArgs, 'value')) {
            return { ok: false, status: 'pending', code: 'INVALID_ARGS', reason: '缺少要设置的 value（未知请显式传 null）', suggestion: '' };
        }
        const scriptHit = detectForbiddenScriptContent(rawArgs.value);
        if (scriptHit) {
            return { ok: false, status: 'rejected', code: 'SCRIPT_EXECUTION_FORBIDDEN', reason: scriptHit, suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                entityId,
                fieldId,
                value: rawArgs.value,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`custom:${entityId}:${fieldId}`],
        };
    }

    if (action === 'custom_field_adjust') {
        const entityId = normalizeEntityToken(rawArgs.entityId, '');
        const fieldId = normalizeEntityToken(rawArgs.fieldId, '');
        if (!entityId || !fieldId || isDangerousToken(entityId) || isDangerousToken(fieldId)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '调整自定义字段必须提供安全有效的 entityId 与 fieldId', suggestion: '' };
        }
        const delta = rawArgs.delta;
        if (typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0) {
            return { ok: false, status: 'pending', code: 'INVALID_AMOUNT', reason: '自定义字段增减量 delta 必须为非零有限数值', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                entityId,
                fieldId,
                delta,
                overrideLock: rawArgs.overrideLock === true,
            },
            targetFieldKeys: [`custom:${entityId}:${fieldId}`],
        };
    }

    if (action === 'field_lock_set') {
        const fieldKey = normalizeEntityToken(rawArgs.fieldKey, '');
        if (!fieldKey || isDangerousToken(fieldKey)) {
            return { ok: false, status: 'rejected', code: 'INVALID_ARGS', reason: '锁定/解锁必须指定安全有效的 fieldKey', suggestion: '' };
        }
        return {
            ok: true,
            action,
            actor: actorInfo.id,
            actorLabel: actorInfo.label,
            args: {
                fieldKey,
                locked: rawArgs.locked !== false,
                reason: normalizeEntityToken(rawArgs.reason, ''),
            },
            targetFieldKeys: [fieldKey],
        };
    }

    return { ok: false, status: 'rejected', code: 'UNSUPPORTED_ACTION', reason: `未知自定义模板动作：${action}`, suggestion: '' };
}

export function applyCustomTemplateEventToProjection(projection, event, { fail, isLocked = null }) {
    const a = event.args || {};
    const src = event.source ? sanitizePlainObject(event.source) : null;
    const now = event.recordedAt || '';
    if (!projection.templates || typeof projection.templates !== 'object') projection.templates = {};
    if (!projection.customEntities || typeof projection.customEntities !== 'object') projection.customEntities = {};
    if (!projection.locks || typeof projection.locks !== 'object') projection.locks = {};
    if (!projection.unknownPreserved || typeof projection.unknownPreserved !== 'object') projection.unknownPreserved = {};

    const isManual = event.origin === 'manual' || event.authority === 'manual';
    const checkLock = fieldKey => {
        if (typeof isLocked === 'function' && isLocked(fieldKey) && !isManual) {
            fail('FIELD_LOCKED', `字段 ${fieldKey} 已手动锁定，自动事件不能覆盖`, '请先解锁或在剧情 App 中手动修正。');
        }
    };

    if (event.action === 'template_apply') {
        if (!isManual) {
            fail('MANUAL_AUTHORITY_REQUIRED', '仅允许玩家手动或宿主显式配置应用或升级自定义模板，禁止模型内联事件擅自篡改模板', '');
        }
        const tpl = a.template;
        const existingTpl = hasOwn(projection.templates, tpl.templateId) ? projection.templates[tpl.templateId] : null;
        if (existingTpl && tpl.version < existingTpl.version && !(isManual && a.allowDowngrade)) {
            fail(
                'TEMPLATE_VERSION_DOWNGRADE',
                `模板「${tpl.name}」新版本 v${tpl.version} 低于当前已应用版本 v${existingTpl.version}，已拒绝降级覆盖`,
                '如需回退请通过回档/撤销操作，原存档未受影响。',
            );
        }

        // Validate migration against ALL existing entities BEFORE committing any mutation!
        const nextEntities = {};
        for (const entDef of tpl.entities) {
            const prevEnt = hasOwn(projection.customEntities, entDef.id) ? projection.customEntities[entDef.id] : null;
            const prevFields = prevEnt?.fields && typeof prevEnt.fields === 'object' ? prevEnt.fields : {};
            const nextFields = {};
            const definedFieldIds = new Set();

            for (const fDef of entDef.fields) {
                definedFieldIds.add(fDef.id);
                const prevField = hasOwn(prevFields, fDef.id) ? prevFields[fDef.id] : null;
                let value = fDef.defaultValue;
                let hydratedFromDefault = true;
                let lastFieldSource = src;

                if (prevField && Object.prototype.hasOwnProperty.call(prevField, 'value')) {
                    const check = validateTypedFieldValue(fDef, prevField.value);
                    if (!check.ok) {
                        fail(
                            'TEMPLATE_MIGRATION_CONFLICT',
                            `模板升级失败：旧存档实体 ${entDef.id} 的字段 ${fDef.id} 现有值（${String(prevField.value)}）与新模板规则冲突（${check.reason}），已整组回滚并保留原档`,
                            '请调整模板范围或先修正现有字段值后再升级。',
                        );
                    }
                    value = check.value;
                    hydratedFromDefault = false;
                    lastFieldSource = prevField.lastSource || src;
                }

                nextFields[fDef.id] = {
                    id: fDef.id,
                    label: fDef.label,
                    type: fDef.type,
                    value,
                    defaultValue: fDef.defaultValue,
                    min: fDef.min,
                    max: fDef.max,
                    enumValues: fDef.enumValues ? [...fDef.enumValues] : null,
                    unit: fDef.unit || '',
                    visibility: fDef.visibility,
                    ...(Array.isArray(fDef.visibleTo) ? { visibleTo: [...fDef.visibleTo] } : {}),
                    authority: fDef.authority,
                    allowedActions: [...fDef.allowedActions],
                    hydratedFromDefault,
                    lastSource: lastFieldSource,
                    updatedAt: prevField?.updatedAt || now,
                };
            }

            // Preserve ANY unknown extra fields from old save inside `unknownFields`!
            const unknownFields = { ...(prevEnt?.unknownFields || {}) };
            for (const [oldFk, oldFv] of Object.entries(prevFields)) {
                if (!definedFieldIds.has(oldFk) && !isDangerousToken(oldFk)) {
                    unknownFields[oldFk] = sanitizePlainObject(oldFv);
                }
            }

            nextEntities[entDef.id] = {
                id: entDef.id,
                templateId: tpl.templateId,
                templateVersion: tpl.version,
                kind: entDef.kind,
                name: prevEnt && !a.overwriteNames ? prevEnt.name : entDef.name,
                visibility: entDef.visibility,
                visibleTo: [...(entDef.visibleTo || [])],
                fields: nextFields,
                unknownFields,
                lastSource: prevEnt?.lastSource || src,
                updatedAt: now,
            };
        }

        // All validations passed -> apply template & hydrated entities atomically
        projection.templates[tpl.templateId] = {
            ...sanitizePlainObject(tpl),
            appliedAt: now,
            lastSource: src,
        };
        for (const [eid, ent] of Object.entries(nextEntities)) {
            projection.customEntities[eid] = ent;
        }
        return { skippedByAuthority: false };
    }

    if (event.action === 'custom_entity_rename') {
        checkLock(`custom:${a.entityId}`);
        if (!hasOwn(projection.customEntities, a.entityId)) {
            fail('CUSTOM_ENTITY_NOT_FOUND', `未找到自定义实体：${a.entityId}`, '');
        }
        const ent = projection.customEntities[a.entityId];
        // Stable ID stays 100% intact; NEVER merges with another entity sharing the same display name!
        ent.name = a.newName;
        ent.lastSource = src;
        ent.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'custom_field_set') {
        const fk = `custom:${a.entityId}:${a.fieldId}`;
        checkLock(fk);
        const ent = hasOwn(projection.customEntities, a.entityId) ? projection.customEntities[a.entityId] : null;
        if (!ent) fail('CUSTOM_ENTITY_NOT_FOUND', `未找到自定义实体：${a.entityId}`, '');
        const field = hasOwn(ent.fields, a.fieldId) ? ent.fields[a.fieldId] : null;
        if (!field) fail('CUSTOM_FIELD_NOT_FOUND', `实体「${ent.name}」不存在字段 ${a.fieldId}`, '');
        if (!Array.isArray(field.allowedActions) || !field.allowedActions.includes('set')) {
            fail('ACTION_NOT_ALLOWED_BY_TEMPLATE', `模板规则不允许对字段「${field.label}」执行 set 操作`, '');
        }
        const check = validateTypedFieldValue(field, a.value);
        if (!check.ok) fail(check.code, check.reason, '请确认值类型与允许范围。');
        field.value = check.value;
        field.hydratedFromDefault = false;
        field.lastSource = src;
        field.updatedAt = now;
        ent.lastSource = src;
        ent.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'custom_field_adjust') {
        const fk = `custom:${a.entityId}:${a.fieldId}`;
        checkLock(fk);
        const ent = hasOwn(projection.customEntities, a.entityId) ? projection.customEntities[a.entityId] : null;
        if (!ent) fail('CUSTOM_ENTITY_NOT_FOUND', `未找到自定义实体：${a.entityId}`, '');
        const field = hasOwn(ent.fields, a.fieldId) ? ent.fields[a.fieldId] : null;
        if (!field) fail('CUSTOM_FIELD_NOT_FOUND', `实体「${ent.name}」不存在字段 ${a.fieldId}`, '');
        if (!Array.isArray(field.allowedActions) || !field.allowedActions.includes('adjust')) {
            fail('ACTION_NOT_ALLOWED_BY_TEMPLATE', `模板规则不允许对字段「${field.label}」执行 adjust 增减操作`, '');
        }
        if (field.type !== 'int' && field.type !== 'number') {
            fail('TYPE_MISMATCH', `非数值字段「${field.label}」不支持增减`, '');
        }
        if (field.value === null || field.value === undefined) {
            fail('UNKNOWN_INITIAL_VALUE', `字段「${field.label}」当前值未知，无法直接增减`, '请先设置初始值后再增减。');
        }
        let nextVal;
        if (field.type === 'int') {
            if (!Number.isSafeInteger(a.delta)) {
                fail('TYPE_MISMATCH', `整数字段「${field.label}」的增减量必须为整数`, '');
            }
            nextVal = safeAddInt(field.value, a.delta);
            if (nextVal === null) fail('INTEGER_OVERFLOW', '自定义字段计算超出安全整数范围', '');
        } else {
            nextVal = Math.round((field.value + a.delta) * 10000) / 10000;
            if (!Number.isFinite(nextVal)) fail('INTEGER_OVERFLOW', '数值计算溢出', '');
        }
        const check = validateTypedFieldValue(field, nextVal);
        if (!check.ok) fail(check.code, check.reason, '变动超出模板定义的最小/最大范围，整组未生效。');
        field.value = check.value;
        field.hydratedFromDefault = false;
        field.lastSource = src;
        field.updatedAt = now;
        ent.lastSource = src;
        ent.updatedAt = now;
        return { skippedByAuthority: false };
    }

    if (event.action === 'field_lock_set') {
        if (!isManual) {
            fail('MANUAL_AUTHORITY_REQUIRED', '仅允许玩家手动或宿主显式配置锁定/解锁字段，禁止模型内联事件擅自改锁', '');
        }
        projection.locks[a.fieldKey] = {
            fieldKey: a.fieldKey,
            locked: a.locked === true,
            reason: a.reason || '',
            lockedBy: event.actorLabel || '主角',
            lastSource: src,
            updatedAt: now,
        };
        if (a.fieldKey.startsWith('quest:')) {
            const qid = a.fieldKey.slice('quest:'.length);
            if (hasOwn(projection.quests || {}, qid)) {
                projection.quests[qid].locked = a.locked === true;
            }
        }
        return { skippedByAuthority: false };
    }

    fail('UNSUPPORTED_ACTION', `未知自定义模板动作：${event.action}`, '');
    return { skippedByAuthority: false };
}

export function describeCustomTemplateChange(event) {
    const a = event.args || {};
    const fl = Number.isInteger(event.source?.floor) && event.source.floor >= 0 ? `第 ${event.source.floor} 楼` : '手动/初始化';
    switch (event.action) {
        case 'template_apply':
            return `应用自定义模板「${a.template?.name || a.template?.templateId}」v${a.template?.version || 1}（${fl}）`;
        case 'custom_entity_rename':
            return `重命名自定义实体 ${a.entityId} 为「${a.newName}」（ID 不变，${fl}）`;
        case 'custom_field_set':
            return `设置自定义字段 ${a.entityId}.${a.fieldId} = ${a.value === null ? '未知' : a.value}（${fl}）`;
        case 'custom_field_adjust':
            return `调整自定义字段 ${a.entityId}.${a.fieldId} ${a.delta >= 0 ? '+' : ''}${a.delta}（${fl}）`;
        case 'field_lock_set':
            return `${a.locked ? '锁定' : '解锁'}字段 ${a.fieldKey}（${fl}）`;
        default:
            return `${event.action}（${fl}）`;
    }
}
