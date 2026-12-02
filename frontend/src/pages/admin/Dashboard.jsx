import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from "recharts";
import { AdminPageHeader } from "../../components/admin/AdminPageHeader";
import { AdminStatCard } from "../../components/admin/AdminStatCard";
import { DataTable } from "../../components/common/DataTable";
import { Loading } from "../../components/common/Loading";
import { StatusBadge } from "../../components/common/StatusBadge";
import { useReservations } from "../../hooks/useReservations";
import { guestService } from "../../services/guestService";
import { reportService } from "../../services/reportService";
import { formatCurrency } from "../../utils/currencyUtils";
import { formatDateDisplay, getTodayISO } from "../../utils/dateUtils";

function getCheckIn(r) {
  return r?.checkInDate || r?.check_in || "";
}

function getCheckOut(r) {
  return r?.checkOutDate || r?.check_out || getCheckIn(r);
}

function getGuestCount(r) {
  return Number(r?.guestCount ?? r?.guest_count ?? 1);
}

function getAccId(r) {
  return r?.accommodationId ?? r?.accommodation_id ?? r?.room_id ?? r?.cottage_id ?? null;
}

function getAccName(r, accommodations) {
  if (r?.accommodationName) return r.accommodationName;
  if (r?.unit_name) return r.unit_name;
  if (r?.room_number) return r.room_number;
  if (r?.cottage_name) return r.cottage_name;
  const accId = getAccId(r);
  const found = accommodations.find(
    (a) =>
      a.id === accId ||
      (r?.room_id && a.id === `room-${r.room_id}`) ||
      (r?.cottage_id && a.id === `cottage-${r.cottage_id}`)
  );
  return found?.name || "Accommodation";
}

function getRef(r) {
  return r?.referenceNumber || r?.reference_number || `RES-${String(r?.id ?? "").padStart(4, "0")}`;
}

function getStayType(r) {
  return r?.stayType || r?.stay_type || (r?.session ? "day_use" : "overnight");
}

function getTotal(r) {
  return Number(r?.totalAmount ?? r?.total ?? 0);
}

function getPaymentStatus(r) {
  if (r?.paymentStatus || r?.payment_status) return r.paymentStatus || r.payment_status;
  const total = getTotal(r);
  const paid = Number(r?.amountPaid ?? r?.paidTotal ?? r?.paid_total ?? 0);
  const balance = Number(r?.balance ?? Math.max(0, total - paid));
  if (total > 0 && balance <= 0) return "Paid";
  if (paid > 0) return "Partial";
  return "Unpaid";
}

function getPaymentDateStr(p) {
  return String(p?.createdAt || p?.created_at || "");
}

