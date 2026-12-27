import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Copy, Pencil, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { Button, StateMessage, useEscape } from '../components/common/UI.tsx';
import { auditApi, dateTimeText, Panel, type AuditFormat } from './AuditWorkspace.tsx';

type Draft = { id: number | null; name: string; description: string; sections: { title: string; items: string[] }[] };
const move = <T,>(list: T[], from: number, to: number) => { if (to < 0 || to >= list.length) return list; const copy = [...list]; const [item] = copy.splice(from, 1); copy.splice(to, 0, item); return copy; };
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Editor of one format: name, categories and their points, in order.
export function FormatEditor({ draft, onChange, onSave, onCancel, saving, error, usedBy }: { draft: Draft; onChange: (draft: Draft) => void; onSave: () => void; onCancel: () => void; saving: boolean; error: string; usedBy: number }) {
  const setSection = (index: number, patch: Partial<Draft['sections'][number]>) => onChange({ ...draft, sections: draft.sections.map((s, i) => i === index ? { ...s, ...patch } : s) });
  return <form className="au-format-editor" onSubmit={e => { e.preventDefault(); onSave(); }}>
    {usedBy > 0 && <p className="fn-notice">Format ini sudah dipakai {usedBy} laporan. Perubahan hanya berlaku untuk laporan baru; laporan lama tetap memakai isi checklist saat diisi.</p>}
    <div className="au-grid au-grid--2">
      <label>Nama format *<input required maxLength={150} className="hd-input" value={draft.name} onChange={e => onChange({ ...draft, name: e.target.value })} placeholder="Contoh: Point Checking Harian Outlet" /></label>
      <label>Keterangan<input maxLength={500} className="hd-input" value={draft.description} onChange={e => onChange({ ...draft, description: e.target.value })} /></label>
    </div>
    <ol className="au-format-sections">
      {draft.sections.map((section, si) => <li key={si} className="au-format-section">
        <div className="au-format-row">
          <span className="au-format-code">{LETTERS[si]}</span>
          <input required maxLength={150} className="hd-input" aria-label={`Judul kategori ${LETTERS[si]}`} value={section.title} onChange={e => setSection(si, { title: e.target.value })} placeholder="Judul kategori, contoh: Peralatan Goreng" />
          <div className="fn-actions">
            <Button variant="ghost" aria-label={`Naikkan kategori ${LETTERS[si]}`} disabled={si === 0} onClick={() => onChange({ ...draft, sections: move(draft.sections, si, si - 1) })}><ArrowUp size={14} /></Button>
            <Button variant="ghost" aria-label={`Turunkan kategori ${LETTERS[si]}`} disabled={si === draft.sections.length - 1} onClick={() => onChange({ ...draft, sections: move(draft.sections, si, si + 1) })}><ArrowDown size={14} /></Button>
            <Button variant="ghost" aria-label={`Hapus kategori ${LETTERS[si]}`} disabled={draft.sections.length === 1} onClick={() => onChange({ ...draft, sections: draft.sections.filter((_, i) => i !== si) })}><Trash2 size={14} /></Button>
          </div>
        </div>
        <ol className="au-format-items">
          {section.items.map((item, ii) => <li key={ii} className="au-format-row">
            <span className="au-format-no">{LETTERS[si]}{ii + 1}</span>
            <input required maxLength={255} className="hd-input" aria-label={`Poin ${LETTERS[si]}${ii + 1}`} value={item} onChange={e => setSection(si, { items: section.items.map((x, i) => i === ii ? e.target.value : x) })} placeholder="Poin pemeriksaan" />
            <div className="fn-actions">
              <Button variant="ghost" aria-label={`Naikkan poin ${LETTERS[si]}${ii + 1}`} disabled={ii === 0} onClick={() => setSection(si, { items: move(section.items, ii, ii - 1) })}><ArrowUp size={14} /></Button>
              <Button variant="ghost" aria-label={`Turunkan poin ${LETTERS[si]}${ii + 1}`} disabled={ii === section.items.length - 1} onClick={() => setSection(si, { items: move(section.items, ii, ii + 1) })}><ArrowDown size={14} /></Button>
              <Button variant="ghost" aria-label={`Hapus poin ${LETTERS[si]}${ii + 1}`} disabled={section.items.length === 1} onClick={() => setSection(si, { items: section.items.filter((_, i) => i !== ii) })}><Trash2 size={14} /></Button>
            </div>
          </li>)}
        </ol>
        <Button variant="ghost" onClick={() => setSection(si, { items: [...section.items, ''] })}><Plus size={14} />Tambah poin</Button>
      </li>)}
    </ol>
    <Button disabled={draft.sections.length >= LETTERS.length} onClick={() => onChange({ ...draft, sections: [...draft.sections, { title: '', items: [''] }] })}><Plus size={14} />Tambah kategori</Button>
    {error && <StateMessage kind="error">{error}</StateMessage>}
    <div className="fn-actions fn-actions--end"><Button onClick={onCancel}><X size={14} />Batal</Button><Button type="submit" variant="primary" disabled={saving}><Save size={14} />{saving ? 'Menyimpan…' : 'Simpan format'}</Button></div>
  </form>;
}

