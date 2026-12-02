import { useMemo, useState } from "react";
import { Eye, Plus, Check, X } from "lucide-react";
import { AdminPageHeader } from "../../components/admin/AdminPageHeader";
import { AdminStatCard } from "../../components/admin/AdminStatCard";
import { Button } from "../../components/common/Button";
import { DataTable } from "../../components/common/DataTable";
import { Input } from "../../components/common/Input";
import { Loading } from "../../components/common/Loading";
import { Modal } from "../../components/common/Modal";
import { SafeImage } from "../../components/common/SafeImage";
import { SearchBar } from "../../components/common/SearchBar";
import { Select } from "../../components/common/Select";
import { StatusBadge } from "../../components/common/StatusBadge";
import { useNotification } from "../../context/NotificationContext";
import { useReservations } from "../../hooks/useReservations";
import { extractErrorMessage } from "../../services/api";
import { paymentService } from "../../services/paymentService";
import { formatPesoExact } from "../../utils/currencyUtils";
import { formatDateTimeDisplay } from "../../utils/dateUtils";

const getResRef = (r) =>
  r?.referenceNumber || r?.reference_number || `RES-${String(r?.id ?? "").padStart(4, "0")}`;
const getResGuest = (r) => r?.guestName || r?.guest_name || r?.guest_full_name || "Guest";
const getResBalance = (r) => Number(r?.balance ?? 0);
const getReceipt = (p) =>
  p?.receiptNumber || p?.receipt_number || `RCP-${String(p?.id ?? "").padStart(4, "0")}`;
const getPayRef = (p) =>
  p?.reservationRef ||
  p?.reservation_ref ||
  (p?.reservationId || p?.reservation_id
    ? `RES-${String(p?.reservationId || p?.reservation_id).padStart(4, "0")}`
    : "");
const getPayType = (p) => p?.paymentType || p?.payment_type || "Payment";
const getRefCode = (p) =>
  p?.referenceCode ||
  p?.reference_code ||
  p?.refCode ||
  p?.ref_code ||
  p?.referenceNumber ||
  p?.reference_number ||
  p?.refNumber ||
  p?.ref_number ||
  "";
const getCreatedAt = (p) => p?.createdAt || p?.created_at || p?.submittedAt || p?.submitted_at || "";
const getProofUrl = (p) =>
  p?.proofImageUrl ||
  p?.proof_image_url ||
  p?.proofUrl ||
  p?.proof_url ||
  p?.proofImage ||
  p?.proof_image ||
  p?.receiptImageUrl ||
  p?.receipt_image_url ||
  p?.receiptUrl ||
  p?.receipt_url ||
  p?.receiptImage ||
  p?.receipt_image ||
  p?.imageUrl ||
  p?.image_url ||
  (typeof p?.proof === "string" ? p.proof : p?.proof?.url || "") ||
  (typeof p?.receipt === "string" ? p.receipt : p?.receipt?.url || "") ||
  "";

