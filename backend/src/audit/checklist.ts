// Daily outlet audit: the checklist, the grades and how a report is scored.
// Pure, so the frontend form and the backend validation use the same list.

export type AuditGrade = 'A' | 'B' | 'C' | 'D';
export type AuditShift = 'PAGI' | 'SIANG' | 'MALAM';
export type AuditResult = 'SIAP_BUKA' | 'PERLU_DIBERSIHKAN' | 'PERALATAN_RUSAK';

export const AUDIT_SECTIONS: { code: string; title: string; items: string[] }[] = [
  { code: 'A', title: 'Peralatan Goreng', items: [
    'Wajan / Deep Fryer bersih, tidak berkerak',
    'Minyak goreng bersih, tidak hitam / bau',
    'Termometer berfungsi',
    'Saringan / serok bersih',
  ] },
  { code: 'B', title: 'Peralatan Marinasi & Tepung', items: [
    'Baskom / ember marinasi bersih & tertutup',
    'Baskom tepung bersih, tidak lembab',
    'Sendok / capit / penjepit lengkap & bersih',
    'Timbangan berfungsi & bersih',
  ] },
  { code: 'C', title: 'Peralatan Saji & Kasir', items: [
    'Nampan / tray bersih',
    'Etalase / warmer bersih & hangat',
    'Kemasan / dus / kertas minyak cukup',
    'Saus, sambal, tisu, plastik lengkap',
  ] },
  { code: 'D', title: 'Kebersihan Area', items: [
    'Lantai dapur kering, tidak licin / berminyak',
    'Meja kerja bersih, bebas sisa tepung',
    'Dinding & kompor bebas minyak',
    'Tempat sampah tertutup & tidak penuh',
    'Saluran air tidak mampet / bau',
  ] },
  { code: 'E', title: 'Peralatan Kebersihan Diri', items: [
    'Sabun cuci tangan tersedia',
    'Sarung tangan, apron, topi bucket bersih',
    'Celemek / lap bersih tersedia',
  ] },
  { code: 'F', title: 'Kelengkapan Stok Peralatan', items: [
    'Gas / tabung cukup',
    'Stok plastik, tisu, sarung tangan cukup',
    'Stok sabun & spons cuci cukup',
    'Alat pemadam / P3K tersedia',
  ] },
];

// A checklist format: categories in order, each with its points in order.
// The default format is the Point Checking list above; Auditors can make others.
export type AuditSection = { code: string; title: string; items: string[] };
export type AuditItem = { code: string; section: string; sectionTitle: string; label: string };
// Every point with a code from its position: A1 … F4.
export const itemsOf = (sections: AuditSection[]): AuditItem[] => sections.flatMap(section => section.items.map((label, index) => ({
  code: `${section.code}${index + 1}`, section: section.code, sectionTitle: section.title, label,
})));
export const AUDIT_ITEMS = itemsOf(AUDIT_SECTIONS);
export const DEFAULT_FORMAT_NAME = 'Point Checking Harian Outlet';
const SECTION_CODES = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Checks a format sent by the editor and gives each category its letter by
// position (first category A, second B …).
export function validateFormat(input: any): { name: string; description: string; sections: AuditSection[] } {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 150) throw new AuditValidationError('Nama format wajib diisi (maksimal 150 karakter).');
  const description = typeof input?.description === 'string' ? input.description.trim() : '';
  if (description.length > 500) throw new AuditValidationError('Keterangan format maksimal 500 karakter.');
  const raw = Array.isArray(input?.sections) ? input.sections : [];
  if (!raw.length) throw new AuditValidationError('Format harus punya minimal satu kategori.');
  if (raw.length > SECTION_CODES.length) throw new AuditValidationError(`Format maksimal ${SECTION_CODES.length} kategori.`);
  const sections = raw.map((section: any, index: number) => {
    const title = typeof section?.title === 'string' ? section.title.trim() : '';
    if (!title || title.length > 150) throw new AuditValidationError(`Judul kategori ${index + 1} wajib diisi (maksimal 150 karakter).`);
    const items = (Array.isArray(section?.items) ? section.items : []).map((item: unknown) => typeof item === 'string' ? item.trim() : '');
    if (!items.length) throw new AuditValidationError(`Kategori "${title}" harus punya minimal satu poin pemeriksaan.`);
    if (items.length > 99) throw new AuditValidationError(`Kategori "${title}" maksimal 99 poin.`);
    items.forEach((item: string, i: number) => { if (!item || item.length > 255) throw new AuditValidationError(`Poin ${i + 1} di kategori "${title}" wajib diisi (maksimal 255 karakter).`); });
    return { code: SECTION_CODES[index], title, items };
  });
  return { name, description, sections };
}