const Dashboard = () => {
  const { accommodations, reservations, payments, loading } = useReservations();
  const [guestCounts, setGuestCounts] = useState([]);

  useEffect(() => {
    guestService.getGuestCounts().then((data) => {
      setGuestCounts(Array.isArray(data) ? data : []);
    }).catch(() => {});
  }, []);

  const today = getTodayISO();
  const safeReservations = Array.isArray(reservations) ? reservations : [];
  const safePayments = Array.isArray(payments) ? payments : [];
  const safeAccommodations = Array.isArray(accommodations) ? accommodations : [];

  const stats = useMemo(() => {
    const walkInToday = guestCounts
      .filter((g) => g?.date === today)
      .reduce((sum, g) => sum + Number(g?.total ?? g?.count ?? 0), 0);

    const activeTodayReservations = safeReservations.filter((r) => {
      const status = String(r?.status || "").toLowerCase();
      const isActiveStatus = ["confirmed", "checked-in", "checked_in", "reserved"].includes(status);
      const checkIn = getCheckIn(r);
      const checkOut = getCheckOut(r);
      return isActiveStatus && checkIn && checkOut && checkIn <= today && checkOut >= today;
    });

    const reservedGuestsToday = activeTodayReservations.reduce(
      (sum, r) => sum + getGuestCount(r),
      0
    );

    const rooms = safeAccommodations.filter((a) => a?.category === "Room");
    const cottages = safeAccommodations.filter(
      (a) => a?.category === "Cottage" || a?.category === "Umbrella"
    );

    const activeTodayIds = new Set();
    activeTodayReservations.forEach((r) => {
      const accId = getAccId(r);
      if (accId != null) activeTodayIds.add(accId);
      if (r?.room_id != null) activeTodayIds.add(`room-${r.room_id}`);
      if (r?.cottage_id != null) activeTodayIds.add(`cottage-${r.cottage_id}`);
    });

    const occupiedRooms = rooms.filter(
      (r) => r?.status === "Occupied" || activeTodayIds.has(r?.id)
    ).length;
    const availableRooms = Math.max(0, rooms.length - occupiedRooms);

    const occupiedCottages = cottages.filter(
      (c) => c?.status === "Occupied" || activeTodayIds.has(c?.id)
    ).length;
    const availableCottages = Math.max(0, cottages.length - occupiedCottages);

    const dailyIncome = safePayments
      .filter(
        (p) =>
          String(p?.status || "").toLowerCase() === "approved" &&
          getPaymentDateStr(p).startsWith(today)
      )
      .reduce((sum, p) => sum + Number(p?.amount ?? 0), 0);

    const pendingPayments = safePayments.filter(
      (p) => String(p?.status || "").toLowerCase() === "pending verification"
    ).length;

    return {
      totalGuestsToday: walkInToday + reservedGuestsToday,
      walkInToday,
      totalReservations: safeReservations.length,
      availableCottages,
      occupiedCottages,
      availableRooms,
      occupiedRooms,
      dailyIncome,
      pendingPayments
    };
  }, [safeAccommodations, safeReservations, safePayments, guestCounts, today]);

  const salesSeries = useMemo(
    () => reportService.buildDailyRevenueSeries(safePayments, 7),
    [safePayments]
  );
  const statusSeries = useMemo(
    () => reportService.buildStatusBreakdown(safeReservations),
    [safeReservations]
  );

  const recentCols = [
    {
      key: "ref",
      header: "Reference",
      render: (r) => <span className="font-mono-num text-xs font-medium">{getRef(r)}</span>
    },
    {
      key: "guest",
      header: "Guest",
      render: (r) => (
        <div>
          <p className="font-medium text-[#152423] text-xs">
            {r?.guestName || r?.guest_name || "Guest"}
          </p>
          <p className="text-[11px] text-[#5A6D6B]">
            {r?.guestEmail || r?.guest_email || ""}
          </p>
        </div>
      )
    },
    {
      key: "acc",
      header: "Accommodation",
      render: (r) => <span className="text-xs">{getAccName(r, safeAccommodations)}</span>
    },
    {
      key: "dates",
      header: "Schedule",
      render: (r) => {
        const checkIn = getCheckIn(r);
        const checkOut = getCheckOut(r);
        const stayType = getStayType(r);
        return (
          <span className="text-xs tabular-nums">
            {stayType === "overnight"
              ? `${checkIn ? formatDateDisplay(checkIn) : "—"} – ${
                  checkOut ? formatDateDisplay(checkOut) : "—"
                }`
              : `${checkIn ? formatDateDisplay(checkIn) : "—"}${
                  r?.session ? ` (${r.session})` : ""
                }`}
          </span>
        );
      }
    },
    {
      key: "total",
      header: "Total",
      align: "right",
      render: (r) => (
        <span className="text-xs font-semibold">{formatCurrency(getTotal(r), true)}</span>
      )
    },
    {
      key: "status",
      header: "Status",
      render: (r) => <StatusBadge status={r?.status} />
    },
    {
      key: "payment",
      header: "Payment",
      render: (r) => <StatusBadge status={getPaymentStatus(r)} />
    }
  ];

  if (loading) return <Loading message="Loading dashboard metrics..." />;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Dashboard"
        subtitle="Live overview of Luckystar Resort reservations, occupancy, guest counts, and revenue."
        action={
          <Link
            to="/admin/reservations"
            className="px-4 py-2 text-xs font-medium text-white bg-[#143E3B] rounded-lg hover:bg-[#0E2E2B]"
          >
            Manage Reservations
          </Link>
        }
      />

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <AdminStatCard
          label="Total Guests Today"
          value={stats.totalGuestsToday}
          helper={`${stats.walkInToday} walk-in entrance recorded`}
        />
        <AdminStatCard
          label="Total Reservations"
          value={stats.totalReservations}
          helper={`${
            safeReservations.filter(
              (r) => String(r?.status || "").toLowerCase() === "pending"
            ).length
          } pending approval`}
        />
        <AdminStatCard
          label="Daily Income (Approved)"
          value={formatCurrency(stats.dailyIncome, true)}
          helper={`${stats.pendingPayments} payment proof(s) awaiting review`}
        />
        <AdminStatCard
          label="Pending Payment Proofs"
          value={stats.pendingPayments}
          helper="Requires admin verification"
        />
      </div>

      {/* Occupancy Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <AdminStatCard label="Available Rooms" value={stats.availableRooms} />
        <AdminStatCard label="Occupied Rooms" value={stats.occupiedRooms} />
        <AdminStatCard label="Available Cottages & Umbrellas" value={stats.availableCottages} />
        <AdminStatCard label="Occupied Cottages & Umbrellas" value={stats.occupiedCottages} />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-[#DCE5E3] rounded-xl p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#152423]">Sales Summary (Last 7 Days)</h2>
            <p className="text-xs text-[#5A6D6B]">Approved payments collected per day</p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={salesSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E8EEEC" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#5A6D6B" }} />
                <YAxis tick={{ fontSize: 11, fill: "#5A6D6B" }} />
                <Tooltip
                  formatter={(value) => [formatCurrency(Number(value), true), "Revenue"]}
                />
                <Bar dataKey="revenue" fill="#143E3B" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-[#DCE5E3] rounded-xl p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#152423]">Reservation Overview</h2>
            <p className="text-xs text-[#5A6D6B]">Current booking distribution by status</p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={statusSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E8EEEC" />
                <XAxis dataKey="status" tick={{ fontSize: 11, fill: "#5A6D6B" }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#5A6D6B" }} />
                <Tooltip />
                <Bar dataKey="count" fill="#2A6E67" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Recent Reservations */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-[#152423]">Recent Reservations</h2>
          <Link
            to="/admin/reservations"
            className="text-xs font-medium text-[#143E3B] hover:underline"
          >
            View all reservations
          </Link>
        </div>
        <DataTable
          columns={recentCols}
          data={safeReservations.slice(0, 6)}
          rowKey={(r) => r.id}
        />
      </div>
    </div>
  );
};

export { Dashboard };