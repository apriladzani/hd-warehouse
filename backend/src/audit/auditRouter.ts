import { Router, type Request, type Response } from 'express';
import { AUDIT_GRADES, AUDIT_RESULTS, AUDIT_SHIFTS, AUDIT_STATUS, AuditValidationError } from './checklist.ts';
import { AuditConflictError, AuditNotFoundError, activateFormat, activeFormat, auditDashboard, auditOutlets, auditRanking, createAuditReport, createFormat, deleteAuditReport, deleteFormat,
  getAuditReport, getFormat, listAuditReports, listFormats, parseAuditFilter, updateAuditReport, updateFormat } from './auditRepository.ts';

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
    if (error instanceof AuditNotFoundError) { res.status(404).json({ error: error.message }); return; }
    console.error('[audit]', error instanceof Error ? error.message : error);
    res.status(500).json({ error: fallback });
  };

  router.get('/meta', async (_req, res) => {
    try { res.json({ format: await activeFormat(), grades: AUDIT_GRADES, shifts: AUDIT_SHIFTS, results: AUDIT_RESULTS, status: AUDIT_STATUS, outlets: await auditOutlets() }); }
    catch (error) { fail(res, error, 'Data form audit gagal dimuat.'); }
  });
  router.post('/reports', async (req, res) => {
    try {
      const auditor = res.locals.auditor;
      const report = await createAuditReport(req.body, { id: Number(auditor.id), name: String(auditor.name) });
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
  const idOf = (req: Request) => { const id = Number(req.params.id); if (!Number.isSafeInteger(id) || id <= 0) throw new AuditNotFoundError('Data tidak ditemukan.'); return id; };
  const actorOf = (res: Response) => ({ id: Number(res.locals.auditor.id), name: String(res.locals.auditor.name) });
  router.put('/reports/:id', async (req, res) => {
    try { res.json({ report: await updateAuditReport(idOf(req), req.body, actorOf(res)) }); }
    catch (error) { fail(res, error, 'Perubahan laporan gagal disimpan.'); }
  });
  router.delete('/reports/:id', async (req, res) => {
    try { res.json(await deleteAuditReport(idOf(req), actorOf(res))); }
    catch (error) { fail(res, error, 'Laporan gagal dihapus.'); }
  });

  // Checklist formats.
  router.get('/formats', async (_req, res) => {
    try { res.json({ formats: await listFormats() }); } catch (error) { fail(res, error, 'Format audit gagal dimuat.'); }
  });
  router.get('/formats/:id', async (req, res) => {
    try { res.json({ format: await getFormat(idOf(req)) }); } catch (error) { fail(res, error, 'Format audit gagal dimuat.'); }
  });
  router.post('/formats', async (req, res) => {
    try { res.status(201).json({ format: await createFormat(req.body, actorOf(res)) }); } catch (error) { fail(res, error, 'Format audit gagal disimpan.'); }
  });
  router.put('/formats/:id', async (req, res) => {
    try { res.json({ format: await updateFormat(idOf(req), req.body, actorOf(res)) }); } catch (error) { fail(res, error, 'Format audit gagal disimpan.'); }
  });
  router.post('/formats/:id/activate', async (req, res) => {
    try { res.json({ format: await activateFormat(idOf(req), actorOf(res)) }); } catch (error) { fail(res, error, 'Format audit gagal diaktifkan.'); }
  });
  router.delete('/formats/:id', async (req, res) => {
    try { res.json(await deleteFormat(idOf(req))); } catch (error) { fail(res, error, 'Format audit gagal dihapus.'); }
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