// A grade is a range; a point counts as the middle of its range when averaged.
export const AUDIT_GRADES: Record<AuditGrade, { label: string; range: string; min: number; score: number }> = {
  A: { label: 'Sangat Baik', range: '90–100', min: 90, score: 95 },
  B: { label: 'Baik', range: '80–89', min: 80, score: 85 },
  C: { label: 'Cukup', range: '60–79', min: 60, score: 70 },
  D: { label: 'Buruk', range: '0–59', min: 0, score: 30 },
};
export const AUDIT_SHIFTS: Record<AuditShift, string> = { PAGI: 'Pagi', SIANG: 'Siang', MALAM: 'Malam' };
export const AUDIT_RESULTS: Record<AuditResult, string> = { SIAP_BUKA: 'Siap Buka', PERLU_DIBERSIHKAN: 'Perlu Dibersihkan', PERALATAN_RUSAK: 'Ada Peralatan Rusak' };

export const gradeOf = (score: number): AuditGrade => score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 60 ? 'C' : 'D';
// Status of the audit from its final grade.
export const AUDIT_STATUS: Record<AuditGrade, string> = { A: 'Lulus', B: 'Lulus', C: 'Perlu Perbaikan', D: 'Tidak Lulus' };

export function scoreAudit(grades: AuditGrade[]) {
  const total = grades.reduce((sum, grade) => sum + AUDIT_GRADES[grade].score, 0);
  const finalScore = grades.length ? Math.round((total / grades.length) * 100) / 100 : 0;
  const grade = gradeOf(finalScore);
  return { finalScore, grade, status: AUDIT_STATUS[grade] };
}

export type AuditDraft = {
  outletId: number; auditDate: string; shift: AuditShift; officerName: string;
  items: { code: string; grade: AuditGrade; note: string }[];
  result: AuditResult; resultNotes: string; checkedBy: string; staffName: string;
};

export class AuditValidationError extends Error {}
const text = (value: unknown, field: string, max: number, required: boolean) => {
  const clean = typeof value === 'string' ? value.trim() : value == null ? '' : null;
  if (clean === null || clean.length > max) throw new AuditValidationError(`${field} tidak valid (maksimal ${max} karakter).`);
  if (required && !clean) throw new AuditValidationError(`${field} wajib diisi.`);
  return clean;
};

// Checks a submitted report against the points of its format: every point
// graded once, known values only.
export function validateAudit(input: any, points: { code: string; label: string }[] = AUDIT_ITEMS): AuditDraft {
  const outletId = Number(input?.outletId);
  if (!Number.isSafeInteger(outletId) || outletId <= 0) throw new AuditValidationError('Pilih outlet.');
  const auditDate = String(input?.auditDate ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(auditDate) || new Date(`${auditDate}T00:00:00Z`).toISOString().slice(0, 10) !== auditDate) throw new AuditValidationError('Tanggal audit tidak valid.');
  const shift = String(input?.shift ?? '') as AuditShift;
  if (!Object.hasOwn(AUDIT_SHIFTS, shift)) throw new AuditValidationError('Pilih shift Pagi, Siang, atau Malam.');
  const result = String(input?.result ?? '') as AuditResult;
  if (!Object.hasOwn(AUDIT_RESULTS, result)) throw new AuditValidationError('Pilih hasil audit.');
  const given = new Map<string, any>();
  for (const row of Array.isArray(input?.items) ? input.items : []) given.set(String(row?.code), row);
  const items = points.map(item => {
    const row = given.get(item.code);
    const grade = String(row?.grade ?? '') as AuditGrade;
    if (!Object.hasOwn(AUDIT_GRADES, grade)) throw new AuditValidationError(`Poin ${item.code} (${item.label}) belum diberi nilai.`);
    return { code: item.code, grade, note: text(row?.note, `Catatan poin ${item.code}`, 500, false) };
  });
  if (given.size !== points.length || [...given.keys()].some(code => !points.some(item => item.code === code))) throw new AuditValidationError('Isi checklist tidak sesuai daftar poin audit.');
  return {
    outletId, auditDate, shift, items, result,
    officerName: text(input?.officerName, 'Nama petugas', 120, true),
    resultNotes: text(input?.resultNotes, 'Catatan / peralatan rusak', 2000, result === 'PERALATAN_RUSAK'),
    checkedBy: text(input?.checkedBy, 'Diperiksa oleh', 120, true),
    staffName: text(input?.staffName, 'Petugas', 120, true),
  };
}
