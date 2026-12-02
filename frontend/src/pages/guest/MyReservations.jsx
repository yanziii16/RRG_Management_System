import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../components/common/Button";
import { ConfirmDialog } from "../../components/common/ConfirmDialog";
import { EmptyState, Loading } from "../../components/common/Loading";
import { SafeImage } from "../../components/common/SafeImage";
import { StatusBadge } from "../../components/common/StatusBadge";
import { useNotification } from "../../context/NotificationContext";
import { useReservations } from "../../hooks/useReservations";
import { extractErrorMessage } from "../../services/api";
import { reservationService } from "../../services/reservationService";
import { formatPesoExact } from "../../utils/currencyUtils";
import { formatDateDisplay, formatDateTimeDisplay } from "../../utils/dateUtils";

const CANCELLABLE_STATUSES = new Set([
  "pending",
  "confirmed",
  "reserved",
  "awaiting_payment",
  "unpaid",
]);

function normalizeStatus(status) {
  return String(status || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function calcNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 1;
  const start = new Date(`${checkIn}T00:00:00`);
  const end = new Date(`${checkOut}T00:00:00`);
  const diff = Math.round((end - start) / (1000 * 60 * 60 * 24));
  return diff > 0 ? diff : 1;
}

function getRef(r) {
  return (
    r.referenceNumber ||
    r.reference_number ||
    `RES-${String(r.id).padStart(4, "0")}`
  );
}

function getAccName(r) {
  return (
    r.accommodationName ||
    r.unit_name ||
    r.room_number ||
    r.cottage_name ||
    "Accommodation"
  );
}

function getAccId(r) {
  return r.accommodationId ?? r.accommodation_id ?? r.room_id ?? r.cottage_id ?? null;
}

function getStayType(r) {
  return r.stayType || r.stay_type || (r.session ? "day_use" : "overnight");
}

function getCheckIn(r) {
  return r.checkInDate || r.check_in || "";
}

function getCheckOut(r) {
  return r.checkOutDate || r.check_out || getCheckIn(r);
}

function getTotal(r) {
  return Number(r.totalAmount ?? r.total ?? 0);
}

function getApprovedPaidFromList(reservation, allPayments) {
  if (!reservation || !Array.isArray(allPayments)) return null;
  const resPayments = allPayments.filter(
    (p) => Number(p.reservationId ?? p.reservation_id) === Number(reservation.id)
  );
  if (resPayments.length === 0) return null;

  return resPayments
    .filter((p) => normalizeStatus(p.status) === "approved")
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
}

function getPaid(r, allPayments = []) {
  const computedApproved = getApprovedPaidFromList(r, allPayments);
  if (computedApproved !== null) return computedApproved;
  return Number(r.amountPaid ?? r.paidTotal ?? r.paid_total ?? 0);
}

function getBalance(r, allPayments = []) {
  const total = getTotal(r);
  const paid = getPaid(r, allPayments);
  return Math.max(0, Number((total - paid).toFixed(2)));
}

function getPaymentStatus(r, allPayments = []) {
  const resStatus = normalizeStatus(r?.status);
  if (["cancelled", "canceled", "rejected"].includes(resStatus)) {
    return getPaid(r, allPayments) > 0 ? "Partial" : "Unpaid";
  }

  if (r.paymentStatus || r.payment_status) return r.paymentStatus || r.payment_status;
  const total = getTotal(r);
  const paid = getPaid(r, allPayments);
  const balance = getBalance(r, allPayments);
  if (total > 0 && balance <= 0) return "Paid";
  if (paid > 0) return "Partial";
  return "Unpaid";
}

function canCancelReservation(reservation) {
  return CANCELLABLE_STATUSES.has(normalizeStatus(reservation?.status));
}

const MyReservations = () => {
  const { reservations, payments, accommodations, loading, refreshAll } = useReservations();
  const { notify } = useNotification();
  const [filterStatus, setFilterStatus] = useState("All");
  const [selectedId, setSelectedId] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let active = true;

    const syncStatus = async () => {
      if (!active || typeof refreshAll !== "function") return;
      await refreshAll();
    };

    const onFocus = () => {
      syncStatus();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncStatus();
      }
    };

    const pollId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        syncStatus();
      }
    }, 7000);

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(pollId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshAll]);

  const safeReservations = Array.isArray(reservations) ? reservations : [];
  const safePayments = Array.isArray(payments) ? payments : [];
  const safeAccommodations = Array.isArray(accommodations) ? accommodations : [];

  const filtered = useMemo(() => {
    if (filterStatus === "All") return safeReservations;
    if (filterStatus === "Pending") {
      return safeReservations.filter((r) =>
        ["pending", "reserved", "awaiting_payment"].includes(normalizeStatus(r.status))
      );
    }
    if (filterStatus === "Confirmed") {
      return safeReservations.filter((r) =>
        ["confirmed", "checked_in", "completed"].includes(normalizeStatus(r.status))
      );
    }
    if (filterStatus === "Cancelled") {
      return safeReservations.filter((r) =>
        ["cancelled", "canceled", "rejected"].includes(normalizeStatus(r.status))
      );
    }
    return safeReservations.filter(
      (r) => normalizeStatus(r.status) === normalizeStatus(filterStatus)
    );
  }, [safeReservations, filterStatus]);

  const activeReservation = useMemo(() => {
    if (selectedId) {
      const found = filtered.find((r) => r.id === selectedId);
      if (found) return found;
    }
    return filtered[0] || null;
  }, [filtered, selectedId]);

  const activePayments = useMemo(() => {
    if (!activeReservation) return [];
    return safePayments.filter(
      (p) => Number(p.reservationId ?? p.reservation_id) === Number(activeReservation.id)
    );
  }, [safePayments, activeReservation]);

  const handleCancelReservation = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      if (typeof reservationService?.cancel === "function") {
        await reservationService.cancel(cancelTarget);
      } else if (typeof reservationService?.updateStatus === "function") {
        await reservationService.updateStatus(cancelTarget, "cancelled");
      } else {
        throw new Error("Cancellation service is unavailable.");
      }

      await refreshAll();
      notify("Reservation cancelled.", "info");
    } catch (err) {
      notify(extractErrorMessage(err, "Unable to cancel reservation."), "error");
    } finally {
      setCancelling(false);
      setCancelTarget(null);
    }
  };

  if (loading) return <Loading message="Loading your reservations..." />;

  const activeCheckIn = activeReservation ? getCheckIn(activeReservation) : "";
  const activeCheckOut = activeReservation ? getCheckOut(activeReservation) : "";
  const activeStayType = activeReservation ? getStayType(activeReservation) : "overnight";
  const activeTotal = activeReservation ? getTotal(activeReservation) : 0;
  const activePaid = activeReservation ? getPaid(activeReservation, safePayments) : 0;
  const activeBalance = activeReservation ? getBalance(activeReservation, safePayments) : 0;
  const activeGuests = activeReservation
    ? activeReservation.guestCount ?? activeReservation.guest_count ?? 1
    : 1;
  const activeRequests = activeReservation
    ? activeReservation.specialRequests ?? activeReservation.special_requests ?? ""
    : "";

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div>
          <p className="text-xs font-medium text-[#5A6D6B]">My Account</p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold text-[#152423] tracking-tight">
            My Reservations
          </h1>
          <p className="mt-1 text-sm text-[#5A6D6B]">
            Track your upcoming stays, submit payment proof, and review verification updates.
          </p>
        </div>

        <Link
          to="/accommodations"
          className="px-4 py-2 text-sm font-medium text-white bg-[#143E3B] rounded-lg hover:bg-[#0E2E2B] whitespace-nowrap shrink-0 w-fit"
        >
          New Reservation
        </Link>
      </div>

      {/* Filter Tabs */}
      <div className="mb-6 flex flex-wrap items-center gap-1.5 p-1 bg-[#E9F0EE] rounded-lg w-fit">
        {["All", "Pending", "Confirmed", "Cancelled"].map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilterStatus(tab)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              filterStatus === tab
                ? "bg-white text-[#143E3B] shadow-sm"
                : "text-[#435654] hover:text-[#152423]"
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="No reservations found"
          description="You do not have any reservations matching this filter yet."
          action={
            <Link
              to="/accommodations"
              className="px-4 py-2 text-xs font-medium text-white bg-[#143E3B] rounded-lg"
            >
              Browse Accommodations
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left list */}
          <div className="lg:col-span-7 space-y-4">
            {filtered.map((res) => {
              const accId = getAccId(res);
              const acc = safeAccommodations.find(
                (a) =>
                  a.id === accId ||
                  (res.room_id && a.id === `room-${res.room_id}`) ||
                  (res.cottage_id && a.id === `cottage-${res.cottage_id}`)
              );
              const isSelected = activeReservation?.id === res.id;
              const accName = getAccName(res);
              const checkIn = getCheckIn(res);
              const checkOut = getCheckOut(res);
              const stayType = getStayType(res);
              const nights = res.nights ?? calcNights(checkIn, checkOut);
              const total = getTotal(res);
              const balance = getBalance(res, safePayments);
              const images = Array.isArray(acc?.images) ? acc.images : [];

              return (
                <div
                  key={res.id}
                  className={`bg-white border rounded-xl p-4 transition-colors ${
                    isSelected ? "border-[#143E3B]" : "border-[#DCE5E3]"
                  }`}
                >
                  <div className="flex flex-col sm:flex-row gap-4">
                    <div className="w-full sm:w-32 h-24 rounded-lg overflow-hidden bg-[#EDF3F1] shrink-0">
                      <SafeImage
                        src={images[0]}
                        fallbackTitle={accName}
                        alt={accName}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-mono-num text-[#5A6D6B]">
                          {getRef(res)}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <StatusBadge status={res.status} />
                          <StatusBadge status={getPaymentStatus(res, safePayments)} />
                        </div>
                      </div>
                      <h3 className="mt-1 text-base font-semibold text-[#152423]">{accName}</h3>
                      <p className="text-xs text-[#5A6D6B] mt-0.5 tabular-nums">
                        {stayType === "overnight"
                          ? `${checkIn ? formatDateDisplay(checkIn) : "—"} → ${
                              checkOut ? formatDateDisplay(checkOut) : "—"
                            } · ${nights} night(s)`
                          : `${checkIn ? formatDateDisplay(checkIn) : "—"}${
                              res.session ? ` · ${res.session} session` : ""
                            }`}
                      </p>
                      <div className="mt-3 flex items-center justify-between gap-3">
                        <p className="text-sm font-semibold text-[#152423] tabular-nums">
                          {formatPesoExact(total)}
                          {balance > 0 && (
                            <span className="ml-2 text-xs font-normal text-amber-800">
                              (Balance: {formatPesoExact(balance)})
                            </span>
                          )}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant={isSelected ? "primary" : "outline"}
                          onClick={() => setSelectedId(res.id)}
                        >
                          {isSelected ? "Viewing Details" : "View Details"}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right detail panel */}
          {activeReservation && (
            <div className="lg:col-span-5 bg-white border border-[#DCE5E3] rounded-xl p-6 space-y-5 lg:sticky lg:top-24">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-mono-num text-[#5A6D6B]">
                    {getRef(activeReservation)}
                  </p>
                  <h2 className="text-lg font-semibold text-[#152423]">
                    {getAccName(activeReservation)}
                  </h2>
                </div>
                <StatusBadge status={activeReservation.status} />
              </div>

              <div className="border-t border-[#EEF2F1] pt-4 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#5A6D6B]">Stay type</span>
                  <span className="font-medium text-[#152423]">
                    {activeStayType === "overnight"
                      ? "Overnight"
                      : `Day-Use${activeReservation.session ? ` (${activeReservation.session})` : ""}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A6D6B]">Dates</span>
                  <span className="font-medium text-[#152423] tabular-nums">
                    {activeStayType === "overnight"
                      ? `${activeCheckIn ? formatDateDisplay(activeCheckIn) : "—"} – ${
                          activeCheckOut ? formatDateDisplay(activeCheckOut) : "—"
                        }`
                      : activeCheckIn
                      ? formatDateDisplay(activeCheckIn)
                      : "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A6D6B]">Guests</span>
                  <span className="font-medium text-[#152423] tabular-nums">
                    {activeGuests}
                  </span>
                </div>
                {activeRequests && (
                  <div className="pt-1">
                    <span className="text-[#5A6D6B] block">Special requests:</span>
                    <p className="text-[#152423] mt-0.5">{activeRequests}</p>
                  </div>
                )}
              </div>

              <div className="border-t border-[#EEF2F1] pt-4 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#5A6D6B]">Total charges</span>
                  <span className="font-medium tabular-nums">
                    {formatPesoExact(activeTotal)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A6D6B]">Verified paid</span>
                  <span className="font-medium text-emerald-800 tabular-nums">
                    {formatPesoExact(activePaid)}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-[#DCE5E3] text-sm font-bold text-[#143E3B]">
                  <span>Remaining Balance</span>
                  <span className="tabular-nums">{formatPesoExact(activeBalance)}</span>
                </div>
              </div>

              {/* Payment submissions for this reservation */}
              <div className="border-t border-[#EEF2F1] pt-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-[#152423]">Payment submissions</h3>
                {activePayments.length === 0 ? (
                  <p className="text-xs text-[#5A6D6B]">No payments submitted yet.</p>
                ) : (
                  <div className="space-y-2">
                    {activePayments.map((p) => (
                      <div
                        key={p.id}
                        className="p-2.5 rounded-lg bg-[#F7FAF9] border border-[#E8EEEC] text-xs flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="font-medium text-[#152423] tabular-nums">
                            {formatPesoExact(p.amount)} · {p.method}
                          </p>
                          <p className="text-[11px] text-[#5A6D6B]">
                            {p.createdAt || p.created_at
                              ? formatDateTimeDisplay(p.createdAt || p.created_at)
                              : ""}
                          </p>
                        </div>
                        <StatusBadge status={p.status} />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 pt-2">
                {activeBalance > 0 &&
                  !["cancelled", "canceled", "rejected"].includes(
                    normalizeStatus(activeReservation.status)
                  ) && (
                    <Link
                      to={`/payment/${activeReservation.id}`}
                      className="w-full py-2.5 px-4 text-center text-sm font-medium text-white bg-[#143E3B] rounded-lg hover:bg-[#0E2E2B] transition-colors"
                    >
                      Submit Payment Proof
                    </Link>
                  )}

                {canCancelReservation(activeReservation) && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={cancelling}
                    onClick={() => setCancelTarget(activeReservation.id)}
                    className="w-full text-red-700 border-red-200 hover:bg-red-50"
                  >
                    {cancelling ? "Cancelling..." : "Cancel Reservation"}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleCancelReservation}
        loading={cancelling}
        title="Cancel reservation?"
        message="Are you sure you want to cancel this reservation? Cancelled dates and sessions will become available to other guests."
        confirmLabel="Yes, Cancel Reservation"
      />
    </div>
  );
};

export { MyReservations };