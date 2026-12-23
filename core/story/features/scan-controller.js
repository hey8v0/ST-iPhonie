export function createScanController({
    getState,
    getContext,
    getFallbackChat,
    extractConfiguredSegments,
    getSegmentSourceKind,
    getMessageVariantKey,
    getHash,
    classifyBlock,
    getBlockTitle,
    shouldPersistScannedBlock,
    toPlainPreview,
    mergeBlocks,
    unique,
    maxStoredScanPreviewItems,
    saveState,
    syncInjection,
    renderWorkbenchScope,
    workbenchRenderScopes,
    query,
    persistSharedConfigurationFromState,
    confirmDanger,
    defaultScanRules,
    defaultClassificationRules,
    defaultPreviewLayouts,
}) {
    let cachedState = null;
    let cachedRules = '';
    let messageCache = [];
    function scanBakemonoBlocks({ persist = true, render = persist, inject = true } = {}) {
        const state = getState();
        const scanned = [];
        const scannedForBlocks = [];
        const preview = [];
        const context = getContext();
        const sourceChat = context.chat || getFallbackChat() || [];
        const rules = state.scanRules;
        const rulesKey = JSON.stringify([rules, state.classificationRules, state.previewLayouts]);
        if (cachedState !== state || rulesKey !== cachedRules) {
            messageCache = [];
            cachedState = state;
            cachedRules = rulesKey;
        }
        const includeHidden = rules.includeHidden !== false;

        for (let messageId = 0; messageId < sourceChat.length; messageId++) {
            const message = sourceChat[messageId];
            if (!message?.mes || (message.is_system && !includeHidden)) {
                continue;
            }
            let cached = messageCache[messageId];
            const swipeId = message.swipe_id;
            const swipeIdAlt = message.swipeId;
            const fastHit = Boolean(
                cached
                && cached.message === message
                && cached.text === message.mes
                && cached.hidden === !!message.is_system
                && cached.swipeId === swipeId
                && cached.swipeIdAlt === swipeIdAlt
                && (swipeId !== undefined && swipeId !== null && swipeId !== ''
                    || swipeIdAlt !== undefined && swipeIdAlt !== null && swipeIdAlt !== ''
                    || !Array.isArray(message.swipes)),
            );
            if (!fastHit) {
                const variantKey = getMessageVariantKey(message);
                if (!cached || cached.text !== message.mes || cached.variant !== variantKey || cached.hidden !== !!message.is_system) {
                    cached = { message, swipeId, swipeIdAlt, text: message.mes, variant: variantKey, hidden: !!message.is_system,
                        blocks: extractConfiguredSegments(message.mes, rules).map((segment, blockIndex) => {
                    const content = segment.content;
                    const sourceKind = getSegmentSourceKind(segment);
                    const hash = getHash(`${segment.mode}|${segment.matchedTag}|${sourceKind}|${messageId}|${variantKey}|${blockIndex}|${content}`);
                    const type = classifyBlock(content);
                    const block = {
                        hash,
                        type,
                        messageId,
                        blockIndex,
                        title: getBlockTitle(content, `#${messageId}.${blockIndex + 1}`),
                        content,
                        matchedTag: segment.matchedTag,
                        scanMode: segment.mode,
                        sourceKind,
                        sourceIdentity: `${messageId}:${variantKey}:${segment.mode}:${segment.matchedTag}:${blockIndex}`,
                        isHidden: !!message?.is_system,
                        _preview: toPlainPreview(content, 180),
                    };
                    return block;
                        }),
                    };
                    messageCache[messageId] = cached;
                } else {
                    cached.message = message;
                    cached.swipeId = swipeId;
                    cached.swipeIdAlt = swipeIdAlt;
                }
            }
            for (let bi = 0; bi < cached.blocks.length; bi++) {
                const block = cached.blocks[bi];
                const { hash, type, blockIndex, matchedTag, scanMode, sourceKind } = block;
                scanned.push(block);
                if (shouldPersistScannedBlock(block, state)) {
                    scannedForBlocks.push(block);
                }
                preview.push({
                    hash,
                    type,
                    messageId,
                    blockIndex,
                    matchedTag,
                    scanMode,
                    sourceKind,
                    title: block.title,
                    isHidden: !!message?.is_system,
                    preview: block._preview ?? (block._preview = toPlainPreview(block.content, 180)),
                });
            }
        }
        messageCache.length = sourceChat.length;

        state.blocks = mergeBlocks(state.blocks, scannedForBlocks, state, { replaceScanned: true });
        state.scanPreview = preview.slice(-maxStoredScanPreviewItems);
        state.lastScanMatchCount = scanned.length;
        state.lastScanAt = new Date().toISOString();

        if (persist) {
            saveState();
        }

        if (inject) syncInjection();
        if (render) {
            renderWorkbenchScope(workbenchRenderScopes.SCAN, `扫描完成：找到 ${scanned.length} 个可总结片段。`);
        }
        return state.blocks;
    }

    function bindEvents() {
        query('#bakemono-memory-reset-rules').off('click').on('click', async () => {
            const confirmed = await confirmDanger(
                '恢复默认扫描与预览规则？',
                ['当前扫描标签、排除标签、分类关键词和手账分段规则会被默认值覆盖。'],
            );
            if (!confirmed) return;
            const state = getState();
            state.scanRules = structuredClone(defaultScanRules);
            state.classificationRules = structuredClone(defaultClassificationRules);
            state.previewLayouts = structuredClone(defaultPreviewLayouts);
            scanBakemonoBlocks({ persist: false });
            persistSharedConfigurationFromState(state);
            renderWorkbenchScope(workbenchRenderScopes.SCAN, '扫描规则已恢复默认。');
        });
    }

    return { bindEvents, scanBakemonoBlocks };
}
