// Pure inter-evidence conflict & state-relation classifier extracted from
// core/story/temporal/conflict-epistemic.js.
import { normalizeName } from '../facts/schema.js';
import { compareStoryTimeRanks } from './query-intent.js';

export const FACT_NATURES = Object.freeze({
    PERMANENT_EVENT: 'permanent_event',
    CURRENT_STATE: 'current_state',
    SUPERSEDED_STATE: 'superseded_state',
    PLAN_OR_PROMISE: 'plan_or_promise',
    RETRACTED_OR_NEGATED: 'retracted_or_negated',
    RUMOR_OR_SPECULATION: 'rumor_or_speculation',
    SUBJECTIVE_BELIEF: 'subjective_belief',
    DISPUTED_CONFLICT: 'disputed_conflict',
});

export const EVIDENCE_RELATIONS = Object.freeze({
    SUPPLEMENT: 'supplement',
    UPDATE: 'update',
    SUPERSEDE: 'supersede',
    REFUTE: 'refute',
    COEXIST: 'coexist',
    DIFFERENT_TIME: 'different_time',
    DIFFERENT_BELIEF: 'different_belief',
});

export const TEMPORAL_TAGS = Object.freeze({
    CURRENT_VALID: '当前有效',
    HISTORICAL: '历史状态',
    INVALIDATED: '已失效',
    UNCONFIRMED: '尚未证实',
    REFUTED: '已被反驳',
    CHARACTER_BELIEF: '角色认知',
    DISPUTED: '状态存在争议',
});

export function valuesIncompatible(a = '', b = '') {
    const na = normalizeName(a);
    const nb = normalizeName(b);
    if (!na || !nb) return false;
    if (na === nb) return false;
    if (na.includes(nb) || nb.includes(na)) return false;
    return true;
}

/**
 * Classifies the relationship between two state observations on the same entity.
 */
