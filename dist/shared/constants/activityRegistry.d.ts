export interface ActivityRegistryEntry {
    id: string;
    title: string;
    category: 'games' | 'workout' | 'relaxing';
    activityType: 'MEMORY_MATCH' | 'WORD_GAME' | 'PUZZLE' | 'GENTLE_MOVEMENT' | 'MUSIC_LISTEN' | 'QUIET_REFLECTION' | 'BREATHING_GUIDE';
}
export declare const ACTIVITY_REGISTRY: ReadonlyArray<ActivityRegistryEntry>;
export declare function getActivityRegistryEntry(id?: string | null): ActivityRegistryEntry | null;
export declare function assertValidLinkedActivityId(value: unknown): string;
//# sourceMappingURL=activityRegistry.d.ts.map