const PaymentManagement = () => {
  const { payments, reservations, loading, refreshAll } = useReservations();
  const { notify } = useNotification();

  const safePayments = Array.isArray(payments) ? payments : [];
  const safeReservations = Array.isArray(reservations) ? reservations : [];

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [inspectPayment, setInspectPayment] = useState(null);
  const [reviewNotes, setReviewNotes] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);

  const reservationsWithBalance = useMemo(
    () =>
      safeReservations.filter(
        (r) =>
          getResBalance(r) > 0 &&
          !["Cancelled", "Rejected", "cancelled", "rejected"].includes(r?.status)
      ),
    [safeReservations]
  );

  const [targetResId, setTargetResId] = useState("");
  const [recAmount, setRecAmount] = useState("");
  const [recType, setRecType] = useState("Down Payment");
  const [recMethod, setRecMethod] = useState("Cash");
  const [recRef, setRecRef] = useState("");
  const [recNotes, setRecNotes] = useState("");
  const [recording, setRecording] = useState(false);

  const filtered = useMemo(() => {
    return safePayments.filter((p) => {
      if (statusFilter !== "All" && p?.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          String(getReceipt(p)).toLowerCase().includes(q) ||
          String(getPayRef(p)).toLowerCase().includes(q) ||
          String(getResGuest(p)).toLowerCase().includes(q) ||
          String(getRefCode(p)).toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [safePayments, statusFilter, search]);

  const totals = useMemo(() => {
    const approvedTotal = safePayments
      .filter((p) => String(p?.status || "").toLowerCase() === "approved")
      .reduce((s, p) => s + Number(p?.amount || 0), 0);
    const pendingCount = safePayments.filter(
      (p) => String(p?.status || "").toLowerCase() === "pending verification"
    ).length;
    const pendingAmount = safePayments
      .filter((p) => String(p?.status || "").toLowerCase() === "pending verification")
      .reduce((s, p) => s + Number(p?.amount || 0), 0);
    const totalOutstanding = safeReservations
      .filter((r) => !["Cancelled", "Rejected", "cancelled", "rejected"].includes(r?.status))
      .reduce((s, r) => s + getResBalance(r), 0);

    return { approvedTotal, pendingCount, pendingAmount, totalOutstanding };
  }, [safePayments, safeReservations]);

  const handleVerify = async (payment, status) => {
    setVerifying(true);
    try {
      await paymentService.verify(payment.id, status, reviewNotes || payment.notes);
      await refreshAll();
      setInspectPayment(null);
      setReviewNotes("");
      notify(`Payment ${getReceipt(payment)} marked as ${status}.`, "success");
    } catch (err) {
      notify(extractErrorMessage(err, "Verification update failed."), "error");
    } finally {
      setVerifying(false);
    }
  };

  const openRecordPayment = () => {
    const first = reservationsWithBalance[0];
    setTargetResId(first ? String(first.id) : "");
    setRecAmount(first ? String(getResBalance(first)) : "");
    setRecType("Full Payment");
    setRecMethod("Cash");
    setRecRef("");
    setRecNotes("");
    setRecordOpen(true);
  };

  const handleRecordDirect = async (e) => {
    e.preventDefault();
    const res = safeReservations.find((r) => String(r.id) === String(targetResId));
    if (!res) {
      notify("Select a valid reservation.", "error");
      return;
    }

    const amt = Number(recAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify("Amount must be greater than zero.", "error");
      return;
    }

    const bal = getResBalance(res);
    if (amt > bal + 0.01) {
      notify(`Amount cannot exceed remaining balance (${formatPesoExact(bal)}).`, "error");
      return;
    }

    setRecording(true);
    try {
      await paymentService.create({
        reservationId: res.id,
        reservation_id: res.id,
        amount: amt,
        paymentType: recType,
        payment_type: recType,
        method: recMethod,
        referenceCode: recRef.trim(),
        reference_code: recRef.trim(),
        notes: recNotes.trim(),
        autoApprove: true,
        auto_approve: true,
      });
      await refreshAll();
      setRecordOpen(false);
      notify("Direct payment recorded and approved.", "success");
    } catch (err) {
      notify(extractErrorMessage(err, "Could not record payment."), "error");
    } finally {
      setRecording(false);
    }
  };

  const columns = [
    {
      key: "receipt",
      header: "Receipt / Ref",
      render: (p) => (
        <div className="text-xs">
          <p className="font-mono-num font-semibold text-[#152423]">{getReceipt(p)}</p>
          <p className="text-[11px] text-[#5A6D6B] font-mono-num">{getPayRef(p)}</p>
        </div>
      ),
    },
    {
      key: "guest",
      header: "Guest",
      render: (p) => <span className="text-xs font-medium">{getResGuest(p)}</span>,
    },
    {
      key: "method",
      header: "Type & Method",
      render: (p) => (
        <div className="text-xs">
          <p>{getPayType(p)}</p>
          <p className="text-[11px] text-[#5A6D6B]">
            {p?.method}
            {getRefCode(p) ? ` · ${getRefCode(p)}` : ""}
          </p>
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      render: (p) => <span className="text-xs font-semibold">{formatPesoExact(p?.amount || 0)}</span>,
    },
    {
      key: "date",
      header: "Submitted",
      render: (p) => (
        <span className="text-xs text-[#5A6D6B]">
          {getCreatedAt(p) ? formatDateTimeDisplay(getCreatedAt(p)) : "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (p) => <StatusBadge status={p?.status} />,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (p) => (
        <div className="inline-flex items-center gap-1.5">
          {p?.status === "Pending Verification" && (
            <>
              <button
                type="button"
                onClick={() => handleVerify(p, "Approved")}
                title="Approve payment"
                className="p-1.5 rounded-lg border border-emerald-200 text-emerald-800 hover:bg-emerald-50 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleVerify(p, "Rejected")}
                title="Reject payment"
                className="p-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setInspectPayment(p);
              setReviewNotes(p?.notes || "");
            }}
            title="Inspect payment proof"
            className="p-1.5 rounded-lg border border-[#DCE5E3] hover:bg-[#F5F8F7] cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  const selectedReservation = safeReservations.find(
    (r) => String(r.id) === String(targetResId)
  );
  const proofUrl = inspectPayment ? getProofUrl(inspectPayment) : "";

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Payment Management"
        subtitle="Verify guest payment proof submissions, record direct walk-in payments, and monitor reservation balances."
        action={
          <Button onClick={openRecordPayment} disabled={reservationsWithBalance.length === 0}>
            <Plus className="w-4 h-4" />
            <span>Record Payment</span>
          </Button>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <AdminStatCard label="Approved Collections" value={formatPesoExact(totals.approvedTotal)} />
        <AdminStatCard label="Pending Proofs" value={totals.pendingCount} />
        <AdminStatCard label="Pending Verification Amount" value={formatPesoExact(totals.pendingAmount)} />
        <AdminStatCard label="Total Unpaid Balances" value={formatPesoExact(totals.totalOutstanding)} />
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search receipt, reservation ref, or guest..."
          className="flex-1 max-w-md"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[40px] px-3 py-2 text-sm bg-white border border-[#DCE5E3] rounded-lg"
        >
          <option value="All">All verification states</option>
          <option value="Pending Verification">Pending Verification</option>
          <option value="Approved">Approved</option>
          <option value="Rejected">Rejected</option>
        </select>
      </div>

      {loading ? <Loading /> : <DataTable columns={columns} data={filtered} rowKey={(p) => p.id} />}

      <Modal
        open={Boolean(inspectPayment)}
        onClose={() => setInspectPayment(null)}
        title={`Payment Review — ${inspectPayment ? getReceipt(inspectPayment) : ""}`}
        subtitle={`${inspectPayment ? getResGuest(inspectPayment) : ""} · Reservation ${
          inspectPayment ? getPayRef(inspectPayment) : ""
        }`}
        maxWidth="lg"
      >
        {inspectPayment && (
          <div className="space-y-5 text-sm">
            <div className="grid grid-cols-2 gap-4 p-4 rounded-lg bg-[#F7FAF9] border border-[#E8EEEC] text-xs">
              <div>
                <p className="text-[#5A6D6B]">Amount</p>
                <p className="text-base font-bold text-[#143E3B] tabular-nums">
                  {formatPesoExact(inspectPayment.amount || 0)}
                </p>
              </div>
              <div>
                <p className="text-[#5A6D6B]">Status</p>
                <div className="mt-1">
                  <StatusBadge status={inspectPayment.status} />
                </div>
              </div>
              <div>
                <p className="text-[#5A6D6B]">Method & Type</p>
                <p className="font-medium text-[#152423]">
                  {inspectPayment.method} · {getPayType(inspectPayment)}
                </p>
              </div>
              <div>
                <p className="text-[#5A6D6B]">Reference Code</p>
                <p className="font-mono-num font-medium">{getRefCode(inspectPayment) || "—"}</p>
              </div>
            </div>

            {proofUrl ? (
              <div>
                <p className="text-xs font-medium text-[#2A3B39] mb-2">Submitted Payment Proof</p>
                <div className="rounded-lg overflow-hidden border border-[#DCE5E3] bg-[#F5F8F7]">
                  <SafeImage
                    src={proofUrl}
                    alt="Payment proof"
                    className="w-full max-h-80 object-contain"
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#5A6D6B]">
                No proof image attached (recorded directly by Admin).
              </p>
            )}

            <div>
              <label className="block text-xs font-medium text-[#2A3B39] mb-1.5">
                Verification Notes
              </label>
              <textarea
                rows={2}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#DCE5E3] rounded-lg"
                placeholder="Notes for approval or rejection reason..."
              />
            </div>

            <div className="flex justify-end gap-2.5">
              {inspectPayment.status !== "Rejected" && (
                <Button
                  type="button"
                  variant="danger"
                  loading={verifying}
                  onClick={() => handleVerify(inspectPayment, "Rejected")}
                >
                  Reject Payment
                </Button>
              )}
              {inspectPayment.status !== "Approved" && (
                <Button
                  type="button"
                  loading={verifying}
                  onClick={() => handleVerify(inspectPayment, "Approved")}
                >
                  Approve & Credit Balance
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={recordOpen}
        onClose={() => setRecordOpen(false)}
        title="Record Direct Payment"
        subtitle="Record cash or verified transfers received directly by the resort admin."
        maxWidth="md"
      >
        <form onSubmit={handleRecordDirect} className="space-y-4">
          <Select
            label="Reservation with balance"
            value={targetResId}
            onChange={(e) => {
              const id = e.target.value;
              setTargetResId(id);
              const found = safeReservations.find((r) => String(r.id) === String(id));
              if (found) setRecAmount(String(getResBalance(found)));
            }}
            options={reservationsWithBalance.map((r) => ({
              value: String(r.id),
              label: `${getResRef(r)} — ${getResGuest(r)} (Bal: ${formatPesoExact(getResBalance(r))})`,
            }))}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label="Payment type"
              value={recType}
              onChange={(e) => setRecType(e.target.value)}
              options={[
                { value: "Down Payment", label: "Down Payment" },
                { value: "Partial Payment", label: "Partial Payment" },
                { value: "Full Payment", label: "Full Payment" },
              ]}
            />
            <Select
              label="Method"
              value={recMethod}
              onChange={(e) => setRecMethod(e.target.value)}
              options={[
                { value: "Cash", label: "Cash" },
                { value: "GCash", label: "GCash" },
                { value: "Bank Transfer", label: "Bank Transfer" },
                { value: "Card", label: "Card" },
              ]}
            />
          </div>
          <Input
            label="Amount (PHP)"
            type="number"
            step="0.01"
            min="1"
            max={selectedReservation ? getResBalance(selectedReservation) : undefined}
            required
            value={recAmount}
            onChange={(e) => setRecAmount(e.target.value)}
            hint={
              selectedReservation
                ? `Remaining balance: ${formatPesoExact(getResBalance(selectedReservation))}`
                : undefined
            }
          />
          <Input
            label="Reference code (optional)"
            value={recRef}
            onChange={(e) => setRecRef(e.target.value)}
          />
          <Input
            label="Notes (optional)"
            value={recNotes}
            onChange={(e) => setRecNotes(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setRecordOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={recording}>
              Save & Approve Payment
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export { PaymentManagement };