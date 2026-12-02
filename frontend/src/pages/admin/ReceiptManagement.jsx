import { useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { AdminPageHeader } from "../../components/admin/AdminPageHeader";
import { Button } from "../../components/common/Button";
import { EmptyState, Loading } from "../../components/common/Loading";
import { SearchBar } from "../../components/common/SearchBar";
import { StatusBadge } from "../../components/common/StatusBadge";
import { useReservations } from "../../hooks/useReservations";
import { formatPesoExact } from "../../utils/currencyUtils";
import { formatDateDisplay, formatDateTimeDisplay } from "../../utils/dateUtils";

function calcNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 1;
  const start = new Date(`${checkIn}T00:00:00`);
  const end = new Date(`${checkOut}T00:00:00`);
  const diff = Math.round((end - start) / (1000 * 60 * 60 * 24));
  return diff > 0 ? diff : 1;
}

function getRef(r) {
  return (
    r?.referenceNumber ||
    r?.reference_number ||
    `RES-${String(r?.id ?? "").padStart(4, "0")}`
  );
}

function getGuestName(r) {
  return r?.guestName || r?.guest_name || "Guest";
}

function getAccName(r) {
  return (
    r?.accommodationName ||
    r?.unit_name ||
    r?.room_number ||
    r?.cottage_name ||
    "Accommodation"
  );
}

function getStayType(r) {
  return r?.stayType || r?.stay_type || (r?.session ? "day_use" : "overnight");
}

function getCheckIn(r) {
  return r?.checkInDate || r?.check_in || "";
}

function getCheckOut(r) {
  return r?.checkOutDate || r?.check_out || getCheckIn(r);
}

function getBaseAmount(r) {
  return Number(r?.baseAmount ?? r?.base_total ?? 0);
}

function getServiceFee(r) {
  return Number(r?.serviceFee ?? r?.service_fee ?? 0);
}

function getTotalAmount(r) {
  const rentalsList = Array.isArray(r?.rentals) ? r.rentals : [];
  const rentalsSum = rentalsList.reduce(
    (sum, item) =>
      sum +
      Number(
        item?.subtotal ??
          Number(item?.price ?? item?.unitPrice ?? item?.unit_price ?? 0) *
            Number(item?.quantity || 0)
      ),
    0
  );
  return Number(
    r?.totalAmount ?? r?.total ?? getBaseAmount(r) + rentalsSum + getServiceFee(r)
  );
}

function getAmountPaid(r) {
  return Number(r?.amountPaid ?? r?.paidTotal ?? r?.paid_total ?? 0);
}

function getBalance(r) {
  const total = getTotalAmount(r);
  const paid = getAmountPaid(r);
  return Number(r?.balance ?? Math.max(0, total - paid));
}

function getPaymentStatus(r) {
  if (r?.paymentStatus || r?.payment_status) return r.paymentStatus || r.payment_status;
  const total = getTotalAmount(r);
  const balance = getBalance(r);
  if (total > 0 && balance <= 0) return "Paid";
  if (getAmountPaid(r) > 0) return "Partial";
  return "Unpaid";
}

