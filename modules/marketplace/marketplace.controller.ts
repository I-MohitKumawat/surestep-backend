import { Request, Response } from 'express';
import { z } from 'zod';
import { created, ok } from '../../shared/utils/response';
import { AppError } from '../../shared/errors/AppError';
import * as saSvc from './servicesAndAvailability.service';
import * as reqOppSvc from './requirementsAndOpportunities.service';

const UuidSchema = z.string().uuid({ message: 'Invalid UUID format' });

function parseUuidParam(raw: unknown, label: string): string {
  const res = UuidSchema.safeParse(raw);
  if (!res.success) {
    throw new AppError('VALIDATION_ERROR', `Invalid ${label} UUID format`, 422);
  }
  return res.data;
}

// ─── Caregiver Services (/api/v1/caregiver/services/*) ────────────────────────

export async function listMyServices(req: Request, res: Response): Promise<void> {
  const includeArchived =
    req.query.includeArchived === 'true' || req.query.includeArchived === '1';
  const services = await saSvc.listMyServices(req.user!.id, includeArchived);
  ok(res, { services });
}

export async function getMyService(req: Request, res: Response): Promise<void> {
  const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
  const service = await saSvc.getMyServiceById(req.user!.id, serviceId);
  ok(res, { service });
}

export async function createService(req: Request, res: Response): Promise<void> {
  const service = await saSvc.createCaregiverService(req.user!.id, req.body);
  created(res, { service });
}

export async function updateService(req: Request, res: Response): Promise<void> {
  const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
  const service = await saSvc.updateCaregiverService(req.user!.id, serviceId, req.body);
  ok(res, { service });
}

export async function publishService(req: Request, res: Response): Promise<void> {
  const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
  const service = await saSvc.publishCaregiverService(req.user!.id, serviceId, req.body);
  ok(res, { service });
}

export async function archiveService(req: Request, res: Response): Promise<void> {
  const serviceId = parseUuidParam(req.params.serviceId, 'serviceId');
  const result = await saSvc.archiveCaregiverService(req.user!.id, serviceId);
  ok(res, result);
}

// ─── Caregiver Availability (/api/v1/caregiver/availability/*) ───────────────

export async function getMyAvailability(req: Request, res: Response): Promise<void> {
  const availability = await saSvc.getCaregiverAvailability(req.user!.id);
  ok(res, { availability });
}

export async function putMyAvailability(req: Request, res: Response): Promise<void> {
  const availability = await saSvc.putCaregiverAvailability(req.user!.id, req.body);
  ok(res, { availability });
}

// ─── Care Requirements (/api/v1/marketplace/requirements/*) ───────────────────

export async function createRequirement(req: Request, res: Response): Promise<void> {
  const requirement = await reqOppSvc.createCareRequirement(req.user!, req.body);
  created(res, { requirement });
}

export async function listMyRequirements(req: Request, res: Response): Promise<void> {
  const result = await reqOppSvc.listMyCareRequirements(req.user!, req.query);
  ok(res, result);
}

export async function getMyRequirement(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const requirement = await reqOppSvc.getMyCareRequirementById(req.user!, requirementId);
  ok(res, { requirement });
}

export async function updateRequirement(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const requirement = await reqOppSvc.updateCareRequirement(req.user!, requirementId, req.body);
  ok(res, { requirement });
}

export async function publishRequirement(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const requirement = await reqOppSvc.publishCareRequirement(req.user!, requirementId, req.body);
  ok(res, { requirement });
}

export async function pauseRequirement(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const requirement = await reqOppSvc.pauseCareRequirement(req.user!, requirementId);
  ok(res, { requirement });
}

export async function closeRequirement(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const requirement = await reqOppSvc.closeCareRequirement(req.user!, requirementId, req.body);
  ok(res, { requirement });
}

// ─── Opportunities & Saved Bookmarks (/api/v1/marketplace/opportunities/*) ────

export async function searchOpportunities(req: Request, res: Response): Promise<void> {
  const result = await reqOppSvc.searchOpportunities(req.user!, req.query);
  ok(res, result);
}

export async function listSavedOpportunities(req: Request, res: Response): Promise<void> {
  const result = await reqOppSvc.listSavedOpportunities(req.user!, req.query);
  ok(res, result);
}

export async function getOpportunityById(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const opportunity = await reqOppSvc.getOpportunityById(req.user!, requirementId);
  ok(res, { opportunity });
}

export async function saveOpportunity(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const result = await reqOppSvc.saveOpportunity(req.user!, requirementId);
  ok(res, result);
}

export async function removeSavedOpportunity(req: Request, res: Response): Promise<void> {
  const requirementId = parseUuidParam(req.params.requirementId, 'requirementId');
  const result = await reqOppSvc.removeSavedOpportunity(req.user!, requirementId);
  ok(res, result);
}

// ─── Marketplace Reporting (/api/v1/marketplace/reports) ──────────────────────

export async function createMarketplaceReport(req: Request, res: Response): Promise<void> {
  const result = await reqOppSvc.createMarketplaceReport(req.user!, req.body);
  created(res, result);
}