export function AuditFormats() {
  const [formats, setFormats] = useState<AuditFormat[] | null>(null), [error, setError] = useState(''), [message, setMessage] = useState(''), [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null), [saving, setSaving] = useState(false), [draftError, setDraftError] = useState('');
  const [removing, setRemoving] = useState<AuditFormat | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; auditApi<{ formats: AuditFormat[] }>('/formats').then(d => { if (active) { setFormats(d.formats); setError(''); } }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [revision]);
  const open = (format: AuditFormat | null, copy = false) => {
    setDraftError(''); setMessage('');
    setDraft(format ? { id: copy ? null : format.id, name: copy ? `${format.name} (salinan)` : format.name, description: format.description, sections: format.sections.map(s => ({ title: s.title, items: [...s.items] })) }
      : { id: null, name: '', description: '', sections: [{ title: '', items: [''] }] });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const save = async () => {
    if (!draft) return;
    setSaving(true); setDraftError('');
    try {
      const body = JSON.stringify({ name: draft.name, description: draft.description, sections: draft.sections });
      const { format } = await auditApi<{ format: AuditFormat }>(draft.id ? `/formats/${draft.id}` : '/formats', { method: draft.id ? 'PUT' : 'POST', body });
      setMessage(`Format "${format.name}" disimpan.`); setDraft(null); setRevision(v => v + 1);
    } catch (e) { setDraftError(e instanceof Error ? e.message : 'Format gagal disimpan.'); } finally { setSaving(false); }
  };
  const act = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(''); setMessage('');
    try { await action(); setMessage(done); setRemoving(null); setRevision(v => v + 1); } catch (e) { setError(e instanceof Error ? e.message : 'Gagal.'); } finally { setBusy(false); }
  };
  useEscape(Boolean(removing) && !busy, () => setRemoving(null));
  const editing = draft && formats?.find(f => f.id === draft.id);

  return <div className="fn-workspace">
    <header className="fn-heading"><div><h1 className="sr-only">Format Checklist</h1><p className="fn-muted">Format aktif dipakai Form Audit. Laporan yang sudah tersimpan menyimpan salinan checklist-nya sendiri, jadi mengubah format tidak mengubah laporan lama.</p></div>
      <div className="fn-actions"><Button onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} />Muat ulang</Button>{!draft && <Button variant="primary" onClick={() => open(null)}><Plus size={14} />Buat format</Button>}</div></header>
    {message && <p className="fn-notice" role="status"><CheckCircle2 size={16} />{message}</p>}
    {error && <StateMessage kind="error">{error}</StateMessage>}
    {draft && <Panel title={draft.id ? `Edit format: ${editing?.name ?? ''}` : 'Format baru'}><FormatEditor draft={draft} onChange={setDraft} onSave={() => void save()} onCancel={() => setDraft(null)} saving={saving} error={draftError} usedBy={editing?.reportCount ?? 0} /></Panel>}
    {!formats && !error && <StateMessage kind="loading">Memuat format…</StateMessage>}
    {formats && <Panel title={`Format tersedia (${formats.length})`}>{formats.length ? <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Nama format</th><th>Status</th><th className="fn-right">Kategori</th><th className="fn-right">Poin</th><th className="fn-right">Dipakai</th><th>Terakhir diubah</th><th>Aksi</th></tr></thead><tbody>
      {formats.map(f => <tr key={f.id}><th scope="row" className="fn-wrap">{f.name}{f.description && <span className="fn-formula" style={{ display: 'block' }}>{f.description}</span>}</th>
        <td>{f.isActive ? <span className="fn-status fn-status--available">Aktif</span> : <span className="fn-muted">Tidak aktif</span>}</td>
        <td className="fn-right">{f.sections.length}</td><td className="fn-right">{f.itemCount}</td><td className="fn-right">{f.reportCount} laporan</td>
        <td>{f.updatedAt ? `${dateTimeText(f.updatedAt)} · ${f.updatedByName}` : `${dateTimeText(f.createdAt)} · ${f.createdByName ?? '—'}`}</td>
        <td><div className="fn-actions au-row-actions">
          <Button variant="ghost" aria-label={`Edit ${f.name}`} title="Edit" disabled={busy} onClick={() => open(f)}><Pencil size={14} /></Button>
          <Button variant="ghost" aria-label={`Salin ${f.name}`} title="Salin jadi format baru" disabled={busy} onClick={() => open(f, true)}><Copy size={14} /></Button>
          {!f.isActive && <Button disabled={busy} onClick={() => void act(() => auditApi(`/formats/${f.id}/activate`, { method: 'POST' }), `Format "${f.name}" sekarang aktif.`)}>Aktifkan</Button>}
          <Button variant="ghost" aria-label={`Hapus ${f.name}`} disabled={busy || f.isActive || f.reportCount > 0} title={f.isActive ? 'Format aktif tidak dapat dihapus' : f.reportCount ? 'Sudah dipakai laporan' : 'Hapus format'} onClick={() => setRemoving(f)}><Trash2 size={14} /></Button>
        </div></td></tr>)}
    </tbody></table></div> : <StateMessage>Belum ada format.</StateMessage>}</Panel>}
    {removing && <div className="fn-modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) setRemoving(null); }}>
      <section role="alertdialog" aria-modal="true" aria-labelledby="au-format-delete" className="fn-modal hd-surface"><header className="fn-panel-heading"><h2 id="au-format-delete">Hapus format?</h2></header>
        <div className="fn-modal-body"><p>Format <strong>{removing.name}</strong> ({removing.itemCount} poin) belum dipakai laporan mana pun dan akan dihapus.</p>
          <div className="fn-actions fn-actions--end"><Button disabled={busy} onClick={() => setRemoving(null)}>Batal</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => auditApi(`/formats/${removing.id}`, { method: 'DELETE' }), `Format "${removing.name}" dihapus.`)}><Trash2 size={14} />Hapus format</Button></div></div>
      </section></div>}
  </div>;
}