const ReceiptManagement = () => {
  const { reservations, payments, settings, loading } = useReservations();
  const [search, setSearch] = useState("");
  const [selectedResId, setSelectedResId] = useState(null);

  const safeReservations = Array.isArray(reservations) ? reservations : [];
  const safePayments = Array.isArray(payments) ? payments : [];
  const safeSettings = settings || {};

  const filteredReservations = useMemo(() => {
    if (!search.trim()) return safeReservations;
    const q = search.toLowerCase();
    return safeReservations.filter(
      (r) =>
        String(getRef(r)).toLowerCase().includes(q) ||
        String(getGuestName(r)).toLowerCase().includes(q) ||
        String(getAccName(r)).toLowerCase().includes(q)
    );
  }, [safeReservations, search]);

  const activeReservation = useMemo(() => {
    if (selectedResId) {
      const found = filteredReservations.find((r) => String(r.id) === String(selectedResId));
      if (found) return found;
    }
    return filteredReservations[0] || null;
  }, [filteredReservations, selectedResId]);

  const activePayments = useMemo(() => {
    if (!activeReservation) return [];
    return safePayments.filter(
      (p) => String(p?.reservationId ?? p?.reservation_id) === String(activeReservation.id)
    );
  }, [safePayments, activeReservation]);

  if (loading) return <Loading />;

  const activeCheckIn = activeReservation ? getCheckIn(activeReservation) : "";
  const activeCheckOut = activeReservation ? getCheckOut(activeReservation) : "";
  const activeStayType = activeReservation ? getStayType(activeReservation) : "overnight";
  const activeNights = activeReservation
    ? activeReservation.nights ?? calcNights(activeCheckIn, activeCheckOut)
    : 1;
  const activeRentals = Array.isArray(activeReservation?.rentals)
    ? activeReservation.rentals
    : [];
  const activeBase = activeReservation ? getBaseAmount(activeReservation) : 0;
  const activeFee = activeReservation ? getServiceFee(activeReservation) : 0;
  const activeTotal = activeReservation ? getTotalAmount(activeReservation) : 0;
  const activePaid = activeReservation ? getAmountPaid(activeReservation) : 0;
  const activeBalance = activeReservation ? getBalance(activeReservation) : 0;

  return (
    <div className="space-y-6">
      <div className="no-print">
        <AdminPageHeader
          title="Receipt Management"
          subtitle="Generate and print official reservation receipts with guest details, itemized charges, and payment history."
          action={
            activeReservation ? (
              <Button onClick={() => window.print()}>
                <Printer className="w-4 h-4" />
                <span>Print Receipt</span>
              </Button>
            ) : (
              void 0
            )
          }
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Reservation Picker */}
        <div className="lg:col-span-4 space-y-3 no-print">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Find reservation or guest..."
          />
          <div className="bg-white border border-[#DCE5E3] rounded-xl divide-y divide-[#EEF2F1] max-h-[600px] overflow-y-auto">
            {filteredReservations.length === 0 ? (
              <p className="p-4 text-xs text-[#5A6D6B]">No matching reservations.</p>
            ) : (
              filteredReservations.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedResId(r.id)}
                  className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                    activeReservation?.id === r.id ? "bg-[#EDF3F1]" : "hover:bg-[#F7FAF9]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono-num font-semibold text-[#143E3B]">
                      {getRef(r)}
                    </span>
                    <StatusBadge status={getPaymentStatus(r)} />
                  </div>
                  <p className="mt-1 text-xs font-medium text-[#152423]">{getGuestName(r)}</p>
                  <p className="text-[11px] text-[#5A6D6B]">
                    {getAccName(r)} · {formatPesoExact(getTotalAmount(r))}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Right Printable Official Receipt */}
        <div className="lg:col-span-8">
          {!activeReservation ? (
            <EmptyState title="Select a reservation to view its receipt" />
          ) : (
            <div className="bg-white border border-[#DCE5E3] rounded-xl p-6 sm:p-8 print-container space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[#DCE5E3] pb-5">
                <div>
                  <h2 className="text-xl font-bold text-[#143E3B] uppercase tracking-tight">
                    {safeSettings.resortName || "Luckystar Resort"}
                  </h2>
                  <p className="text-xs text-[#5A6D6B] mt-0.5">{safeSettings.address || ""}</p>
                  <p className="text-xs text-[#5A6D6B] tabular-nums">
                    {[safeSettings.phone, safeSettings.email].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="sm:text-right">
                  <p className="text-xs font-medium text-[#5A6D6B]">OFFICIAL RESERVATION RECEIPT</p>
                  <p className="text-lg font-bold font-mono-num text-[#152423]">
                    {getRef(activeReservation)}
                  </p>
                  <p className="text-xs text-[#5A6D6B] tabular-nums">
                    Issued: {formatDateDisplay(new Date().toISOString().split("T")[0])}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-[#F7FAF9] border border-[#E8EEEC] space-y-1">
                  <p className="font-semibold text-[#152423]">Billed Guest</p>
                  <p className="text-sm font-medium text-[#152423]">
                    {getGuestName(activeReservation)}
                  </p>
                  <p className="text-[#5A6D6B]">
                    {activeReservation.guestEmail || activeReservation.guest_email || ""}
                  </p>
                  <p className="text-[#5A6D6B] tabular-nums">
                    {activeReservation.guestPhone || activeReservation.guest_phone || ""}
                  </p>
                </div>
                <div className="p-3.5 rounded-lg bg-[#F7FAF9] border border-[#E8EEEC] space-y-1">
                  <p className="font-semibold text-[#152423]">Accommodation & Schedule</p>
                  <p className="text-sm font-medium text-[#152423]">
                    {getAccName(activeReservation)}
                  </p>
                  <p className="text-[#5A6D6B] tabular-nums">
                    {activeStayType === "overnight"
                      ? `${activeCheckIn ? formatDateDisplay(activeCheckIn) : "—"} → ${
                          activeCheckOut ? formatDateDisplay(activeCheckOut) : "—"
                        } (${activeNights} night(s))`
                      : `${activeCheckIn ? formatDateDisplay(activeCheckIn) : "—"}${
                          activeReservation.session ? ` · ${activeReservation.session} Session` : ""
                        }`}
                  </p>
                  <p className="text-[#5A6D6B]">
                    Guests: {activeReservation.guestCount ?? activeReservation.guest_count ?? 1}
                  </p>
                </div>
              </div>

              {/* Charges Table */}
              <div>
                <h3 className="text-xs font-semibold text-[#152423] mb-2">Itemized Charges</h3>
                <table className="w-full text-xs border border-[#DCE5E3] rounded-lg overflow-hidden">
                  <thead className="bg-[#F7FAF9] border-b border-[#DCE5E3]">
                    <tr>
                      <th className="px-3.5 py-2.5 text-left font-semibold">Description</th>
                      <th className="px-3.5 py-2.5 text-right font-semibold">Qty</th>
                      <th className="px-3.5 py-2.5 text-right font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2F1]">
                    <tr>
                      <td className="px-3.5 py-2.5">
                        {getAccName(activeReservation)} (
                        {activeStayType === "overnight"
                          ? `${activeNights} night(s)`
                          : `${activeReservation.session || "Day-Use"}`}
                        )
                      </td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums">
                        {activeStayType === "overnight" ? activeNights : 1}
                      </td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums font-medium">
                        {formatPesoExact(activeBase)}
                      </td>
                    </tr>
                    {activeRentals.map((ren, idx) => {
                      const qty = Number(ren?.quantity || 1);
                      const unit = Number(
                        ren?.price ?? ren?.unitPrice ?? ren?.unit_price ?? 0
                      );
                      const subtotal = Number(ren?.subtotal ?? unit * qty);
                      return (
                        <tr key={ren?.rentalId || ren?.id || idx}>
                          <td className="px-3.5 py-2.5">
                            {ren?.name || ren?.item_name || "Rental"}
                          </td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums">{qty}</td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums font-medium">
                            {formatPesoExact(subtotal)}
                          </td>
                        </tr>
                      );
                    })}
                    <tr>
                      <td className="px-3.5 py-2.5">Resort & Service Fee</td>
                      <td className="px-3.5 py-2.5 text-right">1</td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums font-medium">
                        {formatPesoExact(activeFee)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Payment History */}
              <div>
                <h3 className="text-xs font-semibold text-[#152423] mb-2">Payment History</h3>
                {activePayments.length === 0 ? (
                  <p className="text-xs text-[#5A6D6B]">
                    No payments recorded for this reservation.
                  </p>
                ) : (
                  <table className="w-full text-xs border border-[#DCE5E3]">
                    <thead className="bg-[#F7FAF9] border-b border-[#DCE5E3]">
                      <tr>
                        <th className="px-3.5 py-2 text-left font-semibold">Receipt #</th>
                        <th className="px-3.5 py-2 text-left font-semibold">Method</th>
                        <th className="px-3.5 py-2 text-left font-semibold">Date</th>
                        <th className="px-3.5 py-2 text-left font-semibold">Status</th>
                        <th className="px-3.5 py-2 text-right font-semibold">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF2F1]">
                      {activePayments.map((p) => {
                        const created = p?.createdAt || p?.created_at;
                        return (
                          <tr key={p.id}>
                            <td className="px-3.5 py-2 font-mono-num">
                              {p?.receiptNumber || p?.receipt_number || `RCP-${p.id}`}
                            </td>
                            <td className="px-3.5 py-2">
                              {p?.method} ({p?.paymentType || p?.payment_type || "Payment"})
                            </td>
                            <td className="px-3.5 py-2 tabular-nums">
                              {created ? formatDateTimeDisplay(created) : "—"}
                            </td>
                            <td className="px-3.5 py-2">{p?.status}</td>
                            <td className="px-3.5 py-2 text-right tabular-nums font-medium">
                              {formatPesoExact(p?.amount || 0)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Totals */}
              <div className="border-t border-[#DCE5E3] pt-4 flex flex-col items-end space-y-1 text-sm">
                <div className="w-full max-w-xs flex justify-between text-xs">
                  <span className="text-[#5A6D6B]">Total Reservation Amount</span>
                  <span className="font-semibold tabular-nums">
                    {formatPesoExact(activeTotal)}
                  </span>
                </div>
                <div className="w-full max-w-xs flex justify-between text-xs">
                  <span className="text-[#5A6D6B]">Total Approved Paid</span>
                  <span className="font-semibold text-emerald-800 tabular-nums">
                    {formatPesoExact(activePaid)}
                  </span>
                </div>
                <div className="w-full max-w-xs flex justify-between pt-2 border-t border-[#DCE5E3] text-base font-bold text-[#143E3B]">
                  <span>Remaining Balance</span>
                  <span className="tabular-nums">{formatPesoExact(activeBalance)}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export { ReceiptManagement };