import React, { useState } from 'react';
import { useEscape } from '../common/UI.tsx';
import { X, Calendar, User, Building2, CreditCard, Printer } from 'lucide-react';
import { StatusBadge } from '../common/StatusBadge.tsx';
import { cancellationSummary } from '../../lib/requestCancel.ts';
import { formatRupiah, formatDateIndo } from '../../lib/format.ts';
import { PrintableTransactionA4 } from './PrintableTransactionA4.tsx';

interface TransactionDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  type: 'incoming' | 'outgoing';
  data: any;
}

export const TransactionDetailModal: React.FC<TransactionDetailModalProps> = ({
  isOpen,
  onClose,
  type,
  data,
}) => {
  const [showPrintA4, setShowPrintA4] = useState(false);

  useEscape(isOpen && !showPrintA4, onClose);

  if (!isOpen || !data) return null;

  const isIncoming = type === 'incoming';
  const isCancelled = !isIncoming && data?.status === 'Cancelled';

  return (
    <>
      <div className="hd-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/40 backdrop-blur-xs">
        <div
          className="hd-dialog bg-white w-full max-w-2xl rounded-xl border border-[#E2E8F0] overflow-hidden flex flex-col max-h-[94vh] sm:max-h-[90vh]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal Header */}
          <div className="flex items-center justify-between px-3.5 sm:px-6 py-2.5 sm:py-4 border-b border-[#E2E8F0]">
            <div>
              <div className="flex items-center space-x-1.5 sm:space-x-3">
                <span className="text-sm sm:text-xl font-bold text-[#1E293B] truncate">
                  {isIncoming ? data.transactionCode : data.requestCode}
                </span>
                <StatusBadge
                  status={isIncoming ? 'Incoming' : data.status || 'Pending'}
                />
              </div>
              <p className="text-[11px] sm:text-xs text-[#64748B] mt-0.5">
                {isIncoming ? 'Detail Transaksi Barang Masuk' : 'Detail Transaksi Permintaan Barang'}
              </p>
            </div>
            <div className="flex items-center space-x-1.5 sm:space-x-2">
              {!isCancelled && <button
                id="btn-print-a4-modal-header"
                onClick={() => setShowPrintA4(true)}
                className="inline-flex items-center space-x-1 px-2.5 py-1.5 sm:px-3 sm:py-1.5 bg-[#F0002B] hover:bg-[#D80027] text-white text-[11px] sm:text-xs font-bold rounded-[8px] sm:rounded-xl  transition-all"
                title="Cetak format kertas A4"
              >
                <Printer className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                <span className="hidden sm:inline">Cetak A4</span>
              </button>}
              <button
                id="close-transaction-modal"
                onClick={onClose} aria-label="Tutup"
                className="inline-flex items-center justify-center max-sm:min-h-[44px] max-sm:min-w-[44px] p-1 sm:p-2 text-[#64748B] hover:text-[#1E293B] rounded-full hover:bg-[#F8FAFC] transition-colors"
              >
                <X className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            </div>
          </div>

        {/* Modal Body / Metadata Header */}
        <div className="p-3 sm:p-6 overflow-y-auto space-y-3 sm:space-y-4">
          {isCancelled && (
            <div role="status" className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-[11px] text-[#475569]">
              <p className="font-bold text-[#1E293B]">Request dibatalkan</p>
              {data.cancellation && <p className="mt-0.5">{cancellationSummary(data.cancellation)}</p>}
              {data.cancellation?.reason && <p className="mt-0.5">Alasan: {data.cancellation.reason}</p>}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4 p-2.5 sm:p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
            <div>
              <span className="text-[11px] sm:text-[11px] text-[#64748B] block font-semibold">
                Tanggal
              </span>
              <div className="flex items-center space-x-1 sm:space-x-1.5 mt-0.5 sm:mt-1 text-[11px] sm:text-sm font-medium text-[#1E293B]">
                <Calendar className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                <span className="truncate">{formatDateIndo(isIncoming ? data.transactionDate : data.requestDate)}</span>
              </div>
            </div>

            <div>
              <span className="text-[11px] sm:text-[11px] text-[#64748B] block font-semibold">
                {isIncoming ? 'Vendor' : 'Pemohon'}
              </span>
              <div className="flex items-center space-x-1 sm:space-x-1.5 mt-0.5 sm:mt-1 text-[11px] sm:text-sm font-medium text-[#1E293B]">
                {isIncoming ? (
                  <>
                    <Building2 className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                    <span className="truncate">{data.vendorName || data.vendorCode}</span>
                  </>
                ) : (
                  <>
                    <User className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                    <span className="truncate">{data.requesterName}</span>
                  </>
                )}
              </div>
            </div>

            <div>
              <span className="text-[11px] sm:text-[11px] text-[#64748B] block font-semibold">
                Pembayaran
              </span>
              <div className="flex items-center space-x-1 sm:space-x-1.5 mt-0.5 sm:mt-1 text-[11px] sm:text-sm font-medium text-[#1E293B]">
                <CreditCard className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                <span>{data.paymentMethod || 'Transfer'}</span>
              </div>
            </div>

            <div>
              <span className="text-[11px] sm:text-[11px] text-[#64748B] block font-semibold">
                Total Nominal
              </span>
              <span className="mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold text-[#F0002B] block truncate">
                {formatRupiah(isIncoming ? data.totalAmount : data.totalApprovedAmount || data.totalAmount)}
              </span>
            </div>
          </div>

          {/* Items Section */}
          <div>
            <h4 className="text-[11px] sm:text-sm font-bold text-[#1E293B] mb-1.5 sm:mb-3">
              Daftar Barang ({data.items?.length || 0} Barang)
            </h4>

            <div className="border border-[#E2E8F0] rounded-xl overflow-hidden overflow-x-auto">
              <table className="w-full text-left border-collapse text-[11px] sm:text-xs min-w-[280px]">
                <thead>
                  <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#64748B] font-semibold">
                    <th className="py-2 px-2.5 sm:py-3 sm:px-4">Nama Barang &amp; Vendor</th>
                    {isIncoming ? (
                      <>
                        <th className="py-2 px-2 sm:py-3 sm:px-4 text-center">Qty</th>
                        <th className="py-2 px-2 sm:py-3 sm:px-4 text-right">Harga Beli / Item</th>
                        <th className="py-2 px-2.5 sm:py-3 sm:px-4 text-right">Subtotal</th>
                        <th className="py-2 px-2.5 sm:py-3 sm:px-4 text-right text-[#15803D]">
                          Rata-Rata Setelah Transaksi
                        </th>
                      </>
                    ) : (
                      <>
                        <th className="py-2 px-2 sm:py-3 sm:px-4 text-center">Diminta</th>
                        <th className="py-2 px-2 sm:py-3 sm:px-4 text-center">Disetujui</th>
                        <th className="py-2 px-2 sm:py-3 sm:px-4 text-right">Harga</th>
                        <th className="py-2 px-2 sm:py-3 sm:px-4 text-center">Status</th>
                        <th className="py-2 px-2.5 sm:py-3 sm:px-4 text-right">Subtotal</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {data.items && data.items.length > 0 ? (
                    data.items.map((it: any, idx: number) => {
                      if (isIncoming) {
                        return (
                          <tr key={idx} className="hover:bg-[#F8FAFC]/60">
                            <td className="py-2.5 px-2.5 sm:py-3 sm:px-4">
                              <div className="font-semibold text-[#1E293B]">{it.itemName}</div>
                              <div className="text-[11px] text-[#64748B]">
                                Vendor:{' '}
                                <span className="font-medium text-[#1E293B]">
                                  {it.vendorName || data.vendorName || '-'}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-2 sm:py-3 sm:px-4 text-center font-mono font-bold text-[#1E293B]">
                              {it.quantity} pcs
                            </td>
                            <td className="py-2.5 px-2 sm:py-3 sm:px-4 text-right font-mono text-[#64748B]">
                              {formatRupiah(it.price)}/item
                            </td>
                            <td className="py-2.5 px-2.5 sm:py-3 sm:px-4 text-right font-mono font-semibold text-[#1E293B]">
                              {formatRupiah(it.subtotal || it.quantity * it.price)}
                            </td>
                            <td className="py-2.5 px-2.5 sm:py-3 sm:px-4 text-right font-mono font-bold text-[#15803D] bg-emerald-50/40">
                              {it.avgCostAfter && it.avgCostAfter > 0
                                ? `${formatRupiah(it.avgCostAfter)}/item`
                                : formatRupiah(it.price)}
                            </td>
                          </tr>
                        );
                      }

                      // Outgoing / Request item
                      const isApproved = it.status === 'Approved';
                      const effectiveQty = isApproved ? it.approvedQuantity : it.requestedQuantity;
                      const subtotal = effectiveQty * it.price;

                      return (
                        <tr key={idx} className="hover:bg-[#F8FAFC]/60">
                          <td className="py-2 px-2.5 sm:py-3 sm:px-4 font-semibold text-[#1E293B]">
                            {it.itemName}
                          </td>
                          <td className="py-2 px-2 sm:py-3 sm:px-4 text-center text-[#1E293B]">
                            {it.requestedQuantity} pcs
                          </td>
                          <td className="py-2 px-2 sm:py-3 sm:px-4 text-center font-medium text-[#15803D]">
                            {it.approvedQuantity || 0} pcs
                          </td>
                          <td className="py-2 px-2 sm:py-3 sm:px-4 text-right text-[#64748B]">
                            {formatRupiah(it.price)}
                          </td>
                          <td className="py-2 px-2 sm:py-3 sm:px-4 text-center">
                            <StatusBadge status={it.status} />
                          </td>
                          <td className="py-2 px-2.5 sm:py-3 sm:px-4 text-right font-semibold text-[#1E293B]">
                            {formatRupiah(subtotal)}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={isIncoming ? 5 : 6} className="py-6 text-center text-[#64748B]">
                        Tidak ada barang di dalam transaksi ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-3.5 sm:px-6 py-2.5 sm:py-4 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-between">
          {!isCancelled ? <button
            id="btn-print-a4-modal-footer"
            onClick={() => setShowPrintA4(true)}
            className="inline-flex items-center space-x-1 sm:space-x-1.5 px-3 py-1.5 sm:px-4 sm:py-2 bg-[#F0002B] hover:bg-[#D80027] text-white font-bold text-[11px] sm:text-xs rounded-[8px] sm:rounded-xl  transition-all cursor-pointer"
          >
            <Printer className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
            <span>Cetak Dokumen A4</span>
          </button> : <span />}

          <button
            onClick={onClose}
            className="px-3.5 py-1.5 sm:px-5 sm:py-2 bg-white hover:bg-gray-50 text-[#1E293B] font-medium text-[11px] sm:text-xs rounded-[8px] sm:rounded-xl border border-[#E2E8F0] transition-colors"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>

    {showPrintA4 && (
      <PrintableTransactionA4
        isOpen={showPrintA4}
        onClose={() => setShowPrintA4(false)}
        type={type}
        data={data}
      />
    )}
  </>
  );
};
