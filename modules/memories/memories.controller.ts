/**
 * SureStep — modules/memories/memories.controller.ts
 */

import { Request, Response } from 'express';
import { authoritativeMemoriesService } from './authoritative-memories.service';
import { ok, created } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import { patientMediaService } from '../media/patient-media.service';

export async function uploadMemoryMedia(req: Request, res: Response) {
  if (!req.file || !req.file.buffer) {
    throw new AppError('VALIDATION_ERROR', 'No media file provided', 400);
  }

  const rawType = String(req.body?.mediaType ?? req.body?.media_type ?? '')
    .trim()
    .toUpperCase();
  let expectedType: 'PHOTO' | 'VIDEO';
  if (rawType === 'PHOTO' || rawType === 'VIDEO') {
    expectedType = rawType;
  } else if (req.file.mimetype?.toLowerCase().startsWith('video/')) {
    expectedType = 'VIDEO';
  } else {
    expectedType = 'PHOTO';
  }

  const stored = await patientMediaService.uploadMemoryMedia(
    req.params.patientId,
    req.user!.id,
    expectedType,
    req.file.buffer,
    req.file.mimetype,
  );
  created(res, stored);
}

export async function getMemoryMedia(req: Request, res: Response) {
  const info = await patientMediaService.getMemoryMediaInfo(
    req.params.patientId,
    req.params.mediaId,
  );
  const totalSize = info.sizeBytes;
  const rangeHeader = req.headers.range;

  res.setHeader('Content-Type', info.mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('ETag', `"${info.sha256}"`);

  if (rangeHeader && totalSize > 0) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
    if (!match) {
      res.setHeader('Content-Range', `bytes */${totalSize}`);
      res.status(416).end();
      return;
    }

    let start = match[1] ? parseInt(match[1], 10) : 0;
    let end = match[2] ? parseInt(match[2], 10) : totalSize - 1;
    if (!match[1] && match[2]) {
      // Suffix range: bytes=-500
      const suffixLen = parseInt(match[2], 10);
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= totalSize || end < start) {
      res.setHeader('Content-Range', `bytes */${totalSize}`);
      res.status(416).end();
      return;
    }
    end = Math.min(end, totalSize - 1);

    const chunk = await patientMediaService.readMemoryMediaBytes(info, { start, end });
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(chunk.length));
    res.status(206).send(chunk);
    return;
  }

  const fullBuffer = await patientMediaService.readMemoryMediaBytes(info);
  res.setHeader('Content-Length', String(fullBuffer.length));
  res.status(200).send(fullBuffer);
}

export async function deleteOrphanedMemoryMedia(req: Request, res: Response) {
  const result = await patientMediaService.cleanupUnreferencedMemoryMedia(
    req.params.patientId,
    [req.params.mediaId],
  );
  ok(res, { mediaId: req.params.mediaId, deleted: result.deletedCount > 0 });
}

export async function getUnreadStatus(req: Request, res: Response) {
  const status = await authoritativeMemoriesService.getUnreadStatus(
    req.params.patientId,
    req.user!.id,
  );
  ok(res, status);
}

export async function markViewed(req: Request, res: Response) {
  const result = await authoritativeMemoriesService.markViewed(
    req.params.patientId,
    req.user!.id,
  );
  ok(res, result);
}

export async function createMemory(req: Request, res: Response) {
  const { patientId } = req.params;
  const memory = await authoritativeMemoriesService.createMemory(
    patientId,
    req.user!.id,
    req.body,
  );
  created(res, { memory });
}

export async function listMemories(req: Request, res: Response) {
  const { patientId } = req.params;
  const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 20;
  if (req.query.limit !== undefined && (!Number.isInteger(limitRaw) || limitRaw < 1)) {
    throw new AppError('VALIDATION_ERROR', 'limit must be a positive integer', 400);
  }
  const cursor = req.query.cursor as string | undefined;
  const personId = req.query.personId as string | undefined;

  const result = await authoritativeMemoriesService.getMemories(
    patientId,
    limitRaw,
    cursor,
    personId,
  );
  ok(res, result);
}

export async function getMemoryById(req: Request, res: Response) {
  const { patientId, memoryId } = req.params;
  const memory = await authoritativeMemoriesService.getMemoryById(patientId, memoryId);
  ok(res, { memory });
}

export async function updateMemory(req: Request, res: Response) {
  const { patientId, memoryId } = req.params;
  const memory = await authoritativeMemoriesService.updateMemory(patientId, memoryId, req.body);
  ok(res, { memory });
}

export async function deleteMemory(req: Request, res: Response) {
  const { patientId, memoryId } = req.params;
  const result = await authoritativeMemoriesService.deleteMemory(
    patientId,
    memoryId,
    req.user!.id,
  );
  ok(res, result);
}

export async function recordActivity(req: Request, res: Response) {
  const { patientId } = req.params;
  const { activity, deduplicated } = await authoritativeMemoriesService.recordActivityAttemptWithStatus(
    patientId,
    req.user!.id,
    req.body,
  );
  if (deduplicated) {
    ok(res, { activity, deduplicated: true });
    return;
  }
  created(res, { activity, deduplicated: false });
}

export async function listActivities(req: Request, res: Response) {
  const { patientId } = req.params;
  const limitRaw = req.query.limit !== undefined ? Number(req.query.limit) : 20;
  if (req.query.limit !== undefined && (!Number.isInteger(limitRaw) || limitRaw < 1)) {
    throw new AppError('VALIDATION_ERROR', 'limit must be a positive integer', 400);
  }
  const cursor = req.query.cursor as string | undefined;

  const result = await authoritativeMemoriesService.getActivityAttempts(patientId, limitRaw, cursor);
  ok(res, result);
}
