// Host-to-iframe panel bridge builder for staging/extension/index.js.
// Preserves the exact frozen 271-key bridge surface, sync/async semantics, and lazy imports.
import { roleStore } from './core/routes.js';
import { activeChatPreset } from './core/chat.js';
import { buildContactBrief } from './core/contact-brief.js';
import { loreBooks, loreNames, loreOptions, worldInfoEntriesForNames } from './host-lore.js';

export function buildHostPanelBridge(source, deps) {
    const {
        isActive, getFrame, getBackend, getSettings, getPanel, getPlayer,
        context, storyClock, base, remember,
        latestMessage, parsed, currentDialogue, listDialogueReplies, selectDialogue,
        playMessage, clearPlaybackMessage, speakers,
        getAssistantHost, ensureSongHost, getSongHost, getMusicHost,
        getPictures, getVoiceHost, ensureRoleExtractHost, getSoundHost,
        getChats, getMomentsHost, getWardrobeHost, getGeneratorHost, getAppsHost,
        getMemoryHost, getStoryLoader, currentStoryHost, ensureStoryHost,
        contextCapture, getJournalHost, getCallHost, getVnHost, getBedtimeHost,
        getBookHost, getBiliPlayerHost, ensureBiliPlayerHost, openGame,
        takeDraw, takeThread, takeApp, diagnose, tavernAvatars,
        panelDrag, panelSize, panelFull, getPanelSizeName,
        getChatIdentityStatus, resolvePendingSpace,
    } = deps;

    if (!isActive() || source !== getFrame()?.contentWindow) throw Error('设置页面未连接');
    const owner = getBackend(), api = owner.api();
    const check = () => {
        if (!isActive() || getBackend() !== owner || owner.closed || source !== getFrame()?.contentWindow) {
            throw Error('设置页面已失效，请重新打开');
        }
    };

    const readChatIdentity = ctx => {
        if (!ctx || typeof ctx !== 'object') return '';
        const meta = ctx.chatMetadata || ctx.chat_metadata || null;
        return String(
            (typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : '')
            || ctx.chatId
            || ctx.chat_id
            || meta?.integrity
            || ''
        ).trim();
    };
    const readHasOpenChat = (ctx, chatId) => Boolean(chatId || (Array.isArray(ctx?.chat) && ctx.chat.length > 0));
    const readLivePartition = b => b?.settings?.chat?.partition ?? null;
    const readSpaceSignature = b => {
        const sp = b?.space || null;
        if (!sp || typeof sp !== 'object') return '';
        return `${String(sp.key || '')}\u0001${String(sp.save || '')}\u0001${String(sp.name || '')}`;
    };
    const captureChatOwner = () => {
        check();
        const ctx = context();
        const meta = ctx?.chatMetadata || ctx?.chat_metadata || null;
        const chatId = readChatIdentity(ctx);
        const loader = getStoryLoader?.() || null;
        const spaceGuard = typeof owner.spaceGuard === 'function' ? owner.spaceGuard() : null;
        return {
            backend: owner,
            meta,
            chatId,
            hasOpenChat: readHasOpenChat(ctx, chatId),
            charId: ctx?.characterId ?? null,
            groupId: ctx?.groupId ?? null,
            storyEpoch: typeof loader?.chatEpoch === 'function' ? loader.chatEpoch() : null,
            spaceRef: owner?.space ?? null,
            spaceSeq: typeof owner?.spaceSeq === 'number' ? owner.spaceSeq : null,
            spaceSig: readSpaceSignature(owner),
            partition: readLivePartition(owner),
            spaceGuard,
        };
    };
    const isSameChatOwner = snap => {
        if (!snap) return false;
        if (!isActive() || getBackend() !== snap.backend || snap.backend.closed || source !== getFrame()?.contentWindow) return false;
        if (snap.spaceGuard && !snap.spaceGuard()) return false;
        const ctx = context();
        const meta = ctx?.chatMetadata || ctx?.chat_metadata || null;
        const liveChatId = readChatIdentity(ctx);
        if (snap.chatId || liveChatId) {
            if (liveChatId !== snap.chatId) return false;
        } else {
            if (meta !== snap.meta) return false;
            if (readHasOpenChat(ctx, liveChatId) !== snap.hasOpenChat) return false;
        }
        if ((ctx?.characterId ?? null) !== snap.charId) return false;
        if ((ctx?.groupId ?? null) !== snap.groupId) return false;
        const loader = getStoryLoader?.() || null;
        if (snap.storyEpoch !== null && typeof loader?.chatEpoch === 'function' && loader.chatEpoch() !== snap.storyEpoch) return false;
        if (snap.spaceRef !== null && owner?.space !== snap.spaceRef) return false;
        if (snap.spaceSeq !== null && owner?.spaceSeq !== snap.spaceSeq) return false;
        if (readSpaceSignature(owner) !== snap.spaceSig) return false;
        if (readLivePartition(owner) !== snap.partition) return false;
        return true;
    };
    const staleChatOwnerError = () => Object.assign(
        new Error('当前聊天或分区已切换，已取消过期操作'),
        { code: 'STALE_CHAT_OWNER', cancelled: true },
    );
    const assertSameChatOwner = snap => {
        check();
        if (!isSameChatOwner(snap)) throw staleChatOwnerError();
    };
    const withStoryHostForChat = async (reason, invoke) => {
        const snap = captureChatOwner();
        const host = await ensureStoryHost(reason);
        assertSameChatOwner(snap);
        return invoke(host);
    };
    const readOwnerSettings = () => (owner?.settings && typeof owner.settings === 'object' ? owner.settings : (typeof owner.getState === 'function' ? owner.getState() : {}));

    const readContactBriefs = async names => {
        const snap = captureChatOwner();
        const list = [...new Set((Array.isArray(names) ? names : [names]).map(n => String(n ?? '').trim()).filter(Boolean))];
        if (!list.length) return {};
        await getStoryLoader()?.ensureIfActive?.('contact_brief');
        assertSameChatOwner(snap);
        const s0 = readOwnerSettings(), preset = activeChatPreset(s0.chat);
        let loreMap = {};
        try {
            if (preset.lore !== false) loreMap = await worldInfoEntriesForNames(context, list, loreOptions(preset));
        } catch { loreMap = {}; }
        assertSameChatOwner(snap);
        const ctx = context(), s = readOwnerSettings(), allContacts = api.chatContacts(true);
        const user = String(ctx?.name1 || '我'), bios = s.chat?.bios || {};
        const storyCards = (() => { try { return currentStoryHost()?.snapshot?.()?.facts?.cards || []; } catch { return []; } })();
        const out = {};
        for (const name of list) {
            const route = (s.routes || []).find(r => r?.name === name);
            const key = roleStore(route) || name;
            const bio = String(bios[key] ?? bios[name] ?? '').trim();
            const contact = allContacts.find(c => c.name === name);
            const ch = (ctx?.characters || []).find(c => c?.name === name);
            const cardText = ch ? [ch.description, ch.personality && '性格：' + ch.personality].filter(Boolean).join('\n').replaceAll('{{char}}', name).replaceAll('{{user}}', user).trim().slice(0, 1200) : '';
            out[name] = buildContactBrief({ name, bio, persona: contact?.persona || '', cardText, storyCards, loreEntries: loreMap[name] || [] });
        }
        assertSameChatOwner(snap);
        return out;
    };

    return Object.freeze({
        ...api,
        get defaultFormat() { return api.defaultFormat; },
        get defaultVoicePreset() { return api.defaultVoicePreset; },
        get picTagFormat() { return api.picTagFormat; },
        save: (next, revision) => { check(); return api.save({ ...next, floating: getSettings().floating }, revision); },
        phoneSpace: () => {
            check();
            const baseSpace = api.phoneSpace();
            if (!baseSpace?.pending) return baseSpace;
            const st = getChatIdentityStatus?.();
            if (!st || (!st.error && !st.canRetry && !st.canFork)) return baseSpace;
            return {
                ...baseSpace,
                ...(st.error ? { pendingReason: st.error } : {}),
                ...(st.canRetry ? { canRetry: true } : {}),
                ...(st.canFork ? { canFork: true } : {}),
            };
        },
        resolvePendingSpace: action => { check(); return resolvePendingSpace ? resolvePendingSpace(String(action || 'retry')) : { ok: false, status: null }; },
        appendChat: (id, messages, options) => { check(); return api.appendChat(id, storyClock.stamp(messages), options); },
        sendChatRecording: (id, value) => { check(); const stamped = storyClock.stamp([value || { kind: 'voice' }])[0] || {}; return api.sendChatRecording(id, { ...(value || {}), ...(Number.isInteger(stamped.storyFloor) ? { storyFloor: stamped.storyFloor } : {}), ...(stamped.storyTime ? { storyTime: stamped.storyTime } : {}) }); },
        close: () => { check(); getPanel()?.close(); },
        latest: () => { check(); const snap = latestMessage(); return { id: snap?.id ?? -1, lines: snap ? parsed(snap.raw).lines : [] }; },
        currentDialogue: () => { check(); return currentDialogue(); },
        listDialogueReplies: () => { check(); return listDialogueReplies(); },
        selectDialogue: (id, token) => { check(); return selectDialogue(id, token); },
        assistantPresets: () => { check(); return getAssistantHost().presets(); },
        tavernConnectionProfiles: () => { check(); try { const svc = context()?.ConnectionManagerRequestService; if (!svc?.getSupportedProfiles) return { available: false, profiles: [] }; return { available: true, profiles: (svc.getSupportedProfiles() || []).map(p => ({ id: String(p?.id || ''), name: String(p?.name || p?.id || ''), api: String(p?.api || ''), model: String(p?.model || '') })).filter(p => p.id) }; } catch { return { available: false, profiles: [] }; } },
        assistantReasoningFormat: () => { check(); return getAssistantHost().reasoningFormat(); },
        assistantDisplay: (text, role, depth) => { check(); return getAssistantHost().display(text, role, depth); },
        assistantContext: () => { check(); return getAssistantHost().context(); },
        assistantMemoryTidy: id => { check(); return getAssistantHost().memoryTidy(id, { force: true }); },
        assistantMemoryStatus: id => { check(); return getAssistantHost().memoryStatus(id); },
        assistantMemoryEdit: (id, node, text) => { check(); getAssistantHost().memoryCancel(id); return api.assistantMemoryEdit(id, node, text); },
        assistantMemoryRemove: (id, node) => { check(); getAssistantHost().memoryCancel(id); return api.assistantMemoryRemove(id, node); },
        assistantMemoryForget: id => { check(); getAssistantHost().memoryCancel(id); return api.assistantMemoryForget(id); },
        assistantReply: (id, text, options) => { check(); return getAssistantHost().reply(id, text, options); },
        assistantReroll: (id, mid, options) => { check(); return getAssistantHost().reroll(id, mid, options); },
        assistantRedraw: (id, mid, options) => { check(); return getAssistantHost().redraw(id, mid, options); },
        assistantReadFiles: async (files, options) => { check(); const { readAssistantFiles } = await import('./assistant-files.js'); return readAssistantFiles(files, { chat: options?.chat === true }); },
        editAssistantMessage: (id, mid, text, expectedText) => { check(); getAssistantHost().cancel(id); return api.editAssistantMessage(id, mid, text, expectedText); },
        deleteAssistantMessage: (id, mid) => { check(); getAssistantHost().cancel(id); return api.deleteAssistantMessage(id, mid); },
        selectAssistantVariant: (id, mid, selected) => { check(); getAssistantHost().cancel(id); return api.selectAssistantVariant(id, mid, selected); },
        assistantProgress: id => { check(); return getAssistantHost().progress(id); },
        assistantBusy: id => { check(); return getAssistantHost().busy(id); },
        assistantCancel: id => { check(); getAssistantHost().cancel(id); },
        assistantDrawBlock: (id, block, options) => { check(); return getAssistantHost().drawBlock(id, block, options); },
        deleteAssistantThread: id => { check(); getAssistantHost().cancel(id); return api.deleteAssistantThread(id); },
        clearAssistantThread: id => { check(); getAssistantHost().cancel(id); return api.clearAssistantThread(id); },
        speak: lines => { check(); clearPlaybackMessage(); return api.speak(lines); },
        songWrite: async form => { check(); return (await ensureSongHost()).write(form); },
        songRewrite: async (id, wish) => { check(); return (await ensureSongHost()).rewrite(id, wish); },
        songWriteFor: async (id, form) => { check(); return (await ensureSongHost()).writeFor(id, form); },
        songBusy: () => !!getSongHost()?.busy(),
        musicStatus: () => { check(); return getMusicHost().status(); },
        musicPlayList: (list, at, which) => { check(); return getMusicHost().playList(list, at, which); },
        musicPlayFrom: which => { check(); return getMusicHost().playFrom(which); },
        musicMode: mode => { check(); getMusicHost().setMode(mode); },
        musicPlay: track => { check(); return getMusicHost().play(track); },
        musicToggle: () => { check(); return getMusicHost().toggle(); },
        musicNext: () => { check(); return getMusicHost().next(); },
        musicPrev: () => { check(); return getMusicHost().prev(); },
        musicStop: () => { check(); getMusicHost().stop(); },
        musicSeek: seconds => { check(); getMusicHost().seek(Number(seconds)); },
        musicSleepTimer: option => { check(); return getMusicHost().setSleepTimer(option); },
        play: (id, line) => { check(); playMessage(id, line); },
        audition: (route, options) => { check(); clearPlaybackMessage(); api.audition(route, options); },
        tavernCards: () => { check(); const ctx = context(); return [...(ctx?.characters || []).filter(c => c?.avatar).map(c => ({ key: 'card:' + c.avatar, name: c.name || '' })), ...(ctx?.groups || []).filter(g => g?.id).map(g => ({ key: 'group:' + g.id, name: g.name || '' }))]; },
        recentMessages: limit => { check(); return getPictures().recentMessages(Math.min(60, Math.max(1, Number(limit) || 8))); },
        insertImage: (id, photoId) => { check(); return getPictures().insertImage(id, photoId); },
        suggestPrompt: () => { check(); return getPictures().suggestPrompt(); },
        writePrompt: (idea, cast, options) => { check(); return getPictures().writePrompt(idea, cast, options); },
        chatDrawPersona: () => { check(); return String(context()?.powerUserSettings?.persona_description || '').trim().slice(0, 1500); },
        autoPickVoice: name => { check(); return getVoiceHost().pick(String(name || ''), { force: true }); },
        roleExtractSources: async () => { check(); return (await ensureRoleExtractHost()).sources(); },
        roleExtractRun: async options => { check(); return (await ensureRoleExtractHost()).extract(options || {}); },
        groupSuggestRun: async options => { check(); return (await ensureRoleExtractHost()).suggestGroups(options || {}); },
        soundState: () => { check(); return getSoundHost().state(); },
        soundListen: id => { check(); return getSoundHost().listen(String(id || '')); },
        soundTakeListen: (key, blob) => { check(); return getSoundHost().listenTake(String(key || ''), blob); },
        soundPrompt: input => { check(); return getSoundHost().prompt({ text: String(input?.text || ''), mode: input?.mode === 'apply' ? 'apply' : 'english', hint: String(input?.hint || '') }); },
        soundStopAmbience: () => { check(); getSoundHost().stopAmbience(); },
        chatPictureStats: () => { check(); return getPictures().pictureStats(); },
        restoreLatestPhoneText: () => { check(); return getChats().restoreLatestPhoneText(); },
        planLatestPictures: () => { check(); return getPictures().planLatest(); },
        planLatestVoice: () => { check(); return getPictures().voiceLatest(); },
        clearChatPictures: () => { check(); return getPictures().clearPictures(); },
        takeDraw: () => { check(); return takeDraw(); },
        summarizeReading: prompt => { check(); return owner.generateText(context(), { use: 'memory', prompt, trimNames: false, responseLength: 1200 }); },
        theaterRefineCast: prompt => { check(); return owner.generateText(context(), { use: 'memory', prompt, trimNames: false, responseLength: 2048 }); },
        readingReply: options => { check(); return getChats().readingReply(options); },
        readingNote: options => { check(); return getChats().readingNote(options || {}); },
        chatReply: (threadId, options) => { check(); return getChats().reply(threadId, { reading: String(options?.reading || '').slice(0, 6000), sources: options?.sources, pageKey: options?.pageKey }); },
        chatReroll: threadId => { check(); return getChats().reroll(threadId); },
        bubbleRewrite: options => { check(); return getChats().bubbleRewrite(options || {}); },
        drawRoleSticker: options => { check(); return getChats().drawRoleSticker(options || {}); },
        chatCancel: threadId => { check(); getChats().cancel(threadId); },
        chatDrawPhoto: (threadId, messageId, allowPaid) => { check(); return getChats().drawPhoto(threadId, messageId, { allowPaid: allowPaid === true }); },
        chatBring: (threadId, ids) => { check(); return getChats().bring(threadId, ids); },
        chatPendingBring: () => { check(); return getChats().pendingBring(); },
        chatCancelBring: () => { check(); return getChats().cancelBring(); },
        storyClockInfo: () => { check(); return storyClock.info(); },
        setManualStoryTime: (value, options) => { check(); return storyClock.setManual(value, options); },
        storyFriendsStatus: () => { check(); return getChats().storyFriendsStatus(speakers()); },
        chatTyping: threadId => { check(); return getChats().typing(threadId); },
        chatAskFriend: (threadId, text) => { check(); return getChats().askFriend(threadId, text); },
        chatSeesPictures: () => { check(); return getChats().seesPictures(); },
        contactBriefs: names => readContactBriefs(names),
        contactBrief: async name => { check(); const clean = String(name ?? '').trim(); if (!clean) return buildContactBrief({ name: '' }); const map = await readContactBriefs([clean]); return map[clean] || buildContactBrief({ name: clean }); },
        momentsRefresh: () => { check(); return getMomentsHost().refresh(); },
        wardrobeInspect: options => { check(); return getWardrobeHost().inspect(options); },
        wardrobeRecognizeBatch: ids => { check(); return getWardrobeHost().recognizeBatch(ids); },
        wardrobeRecognize: (id, options) => { check(); return getWardrobeHost().recognize(id, options); },
        wardrobeSuggest: options => { check(); return getWardrobeHost().suggest(options || {}); },
        wardrobeSaveOutfit: options => { check(); return getWardrobeHost().saveOutfit(options || {}); },
        wardrobeCardKey: () => { check(); const c = context(); return c?.groupId ? 'group:' + c.groupId : 'card:' + (c?.characters?.[c.characterId]?.avatar || c?.name2 || ''); },
        wardrobePresent: () => { check(); return getWardrobeHost().present(); },
        wardrobeStorySettings: enabled => { check(); return getWardrobeHost().storySettings(enabled); },
        wardrobeDrawItems: options => { check(); return getWardrobeHost().drawItems(options); },
        wardrobeDrawItem: options => { check(); return getWardrobeHost().drawItem(options || {}); },
        wardrobeTryOn: options => { check(); return getWardrobeHost().tryOn(options || {}); },
        generatorCard: () => { check(); return getGeneratorHost().cardInfo(); },
        generatorBusy: () => { check(); return getGeneratorHost().busy(); },
        generatorOpening: form => { check(); return getGeneratorHost().opening(form || {}); },
        generatorWriteOpening: (text, options) => { check(); return getGeneratorHost().writeOpening(text, options || {}); },
        generatorPersona: form => { check(); return getGeneratorHost().persona(form || {}); },
        generatorSavePersona: value => { check(); return getGeneratorHost().savePersona(value || {}); },
        generatorUsePersona: id => { check(); return getGeneratorHost().usePersona(id); },
        generatorDirections: form => { check(); return getGeneratorHost().directions(form || {}); },
        generatorSteer: direction => { check(); return getGeneratorHost().steer(direction || null); },
        generatorSteering: () => { check(); return getGeneratorHost().steering(); },
        generatorTheater: form => { check(); return getGeneratorHost().theater(form || {}); },
        generatorPlay: id => { check(); return getGeneratorHost().playTheater(id); },
        momentsReact: id => { check(); return getMomentsHost().react(id); },
        momentsReply: (id, commentId) => { check(); return getMomentsHost().reply(id, commentId); },
        momentsDrawImage: (id, allowPaid, tags) => { check(); return getMomentsHost().drawImage(id, { allowPaid, tags: typeof tags === 'string' ? tags : '' }); },
        momentsBring: id => { check(); return getMomentsHost().bring(id); },
        momentsPendingBring: () => { check(); return getMomentsHost().pendingBring(); },
        momentsCancelBring: () => { check(); return getMomentsHost().cancelBring(); },
        momentsBusy: () => { check(); return getMomentsHost().busy(); },
        forumRefresh: () => { check(); return getAppsHost().forumRefresh(); },
        forumReact: id => { check(); return getAppsHost().forumReact(id); },
        forumReply: (id, replyId) => { check(); return getAppsHost().forumReply(id, replyId); },
        forumDrawImage: (id, allowPaid, tags) => { check(); return getAppsHost().forumDrawImage(id, { allowPaid, tags: typeof tags === 'string' ? tags : '' }); },
        forumBusy: () => { check(); return getAppsHost().busy('forum'); },
        peekLook: (name, keep) => { check(); return getAppsHost().peekLook(name, { keep: keep === true }); },
        memoryTidy: threadId => { check(); return getMemoryHost().tidy(threadId, { force: true }); },
        memoryStatus: threadId => { check(); return getMemoryHost().status(threadId); },
        storyExactInfo: async preset => { check(); const { readStoryExact } = await import('./story-exact.js'); const r = await readStoryExact(context, { ...preset, lore: false }); return { available: r.available, reason: r.reason, presetName: r.presetName, entries: r.entries.map(e => ({ id: e.id, title: e.title, text: e.text.slice(0, 160) })) }; },
        storySources: () => { check(); return getMemoryHost().storySources(); },
        storyReady: async () => { check(); return Boolean(await ensureStoryHost('ui')); },
        storySnapshot: () => { check(); const h = currentStoryHost(); if (h) return h.snapshot(); const loader = getStoryLoader(); if (loader && !loader.isLoading()) { const snap = captureChatOwner(); loader.ensureLoaded({ reason: 'snapshot' }).then(() => { if (isSameChatOwner(snap)) getBackend()?.emit?.('story', { scope: 'all' }); }, () => {}); } return loader?.fallbackSnapshot() || { chatOpen: false, activated: false }; },
        storyActivate: mode => withStoryHostForChat('activate', h => h.activate(mode)),
        storyApplyMode: mode => withStoryHostForChat('apply_mode', h => h.applyMode(mode)),
        storyDisable: () => withStoryHostForChat('disable', h => h.disableForChat()),
        storyCarryOverNewChat: options => withStoryHostForChat('carry_over', h => h.carryOverToNewChat(options || {})),
        storyPackCarryOver: options => withStoryHostForChat('carry_over', h => h.packCarryOverCapsule(options || {})),
        storyApplyCarryOver: options => withStoryHostForChat('carry_over', h => h.applyCarryOverCapsule(options || {})),
        storyClearCarryOver: () => withStoryHostForChat('carry_over', h => h.clearCarryOverCapsule()),
        storySaveSettings: patch => withStoryHostForChat('settings', h => h.saveSettings(patch || {})),
        storySavePreset: options => withStoryHostForChat('preset', h => h.savePreset(options || {})),
        storyApplyPreset: options => withStoryHostForChat('preset', h => h.applyPreset(options || {})),
        storyDeletePreset: id => withStoryHostForChat('preset', h => h.deletePreset(String(id || ''))),
        storyScan: () => withStoryHostForChat('scan', h => h.scanNow()),
        storyPreviewGeneration: options => { check(); return currentStoryHost()?.previewGeneration(options || {}) || null; },
        storyGenerate: options => withStoryHostForChat('generate', h => h.generateSummary(options || {})),
        storyFetchModels: options => withStoryHostForChat('models', h => h.fetchModels(options || {})),
        storyPreviewTags: options => { check(); return currentStoryHost()?.previewTagRules(options) || null; },
        storySendPlan: () => { check(); return currentStoryHost()?.sendPlan() || ''; },
        storyTestModel: kind => withStoryHostForChat('test_model', h => h.testStoryModel(kind)),
        storyPreviewBackfill: options => { check(); return currentStoryHost()?.previewBackfill(options || {}) || null; },
        storyBackfill: options => withStoryHostForChat('backfill', h => h.backfill(options || {})),
        storyImportExternal: options => withStoryHostForChat('import', h => h.importExternalMemory(options || {})),
        storyReviewDraft: options => withStoryHostForChat('draft', h => h.reviewDraft(options || {})),
        storyQueueAction: options => withStoryHostForChat('queue', h => h.queueAction(options || {})),
        storyEditSummary: options => withStoryHostForChat('summary', h => h.editSummary(options || {})),
        storyDeleteSummary: options => withStoryHostForChat('summary', h => h.deleteSummary(options || {})),
        storyUndoSummary: () => withStoryHostForChat('summary', h => h.undoSummary()),
        storyHideFloors: options => withStoryHostForChat('hide_floors', h => h.hideFloors(options || {})),
        storyConsolidateFacts: options => withStoryHostForChat('facts', h => h.consolidateFacts(options || {})),
        storySaveFactCard: card => withStoryHostForChat('facts', h => h.saveFactCard(card || {})),
        storyDeleteFactCard: id => withStoryHostForChat('facts', h => h.deleteFactCard(String(id || ''))),
        storyMergeFactCards: (targetId, sourceId) => withStoryHostForChat('facts', h => h.mergeFactCards(String(targetId || ''), String(sourceId || ''))),
        storyResolveFactConflict: (id, choice) => withStoryHostForChat('facts', h => h.resolveFactConflict(String(id || ''), choice)),
        storyResolveAllFactConflicts: choice => withStoryHostForChat('facts', h => h.resolveAllFactConflicts(choice)),
        storyUndoFacts: () => withStoryHostForChat('facts', h => h.undoFacts()),
        storyFactCardHistory: id => { check(); return currentStoryHost()?.factCardHistory(String(id || '')) || []; },
        storyImportLegacyFacts: () => withStoryHostForChat('facts', h => h.importLegacyFacts()),
        storyVectorIndex: options => withStoryHostForChat('vector', h => h.vectorIndex(options || {})),
        storyVectorSearch: query => withStoryHostForChat('vector', h => h.vectorSearch(String(query || ''), { previewOnly: true })),
        storyLocalSearch: query => { check(); return currentStoryHost()?.localSearch(String(query || '')) || { query: String(query || ''), hits: [], localDirectSearch: true }; },
        storyGetCardDossier: id => { check(); return currentStoryHost()?.getCardDossier(String(id || '')) || null; },
        storyToggleArchiveBookmark: options => withStoryHostForChat('archive', h => h.toggleArchiveBookmark(options || {})),
        storySetArchiveMotif: options => withStoryHostForChat('archive', h => h.setArchiveMotif(options || {})),
        storyInspectPrompt: () => {
            check();
            const cap = contextCapture.getLastCapture();
            return currentStoryHost()?.inspectPrompt({
                rawPrompt: cap?.raw,
                capturedAt: cap?.at || 0,
                model: cap?.model || '',
                maxContext: cap?.maxContext || 0,
                worldInfoEntries: cap?.worldInfo || [],
                phonePrompts: contextCapture.collectPhonePrompts(),
            }) || null;
        },
        inspectContextXray: () => { check(); return contextCapture.inspectContextXray(); },
        storyGetFloor: floor => { check(); return currentStoryHost()?.getFloorExcerpt(Number(floor)) || null; },
        storyScrollFloor: floor => { check(); return Boolean(currentStoryHost()?.scrollToFloor(Number(floor))); },
        storyEconomyInspector: () => { check(); return currentStoryHost()?.getEconomyInspector() || null; },
        storyEconomyCommit: (input, options) => withStoryHostForChat('economy', h => h.commitEconomyAction(input || {}, options || {})),
        storyEconomyRetract: (eventId, options) => withStoryHostForChat('economy', h => h.retractEconomyEvent(String(eventId || ''), options || {})),
        storyEconomySetLock: (fieldKey, locked, options) => withStoryHostForChat('economy', h => h.setEconomyFieldLock(String(fieldKey || ''), locked !== false, options || {})),
        storyEconomyResolvePending: (pendingId, options) => withStoryHostForChat('economy', h => h.resolvePendingEconomyItem(String(pendingId || ''), options || {})),
        storyEconomyExport: () => { check(); return currentStoryHost()?.exportEconomyBackup() || null; },
        storyEconomyImport: payload => withStoryHostForChat('economy', h => h.importEconomyBackup(payload)),
        storyGetSummaryVeins: (hash, opts) => { check(); return currentStoryHost()?.getSummaryVeins(String(hash || ''), opts || {}) || null; },
        storyRejectVeinLink: (linkId, opts) => withStoryHostForChat('veins', h => h.rejectSummaryVeinLink(String(linkId || ''), opts || {})),
        storyCorrectVeinLink: (linkId, patch) => withStoryHostForChat('veins', h => h.correctSummaryVeinLink(String(linkId || ''), patch || {})),
        storyExportConfig: () => { check(); return currentStoryHost()?.exportConfig() || ''; },
        storyImportConfig: json => withStoryHostForChat('config', h => h.importConfig(json)),
        journalSnapshot: () => {
            check();
            const loader = getStoryLoader();
            if (loader && !loader.isLoaded() && !loader.isLoading() && loader.isActivated()) {
                const snap = captureChatOwner();
                loader.ensureIfActive('journal').then(loaded => {
                    if (loaded && isSameChatOwner(snap)) getBackend()?.emit?.('journal', { reason: 'story_loaded' });
                }, () => {});
            }
            return getJournalHost().snapshot();
        },
        journalSetAction: options => { check(); return getJournalHost().setAction(options || {}); },
        journalClearActions: () => { check(); return getJournalHost().clearActions(); },
        journalSaveManual: payload => { check(); return getJournalHost().saveManual(payload || {}); },
        journalDeleteManual: (kind, id) => { check(); return getJournalHost().deleteManual(String(kind || ''), String(id || '')); },
        journalSetItemPhoto: (name, photoId) => { check(); return getJournalHost().setItemPhoto(String(name || ''), String(photoId || '')); },
        journalSetChatSync: enabled => { check(); return getJournalHost().setChatSync(enabled !== false); },
        journalExtractFromStory: () => { check(); return getJournalHost().extractFromStory(); },
        journalCalendarSaveConfig: patch => { check(); return getJournalHost().calendarSaveConfig(patch || {}); },
        journalCalendarAdvance: opts => { check(); return getJournalHost().calendarAdvance(opts || {}); },
        journalCalendarSaveSchedule: item => { check(); return getJournalHost().calendarSaveSchedule(item || {}); },
        journalCalendarDeleteSchedule: id => { check(); return getJournalHost().calendarDeleteSchedule(String(id || '')); },
        journalCalendarToggleSchedule: id => { check(); return getJournalHost().calendarToggleSchedule(String(id || '')); },
        journalCalendarSavePlotline: item => { check(); return getJournalHost().calendarSavePlotline(item || {}); },
        journalCalendarDeletePlotline: id => { check(); return getJournalHost().calendarDeletePlotline(String(id || '')); },
        journalCalendarSaveInvite: item => { check(); return getJournalHost().calendarSaveInvite(item || {}); },
        journalCalendarUpdateInvite: (id, patch) => { check(); return getJournalHost().calendarUpdateInvite(String(id || ''), patch || {}); },
        journalCalendarDeleteInvite: id => { check(); return getJournalHost().calendarDeleteInvite(String(id || '')); },
        journalCalendarSaveDateNote: (dateKey, note) => { check(); return getJournalHost().calendarSaveDateNote(String(dateKey || ''), String(note || '')); },
        journalCalendarRollEvents: opts => { check(); return getJournalHost().calendarRollWorldEvents(opts || {}); },
        journalCalendarAiSetup: () => { check(); return getJournalHost().calendarAiSetup(); },
        journalJumpFloor: floor => { check(); return getJournalHost().jumpFloor(floor); },
        peekBusy: () => { check(); return getAppsHost().busy('peek'); },
        peekDraw: (name, index, allowPaid, options = {}) => { check(); return getAppsHost().peekDraw(name, index, { ...options, allowPaid: allowPaid === true }); },
        callStatus: () => { check(); return getCallHost().status(); },
        callDial: name => { check(); return getCallHost().dial(name); },
        callAnswer: () => { check(); return getCallHost().answer(); },
        callDecline: () => { check(); return getCallHost().decline(); },
        callHangup: () => { check(); return getCallHost().hangup(); },
        callSay: text => { check(); return getCallHost().say(text); },
        callReply: () => { check(); return getCallHost().reply(); },
        callRetry: () => { check(); return getCallHost().retry(); },
        callReplay: index => { check(); return getCallHost().replay(index); },
        callLevel: () => { check(); return getPlayer()?.sink?.loudness?.() ?? 0; },
        takeThread: () => { check(); return takeThread(); },
        takeApp: () => { check(); return takeApp(); },
        playFavorite: id => { check(); clearPlaybackMessage(); return api.playFavorite(id); },
        diagnose: () => { check(); return diagnose(); },
        tavernAvatars: () => { check(); return tavernAvatars(); },
        loreBooks: async options => { check(); return loreBooks(context, undefined, { full: options?.full === true, extra: Array.isArray(options?.extra) ? options.extra : [] }); },
        loreNames: async () => { check(); return loreNames(); },
        loreTry: async input => { check(); return getChats().loreTest(input && typeof input === 'object' ? input : {}); },
        panelFloating: () => { check(); return !!getPanel()?.classList.contains('floating'); },
        panelDrag: (phase, sx, sy) => { check(); return panelDrag(phase, sx, sy); },
        panelSize: () => { check(); return panelSize(); },
        panelFull: (on, src) => { check(); return panelFull(on, src); },
        panelSizeName: () => { check(); return getPanelSizeName(); },
        userName: () => { check(); return context()?.name1 || ''; },
        exportBackup: async (parts, options) => { check(); const manifest = await fetch(new URL('manifest.json', base)).then(r => r.ok ? r.json() : null).catch(() => null); return api.exportBackup(parts, manifest?.version || '', options); },
        vnStart: from => { check(); return getVnHost().open(from); },
        bedtimeCreate: form => { check(); return getBedtimeHost().create(form || {}); },
        bedtimeSource: (id, chapter) => { check(); return getBedtimeHost().source(id, chapter); },
        bedtimeRoles: () => { check(); return getBedtimeHost().roles(); },
        bedtimeStatus: () => { check(); return getBedtimeHost().status(); },
        bedtimePlay: (id, options) => { check(); return getBedtimeHost().play(id, options); },
        bedtimeMix: options => { check(); return getBedtimeHost().adjust(options); },
        bedtimeStop: () => { check(); return getBedtimeHost().stop(); },
        bedtimeAudio: id => { check(); return getBedtimeHost().audio(id); },
        bookInfo: () => { check(); return getBookHost().info(); },
        bookSource: (from, to) => { check(); return getBookHost().source(Number(from) || 0, to == null ? Infinity : Number(to)); },
        bookWrite: (system, user, options) => { check(); return getBookHost().write(system, user, options || {}); },
        bookMessages: () => { check(); return getBookHost().messages(); },
        bookReferences: options => { check(); return getBookHost().references(options || {}); },
        bookRead: (lines, onLine) => { check(); clearPlaybackMessage(); return getBookHost().read(Array.isArray(lines) ? structuredClone(lines) : [], { onLine: typeof onLine === 'function' ? onLine : null }); },
        bookSound: (kind, name) => { check(); return getBookHost().sound(String(kind || ''), String(name || '')); },
        bookSounds: () => { check(); return getBookHost().soundList(); },
        bookAudio: lines => { check(); return getBookHost().audio(Array.isArray(lines) ? structuredClone(lines) : []); },
        bookNarration: () => { check(); return getBookHost().narration(); },
        bookStage: (id, at) => { check(); return getBookHost().open(String(id || ''), Number(at) || 0); },
        gameStart: name => { check(); return openGame(String(name)); },
        biliDock: async payload => {
            check();
            const cloned = payload && typeof payload === 'object' ? structuredClone(payload) : {};
            const host = getBiliPlayerHost() || (typeof ensureBiliPlayerHost === 'function' ? await ensureBiliPlayerHost() : null);
            if (!isActive() || !host) return null;
            const snap = host.open(cloned) || null;
            const p = getPanel();
            if (snap?.open && p?.open && !p.classList.contains('floating')) p.close();
            return snap;
        },
        biliState: () => { check(); return getBiliPlayerHost()?.state() || null; },
        biliControl: (action, value) => { check(); return getBiliPlayerHost()?.control(String(action || ''), value) || null; },
        vnSprite: (name, blob, options) => { check(); const o = options || {}; return getVnHost().setSprite(name, blob, { look: String(o.look || ''), outfit: String(o.outfit || ''), seed: Number(o.seed), add: o.add === true, use: String(o.use || ''), drop: typeof o.drop === 'string' ? o.drop : '', mix: typeof o.mix === 'boolean' ? o.mix : undefined, dropOutfit: o.dropOutfit === true }); },
        vnWear: () => { check(); return getVnHost().wear(); },
        vnSetWear: (name, id) => { check(); return getVnHost().setWear(name, id); },
        vnMoveFile: (blob, options) => { check(); const o = options || {}; return getVnHost().setMoveFile(blob || null, { id: String(o.id || ''), ...(o.label != null ? { label: String(o.label) } : {}), ...(o.words != null ? { words: Array.isArray(o.words) ? o.words.map(String) : String(o.words) } : {}), remove: o.remove === true }); },
        vnModel: (name, blob, options) => { check(); const o = options || {}; return getVnHost().setModel(name, blob || null, { id: String(o.id || ''), ...(o.use !== undefined ? { use: String(o.use || '') } : {}), remove: o.remove === true, ...(o.frame != null ? { frame: String(o.frame) } : {}), ...(o.zoom != null ? { zoom: Number(o.zoom) } : {}), ...(o.lift != null ? { lift: Number(o.lift) } : {}), ...(o.map && typeof o.map === 'object' ? { map: structuredClone(o.map) } : {}), ...(Array.isArray(o.keep) ? { keep: o.keep.map(String) } : {}), ...(o.acts && typeof o.acts === 'object' ? { acts: structuredClone(o.acts) } : {}) }); },
        vnLastPick: name => { check(); return getVnHost().lastPick(String(name || '')); },
        tagText: (text, mode, wish) => { check(); if (!['translate', 'revise'].includes(mode)) throw Error('不认识的改法'); return getPictures().tagText(String(text || ''), mode, String(wish || '')); },
        noteError: text => { check(); remember(text, 'error'); },
    });
}
