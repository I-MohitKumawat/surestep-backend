"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ACTIVITY_REGISTRY = void 0;
exports.getActivityRegistryEntry = getActivityRegistryEntry;
exports.assertValidLinkedActivityId = assertValidLinkedActivityId;
const AppError_1 = require("../errors/AppError");
exports.ACTIVITY_REGISTRY = [
    { id: 'memory-match', title: 'Match the pairs', category: 'games', activityType: 'MEMORY_MATCH' },
    { id: 'word-search', title: 'Make a word', category: 'games', activityType: 'WORD_GAME' },
    { id: 'jigsaw-puzzle', title: 'Number puzzle', category: 'games', activityType: 'PUZZLE' },
    { id: 'sit-and-step', title: 'Seated steps', category: 'workout', activityType: 'GENTLE_MOVEMENT' },
    { id: 'spin-and-strengthen', title: 'Arm circles', category: 'workout', activityType: 'GENTLE_MOVEMENT' },
    { id: 'neck-relief', title: 'Gentle neck movement', category: 'workout', activityType: 'GENTLE_MOVEMENT' },
    { id: 'music-listen', title: 'Listen to music', category: 'relaxing', activityType: 'MUSIC_LISTEN' },
    { id: 'meditation', title: 'Quiet moments', category: 'relaxing', activityType: 'QUIET_REFLECTION' },
    { id: 'breathing-exercise', title: 'Breathe and relax', category: 'relaxing', activityType: 'BREATHING_GUIDE' },
];
const ACTIVITY_REGISTRY_MAP = new Map(exports.ACTIVITY_REGISTRY.map((entry) => [entry.id, entry]));
function getActivityRegistryEntry(id) {
    if (!id || typeof id !== 'string')
        return null;
    return ACTIVITY_REGISTRY_MAP.get(id.trim()) ?? null;
}
function assertValidLinkedActivityId(value) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new AppError_1.AppError('VALIDATION_ERROR', 'linkedActivityId must be a valid activity identifier from the activity registry', 400);
    }
    const clean = value.trim();
    if (!ACTIVITY_REGISTRY_MAP.has(clean)) {
        throw new AppError_1.AppError('VALIDATION_ERROR', `Unsupported activity identifier "${clean}". Valid IDs: ${exports.ACTIVITY_REGISTRY.map((a) => a.id).join(', ')}`, 400);
    }
    return clean;
}
//# sourceMappingURL=activityRegistry.js.map