export function classifyEvidenceRelation(prevNode, nextNode) {
    if (!prevNode || !nextNode) {
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: nextNode || prevNode, loser: null, reason: 'single_node' };
    }

    // 1. Different attributes (e.g. owner vs holder, or attitude:A->B vs attitude:B->A) coexist cleanly.
    if (prevNode.attribute !== nextNode.attribute) {
        return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, reason: 'distinct_attribute' };
    }

    // 2. Different character beliefs coexist without overwriting objective truth or each other.
    if (prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF && nextNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF) {
        const holderA = normalizeName(prevNode.beliefHolder || '');
        const holderB = normalizeName(nextNode.beliefHolder || '');
        if (holderA && holderB && holderA !== holderB) {
            return { relation: EVIDENCE_RELATIONS.DIFFERENT_BELIEF, winner: null, loser: null, reason: 'distinct_belief_holder' };
        }
    }
    if ((prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF) !== (nextNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF)) {
        const obj = prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF ? nextNode : prevNode;
        const bel = prevNode.nature === FACT_NATURES.SUBJECTIVE_BELIEF ? prevNode : nextNode;
        if (obj.credibilityTier >= 3 && (obj.isExplicitRefutation || obj.isClarificationOrProof || valuesIncompatible(obj.value, bel.value))) {
            return { relation: EVIDENCE_RELATIONS.DIFFERENT_BELIEF, winner: obj, loser: bel, reason: 'objective_vs_belief' };
        }
        return { relation: EVIDENCE_RELATIONS.DIFFERENT_BELIEF, winner: obj, loser: bel, reason: 'coexisting_belief' };
    }

    // 3. User-locked fields are NEVER silently overwritten by automated observations.
    if (prevNode.userLocked && !nextNode.userLocked) {
        if (nextNode.credibilityTier >= 3 && valuesIncompatible(prevNode.value, nextNode.value)) {
            return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, disputed: true, reason: 'user_locked_preserved' };
        }
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, reason: 'user_locked_priority' };
    }

    // 4. Time-loop / timeline reset explicitly supersedes prior floors even if storyTime resets to Day 1!
    if (nextNode.isTimeReset && Number.isInteger(prevNode.sourceFloor) && Number.isInteger(nextNode.sourceFloor) && nextNode.sourceFloor > prevNode.sourceFloor) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'time_loop_reset' };
    }

    // 4b. Flashback / strictly earlier storyTime NEVER overwrites a newer present-time state.
    if (nextNode.isFlashback && !prevNode.isFlashback) {
        return { relation: EVIDENCE_RELATIONS.DIFFERENT_TIME, winner: prevNode, loser: nextNode, reason: 'flashback_does_not_overwrite_present' };
    }
    if (prevNode.isFlashback && !nextNode.isFlashback) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'present_state_supersedes_flashback' };
    }
    const timeCmp = compareStoryTimeRanks(prevNode.storyTimeRank, nextNode.storyTimeRank);
    if (timeCmp !== null && timeCmp > 0 && !nextNode.isClarificationOrProof) {
        return { relation: EVIDENCE_RELATIONS.DIFFERENT_TIME, winner: prevNode, loser: nextNode, reason: 'earlier_story_time_recollection' };
    }

    // 5. Unconfirmed rumor / speculation / dream / unexecuted plan NEVER overwrites verified truth.
    const prevLow = prevNode.credibilityTier <= 1 || prevNode.nature === FACT_NATURES.RUMOR_OR_SPECULATION || prevNode.nature === FACT_NATURES.PLAN_OR_PROMISE;
    const nextLow = nextNode.credibilityTier <= 1 || nextNode.nature === FACT_NATURES.RUMOR_OR_SPECULATION || nextNode.nature === FACT_NATURES.PLAN_OR_PROMISE;

    if (prevLow && !nextLow) {
        if (prevNode.nature === FACT_NATURES.PLAN_OR_PROMISE && nextNode.actionType === 'cancel') {
            return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'plan_cancelled' };
        }
        if (prevNode.nature === FACT_NATURES.PLAN_OR_PROMISE && nextNode.actionType !== 'cancel') {
            return { relation: EVIDENCE_RELATIONS.UPDATE, winner: nextNode, loser: prevNode, reason: 'plan_progressed_or_executed' };
        }
        if (nextNode.isExplicitRefutation || nextNode.isClarificationOrProof || valuesIncompatible(prevNode.value, nextNode.value)) {
            return { relation: EVIDENCE_RELATIONS.REFUTE, winner: nextNode, loser: prevNode, reason: 'verified_refutes_rumor_or_claim' };
        }
        return { relation: EVIDENCE_RELATIONS.UPDATE, winner: nextNode, loser: prevNode, reason: 'verified_confirms_claim' };
    }
    if (!prevLow && nextLow) {
        if (nextNode.nature === FACT_NATURES.PLAN_OR_PROMISE) {
            return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, reason: 'unexecuted_plan_does_not_overwrite_state' };
        }
        if (prevNode.isExplicitRefutation || prevNode.isClarificationOrProof || valuesIncompatible(prevNode.value, nextNode.value)) {
            return { relation: EVIDENCE_RELATIONS.REFUTE, winner: prevNode, loser: nextNode, reason: 'existing_verified_refutes_later_rumor' };
        }
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: prevNode, loser: null, reason: 'low_credibility_does_not_overwrite' };
    }

    // 6. Both verified / comparable credibility:
    if (!valuesIncompatible(prevNode.value, nextNode.value)) {
        return { relation: EVIDENCE_RELATIONS.SUPPLEMENT, winner: nextNode, loser: null, reason: 'corroborating_value' };
    }

    const laterInTimeForRefute = (timeCmp !== null && timeCmp < 0)
        || (Number.isInteger(prevNode.sourceFloor) && Number.isInteger(nextNode.sourceFloor) && nextNode.sourceFloor > prevNode.sourceFloor);
    if (nextNode.actionType === 'cancel' && nextNode.attribute === 'promise' && laterInTimeForRefute && (nextNode.credibilityTier || 0) >= 3) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'promise_cancelled' };
    }
    if (nextNode.isSelfCorrection || nextNode.isExplicitRefutation || nextNode.actionType === 'clarify' || nextNode.actionType === 'cancel') {
        return { relation: EVIDENCE_RELATIONS.REFUTE, winner: nextNode, loser: prevNode, reason: 'explicit_correction_or_refutation' };
    }
    if ((nextNode.credibilityTier || 0) >= 3
        && (nextNode.isClarificationOrProof || nextNode.isExplicitRefutation || nextNode.isSelfCorrection)
        && (prevNode.credibilityTier || 0) <= 2
        && prevNode.epistemicBasis === 'self_claim'
        && !(prevNode.isStateTransitionAction && laterInTimeForRefute && !nextNode.isExplicitRefutation && !nextNode.isSelfCorrection)) {
        return { relation: EVIDENCE_RELATIONS.REFUTE, winner: nextNode, loser: prevNode, reason: 'verified_proof_resolves_claim' };
    }

    if (prevNode.epistemicBasis === 'self_claim' && nextNode.epistemicBasis === 'self_claim'
        && prevNode.credibilityTier === 2 && nextNode.credibilityTier === 2
        && !nextNode.isSelfCorrection && !nextNode.userLocked) {
        return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, disputed: true, reason: 'unresolved_equal_claims_conflict' };
    }

    const laterInTime = (timeCmp !== null && timeCmp < 0)
        || (Number.isInteger(prevNode.sourceFloor) && Number.isInteger(nextNode.sourceFloor) && nextNode.sourceFloor > prevNode.sourceFloor);
    const hasExplicitTransitionAction = Boolean(nextNode.isStateTransitionAction || prevNode.isStateTransitionAction);

    if (laterInTime && hasExplicitTransitionAction) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'chronological_state_transition' };
    }

    if (prevNode.sourceOrigin === 'card_conflict' || nextNode.sourceOrigin === 'card_conflict' || (!hasExplicitTransitionAction && nextNode.attribute === 'fact')) {
        return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, disputed: true, reason: 'unresolved_equal_credibility_conflict' };
    }

    if (laterInTime) {
        return { relation: EVIDENCE_RELATIONS.SUPERSEDE, winner: nextNode, loser: prevNode, reason: 'later_verified_update' };
    }

    return { relation: EVIDENCE_RELATIONS.COEXIST, winner: null, loser: null, disputed: true, reason: 'ambiguous_order_conflict' };
}
