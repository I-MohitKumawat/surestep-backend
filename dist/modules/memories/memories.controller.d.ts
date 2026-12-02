/**
 * SureStep — modules/memories/memories.controller.ts
 */
import { Request, Response } from 'express';
export declare function uploadMemoryMedia(req: Request, res: Response): Promise<void>;
export declare function getMemoryMedia(req: Request, res: Response): Promise<void>;
export declare function deleteOrphanedMemoryMedia(req: Request, res: Response): Promise<void>;
export declare function getUnreadStatus(req: Request, res: Response): Promise<void>;
export declare function markViewed(req: Request, res: Response): Promise<void>;
export declare function createMemory(req: Request, res: Response): Promise<void>;
export declare function listMemories(req: Request, res: Response): Promise<void>;
export declare function getMemoryById(req: Request, res: Response): Promise<void>;
export declare function updateMemory(req: Request, res: Response): Promise<void>;
export declare function deleteMemory(req: Request, res: Response): Promise<void>;
export declare function recordActivity(req: Request, res: Response): Promise<void>;
export declare function listActivities(req: Request, res: Response): Promise<void>;
//# sourceMappingURL=memories.controller.d.ts.map