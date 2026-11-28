import { Router, type Request, type Response } from 'express';
import { AUDIT_GRADES, AUDIT_RESULTS, AUDIT_SECTIONS, AUDIT_SHIFTS, AUDIT_STATUS, AuditValidationError, validateAudit } from './checklist.ts';
import { AuditConflictError, auditDashboard, auditOutlets, auditRanking, createAuditReport, getAuditReport, listAuditReports, parseAuditFilter } from './auditRepository.ts';

type Identity = (req: Request) => Promise<{ id: number; name: string; role: string } | null>;

// Daily outlet audit, AUDITOR role only (mounted at /api/audit). The same
// session cookie as every other role; other roles get 403.
export function createAuditRouter(identity: Identity) {
  const router = Router();
  router.use(async (req, res, next) => {
    try {
      const user = await identity(req);
      if (!user) { res.status(401).json({ error: 'Sesi login tidak tersedia atau berakhir. Silakan login kembali.' }); return; }
      if (user.role !== 'AUDITOR') { res.status(403).json({ error: 'Akses audit hanya untuk role Auditor.' }); return; }
      res.locals.auditor = user;
      res.setHeader('Cache-Control', 'no-store');
      next();
    } catch (error) { next(error); }
  });
  const fail = (res: Response, error: unknown, fallback: string) => {
    if (error instanceof AuditValidationError) { res.status(400).json({ error: error.message }); return; }
    if (error instanceof AuditConflictError) { res.status(409).json({ error: error.message }); return; }
    console.error('[audit]', error instanceof Error ? error.message : error);
    res.status(500).json({ error: fallback });
  };

  router.get('/meta', async (_req, res) => {
    try { res.json({ sections: AUDIT_SECTIONS, grades: AUDIT_GRADES, shifts: AUDIT_SHIFTS, results: AUDIT_RESULTS, status: AUDIT_STATUS, outlets: await auditOutlets() }); }
    catch (error) { fail(res, error, 'Data form audit gagal dimuat.'); }
  });
  router.post('/reports', async (req, res) => {
    try {
      const auditor = res.locals.auditor;
      const report = await createAuditReport(validateAudit(req.body), { id: Number(auditor.id), name: String(auditor.name) });
      res.status(201).json({ report });
    } catch (error) { fail(res, error, 'Laporan audit gagal disimpan.'); }
  });
  router.get('/reports', async (req, res) => {
    try { res.json({ reports: await listAuditReports(parseAuditFilter(req.query as Record<string, unknown>)) }); }
    catch (error) { fail(res, error, 'Riwayat audit gagal dimuat.'); }
  });
  router.get('/reports/:id', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const report = Number.isSafeInteger(id) && id > 0 ? await getAuditReport(id) : null;
      if (!report) { res.status(404).json({ error: 'Laporan audit tidak ditemukan.' }); return; }
      res.json({ report });
    } catch (error) { fail(res, error, 'Detail audit gagal dimuat.'); }
  });
  router.get('/dashboard', async (req, res) => {
    try { res.json(await auditDashboard(parseAuditFilter(req.query as Record<string, unknown>))); }
    catch (error) { fail(res, error, 'Dashboard audit gagal dimuat.'); }
  });
  router.get('/ranking', async (req, res) => {
    try { res.json({ ranking: await auditRanking(parseAuditFilter(req.query as Record<string, unknown>)) }); }
    catch (error) { fail(res, error, 'Ranking outlet gagal dimuat.'); }
  });
  return router;
}
