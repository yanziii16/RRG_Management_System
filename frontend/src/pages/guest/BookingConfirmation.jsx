import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { CheckCircle2 } from "lucide-react";
import { EmptyState, Loading } from "../../components/common/Loading";
import { StatusBadge } from "../../components/common/StatusBadge";
import { useReservations } from "../../hooks/useReservations";
import { reservationService } from "../../services/reservationService";
import { formatPesoExact } from "../../utils/currencyUtils";
import { formatDateDisplay } from "../../utils/dateUtils";

function calcNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 1;
  const start = new Date(`${checkIn}T00:00:00`);
  const end = new Date(`${checkOut}T00:00:00`);
  const diff = Math.round((end - start) / (1000 * 60 * 60 * 24));
  return diff > 0 ? diff : 1;
}

const BookingConfirmation = () => {
  const { id } = useParams();
  const { settings } = useReservations();
  const [reservation, setReservation] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    reservationService
      .getById(id)
      .then(setReservation)
      .catch(() => setReservation(null))
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) return <Loading message="Loading reservation confirmation..." />;

  if (!reservation) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-12">
        <EmptyState
          title="Reservation not found"
          description="We could not locate this reservation record."
          action={
            <Link to="/my-reservations" className="text-sm font-medium text-[#143E3B] underline">
              Go to My Reservations
            </Link>
          }
        />
      </div>
    );
  }

  const reference =
    reservation.referenceNumber ||
    reservation.reference_number ||
    `RES-${String(reservation.id).padStart(4, "0")}`;
  const guestName = reservation.guestName || reservation.guest_name || "Guest";
  const stayType =
    reservation.stayType ||
    reservation.stay_type ||
    (reservation.session ? "day_use" : "overnight");
  const checkIn = reservation.checkInDate || reservation.check_in || "";
  const checkOut = reservation.checkOutDate || reservation.check_out || checkIn;
  const nights = reservation.nights ?? calcNights(checkIn, checkOut);
  const accommodationName =
    reservation.accommodationName ||
    reservation.unit_name ||
    reservation.room_number ||
    reservation.cottage_name ||
    "Accommodation";
  const accommodationCategory =
    reservation.accommodationCategory ||
    reservation.category ||
    (reservation.type ? String(reservation.type).toUpperCase() : "Stay");
  const guestCount = reservation.guestCount ?? reservation.guest_count ?? 1;
  const baseAmount = Number(reservation.baseAmount ?? reservation.base_total ?? 0);
  const rentalsList = Array.isArray(reservation.rentals) ? reservation.rentals : [];
  const rentalsAmount = Number(
    reservation.rentalsAmount ??
      reservation.rentals_total ??
      rentalsList.reduce(
        (sum, r) => sum + Number(r.subtotal ?? (Number(r.price ?? r.unitPrice ?? r.unit_price ?? 0) * Number(r.quantity || 0))),
        0
      )
  );
  const serviceFee = Number(reservation.serviceFee ?? reservation.service_fee ?? 0);
  const totalAmount = Number(
    reservation.totalAmount ?? reservation.total ?? baseAmount + rentalsAmount + serviceFee
  );
  const paidTotal = Number(reservation.paidTotal ?? reservation.paid_total ?? 0);
  const balance = Number(reservation.balance ?? Math.max(0, totalAmount - paidTotal));
  const paymentStatus =
    reservation.paymentStatus ||
    reservation.payment_status ||
    (balance <= 0 && totalAmount > 0 ? "paid" : paidTotal > 0 ? "partial" : "unpaid");
  const checkInTime = reservation.check_in_time || settings?.checkInTime || "14:00";
  const checkOutTime = reservation.check_out_time || settings?.checkOutTime || "12:00";
  const sessionHours =
    reservation.session && settings?.dayUseHours
      ? settings.dayUseHours[reservation.session]
      : null;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
      <div className="bg-white border border-[#DCE5E3] rounded-xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#EEF2F1] pb-5">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-7 h-7 text-emerald-700 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs text-[#5A6D6B]">Reservation Reference</p>
              <h1 className="text-xl sm:text-2xl font-bold text-[#152423] font-mono-num">
                {reference}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge status={reservation.status} />
            <StatusBadge status={paymentStatus} />
          </div>
        </div>

        <p className="text-sm text-[#435654]">
          Thank you, <strong>{guestName}</strong>. Your reservation has been logged in our
          system. To verify your booking, please submit your down payment or full payment proof for
          Admin verification.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-lg bg-[#F7FAF9] border border-[#E8EEEC] text-sm">
          <div>
            <p className="text-xs text-[#5A6D6B]">Accommodation</p>
            <p className="font-semibold text-[#152423] mt-0.5">{accommodationName}</p>
            <p className="text-xs text-[#5A6D6B]">
              {accommodationCategory} · {guestCount} guests
            </p>
          </div>
          <div>
            <p className="text-xs text-[#5A6D6B]">Schedule</p>
            {stayType === "overnight" ? (
              <>
                <p className="font-semibold text-[#152423] mt-0.5 tabular-nums">
                  {checkIn ? formatDateDisplay(checkIn) : "—"} →{" "}
                  {checkOut ? formatDateDisplay(checkOut) : "—"}
                </p>
                <p className="text-xs text-[#5A6D6B]">
                  {nights} night(s) · Check-in {checkInTime} / Check-out {checkOutTime}
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold text-[#152423] mt-0.5 tabular-nums">
                  {checkIn ? formatDateDisplay(checkIn) : "—"}{" "}
                  {reservation.session ? `(${reservation.session} Session)` : ""}
                </p>
                <p className="text-xs text-[#5A6D6B]">{sessionHours || "Day Use"}</p>
              </>
            )}
          </div>
        </div>

        <div className="space-y-2 text-sm border-t border-[#EEF2F1] pt-4">
          <div className="flex justify-between">
            <span className="text-[#5A6D6B]">Accommodation charge</span>
            <span className="tabular-nums font-medium">{formatPesoExact(baseAmount)}</span>
          </div>
          {rentalsList.map((r, idx) => {
            const qty = Number(r.quantity || 1);
            const unit = Number(r.price ?? r.unitPrice ?? r.unit_price ?? 0);
            const subtotal = Number(r.subtotal ?? unit * qty);
            return (
              <div key={r.rentalId || r.id || idx} className="flex justify-between">
                <span className="text-[#5A6D6B]">
                  {r.name || r.item_name || "Rental"} × {qty}
                </span>
                <span className="tabular-nums font-medium">{formatPesoExact(subtotal)}</span>
              </div>
            );
          })}
          <div className="flex justify-between">
            <span className="text-[#5A6D6B]">Service & resort fee</span>
            <span className="tabular-nums font-medium">{formatPesoExact(serviceFee)}</span>
          </div>
          <div className="flex justify-between pt-2 border-t border-[#DCE5E3] text-base font-bold text-[#143E3B]">
            <span>Total Amount</span>
            <span className="tabular-nums">{formatPesoExact(totalAmount)}</span>
          </div>
          <div className="flex justify-between text-xs text-[#5A6D6B]">
            <span>Remaining Balance</span>
            <span className="tabular-nums font-semibold text-[#152423]">
              {formatPesoExact(balance)}
            </span>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          {balance > 0 && (
            <Link
              to={`/payment/${reservation.id}`}
              className="flex-1 py-2.5 px-4 text-center text-sm font-medium text-white bg-[#143E3B] rounded-lg hover:bg-[#0E2E2B] transition-colors"
            >
              Submit Payment Proof
            </Link>
          )}
          <Link
            to="/my-reservations"
            className="flex-1 py-2.5 px-4 text-center text-sm font-medium text-[#152423] bg-white border border-[#DCE5E3] rounded-lg hover:bg-[#F5F8F7] transition-colors"
          >
            View My Reservations
          </Link>
        </div>
      </div>
    </div>
  );
};

export { BookingConfirmation };