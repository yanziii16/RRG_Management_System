const express = require('express');
const router = express.Router();
const db = require('../db');

function normalizePaymentMethod(rawMethod) {
  const cleaned = String(rawMethod || 'cash')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (!cleaned) return 'cash';
  if (cleaned === 'g_cash') return 'gcash';
  if (cleaned === 'bank' || cleaned === 'bank_deposit' || cleaned === 'transfer') {
    return 'bank_transfer';
  }
  if (cleaned === 'credit_card' || cleaned === 'debit_card') {
    return 'card';
  }
  if (cleaned === 'paymaya') {
    return 'maya';
  }
  return cleaned;
}

function getMethodCandidates(method) {
  const base = normalizePaymentMethod(method);
  const titleMap = {
    gcash: 'GCash',
    cash: 'Cash',
    bank_transfer: 'Bank Transfer',
    bank: 'Bank',
    card: 'Card',
    maya: 'Maya',
    online: 'Online',
    e_wallet: 'E-Wallet',
    ewallet: 'E-Wallet',
  };

  const candidates = [
    base,
    titleMap[base],
    base.replace(/_/g, ' '),
    'gcash',
    'cash',
    'bank_transfer',
    'bank',
    'card',
    'GCash',
    'Cash',
    'Bank Transfer',
    'Card',
  ];

  return [...new Set(candidates.filter(Boolean))];
}

async function getTableColumns(tableName) {
  try {
    const res = await db.query(
      `SELECT column_name, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1`,
      [tableName]
    );
    const map = new Map();
    for (const row of res.rows || []) {
      map.set(row.column_name, {
        dataType: String(row.data_type || '').toLowerCase(),
        udtName: String(row.udt_name || '').toLowerCase(),
        isNullable: row.is_nullable === 'YES',
        hasDefault: row.column_default !== null,
      });
    }
    return map;
  } catch (_) {
    return new Map();
  }
}

function getRowStatus(row) {
  return (
    row?.status ??
    row?.verification_status ??
    row?.verificationStatus ??
    row?.payment_status ??
    row?.paymentStatus ??
    'Pending Verification'
  );
}

function extractProofFromRow(row) {
  return (
    row?.proof_image_url ??
    row?.proofImageUrl ??
    row?.proof_url ??
    row?.proofUrl ??
    row?.proof_image ??
    row?.proofImage ??
    row?.receipt_url ??
    row?.receiptUrl ??
    row?.receipt_image_url ??
    row?.receiptImageUrl ??
    row?.receipt_image ??
    row?.receiptImage ??
    row?.image_url ??
    row?.imageUrl ??
    ''
  );
}

function extractRefCodeFromRow(row) {
  return (
    row?.reference_code ??
    row?.referenceCode ??
    row?.ref_code ??
    row?.refCode ??
    row?.reference_number ??
    row?.referenceNumber ??
    row?.ref_number ??
    row?.refNumber ??
    ''
  );
}

function formatPayment(row, reservation = null) {
  const resId = row.reservation_id ?? row.reservationId;
  const resRef =
    row.reservation_ref ||
    row.reservationRef ||
    reservation?.reference_number ||
    reservation?.referenceNumber ||
    (resId ? `RES-${String(resId).padStart(4, '0')}` : '');
  const guestName =
    row.guest_name ||
    row.guestName ||
    reservation?.guest_name ||
    reservation?.guestName ||
    reservation?.full_name ||
    '';

  return {
    id: row.id,
    receiptNumber:
      row.receipt_number ||
      row.receiptNumber ||
      (row.id ? `RCP-${String(row.id).padStart(4, '0')}` : ''),
    reservationId: resId,
    reservationRef: resRef,
    guestName,
    paymentType:
      row.payment_type ||
      row.paymentType ||
      row.type ||
      'Down Payment',
    method:
      row.method ||
      row.payment_method ||
      row.paymentMethod ||
      'cash',
    referenceCode: String(extractRefCodeFromRow(row) || ''),
    amount: Number(row.amount || 0),
    status: getRowStatus(row),
    proofImageUrl: String(extractProofFromRow(row) || ''),
    notes: row.notes || '',
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
  };
}

async function insertPaymentWithConstraintFallback(insertCols, values, methodIndices) {
  const primaryIdx = methodIndices.length > 0 ? methodIndices[0] : -1;
  const methodCandidates =
    primaryIdx >= 0 ? getMethodCandidates(values[primaryIdx]) : [null];

  let lastErr = null;
  for (const candidateMethod of methodCandidates) {
    const nextValues = [...values];
    if (candidateMethod !== null) {
      for (const idx of methodIndices) {
        nextValues[idx] = candidateMethod;
      }
    }

    const placeholders = nextValues.map((_, i) => `$${i + 1}`);
    try {
      return await db.query(
        `INSERT INTO payments (${insertCols.join(', ')})
         VALUES (${placeholders.join(', ')})
         RETURNING *`,
        nextValues
      );
    } catch (err) {
      lastErr = err;
      if (
        err?.code === '23514' &&
        err?.constraint === 'payments_method_check' &&
        methodIndices.length > 0
      ) {
        continue;
      }
      throw err;
    }
  }

  throw lastErr;
}

router.get('/', async (req, res, next) => {
  try {
    const result = await db.query('SELECT * FROM payments ORDER BY id DESC');
    const paymentRows = result.rows || [];
    const resIds = [
      ...new Set(
        paymentRows
          .map((p) => Number(p.reservation_id ?? p.reservationId))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];

    const resMap = new Map();
    if (resIds.length > 0) {
      try {
        const resRows = await db.query('SELECT * FROM reservations WHERE id = ANY($1::int[])', [
          resIds,
        ]);
        for (const r of resRows.rows || []) {
          resMap.set(Number(r.id), r);
        }
      } catch (_) {}
    }

    return res.json(
      paymentRows.map((row) => {
        const rid = Number(row.reservation_id ?? row.reservationId);
        return formatPayment(row, resMap.get(rid) || null);
      })
    );
  } catch (err) {
    if (err.code === '42P01') {
      return res.json([]);
    }
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const rawResId = req.body.reservationId ?? req.body.reservation_id;
    const reservationId = Number(rawResId);
    const amount = Number(req.body.amount);
    const paymentType = String(
      req.body.paymentType ?? req.body.payment_type ?? req.body.type ?? 'Down Payment'
    ).trim();
    const method = normalizePaymentMethod(
      req.body.method ?? req.body.paymentMethod ?? req.body.payment_method ?? 'cash'
    );
    const referenceCode = String(
      req.body.referenceCode ??
        req.body.reference_code ??
        req.body.refCode ??
        req.body.ref_code ??
        req.body.referenceNumber ??
        req.body.reference_number ??
        ''
    ).trim();
    const proofImageUrl = String(
      req.body.proofImageUrl ??
        req.body.proof_image_url ??
        req.body.proofUrl ??
        req.body.proof_url ??
        req.body.proofImage ??
        req.body.proof_image ??
        req.body.receiptUrl ??
        req.body.receipt_url ??
        req.body.receiptImageUrl ??
        req.body.receipt_image_url ??
        req.body.receiptImage ??
        req.body.receipt_image ??
        ''
    ).trim();
    const notes = String(req.body.notes ?? '').trim();
    const shouldAutoApprove = Boolean(req.body.autoApprove ?? req.body.auto_approve);
    const status = shouldAutoApprove ? 'Approved' : 'Pending Verification';

    if (
      !Number.isInteger(reservationId) ||
      reservationId <= 0 ||
      !Number.isFinite(amount) ||
      amount <= 0
    ) {
      return res.status(400).json({ error: 'Valid reservation and positive amount are required.' });
    }

    const resLookup = await db.query('SELECT * FROM reservations WHERE id = $1', [reservationId]);
    if (!resLookup.rowCount) {
      return res.status(404).json({ error: 'Reservation not found.' });
    }

    const reservation = resLookup.rows[0];
    const cols = await getTableColumns('payments');
    const receiptCode = `RCP-${Date.now().toString().slice(-6)}`;

    const candidates = [
      ['reservation_id', reservation.id],
      ['receipt_number', receiptCode],
      ['payment_type', paymentType],
      ['method', method],
      ['payment_method', method],
      ['reference_code', referenceCode],
      ['ref_code', referenceCode],
      ['reference_number', referenceCode],
      ['proof_image_url', proofImageUrl],
      ['proof_url', proofImageUrl],
      ['proof_image', proofImageUrl],
      ['receipt_url', proofImageUrl],
      ['receipt_image_url', proofImageUrl],
      ['receipt_image', proofImageUrl],
      ['amount', amount],
      ['status', status],
      ['verification_status', status],
      ['payment_status', status],
      ['notes', notes],
    ];

    const insertCols = [];
    const values = [];
    const methodIndices = [];

    for (const [col, val] of candidates) {
      if (cols.size > 0 && !cols.has(col)) continue;
      if (insertCols.includes(col)) continue;
      insertCols.push(col);
      values.push(val);
      if (col === 'method' || col === 'payment_method') {
        methodIndices.push(values.length - 1);
      }
    }

    const inserted = await insertPaymentWithConstraintFallback(insertCols, values, methodIndices);
    const createdRow = inserted.rows[0];

    if (status === 'Approved' && Object.prototype.hasOwnProperty.call(reservation, 'balance')) {
      const currentBalance = Number(reservation.balance || 0);
      const nextBalance = Math.max(0, Number((currentBalance - amount).toFixed(2)));
      try {
        await db.query('UPDATE reservations SET balance = $1 WHERE id = $2', [
          nextBalance,
          reservation.id,
        ]);
      } catch (balErr) {
        if (balErr.code !== '42703') throw balErr;
      }
    }

    return res.status(201).json(formatPayment(createdRow, reservation));
  } catch (err) {
    console.error('POST /api/payments failed:', err);
    if (
      err?.code === '23502' ||
      err?.code === '22P02' ||
      err?.code === '42703' ||
      err?.code === '23514'
    ) {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
});

router.patch('/:id/verify', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid payment id.' });
    }

    const status = req.body.status;
    const notes = req.body.notes ?? '';

    if (!['Approved', 'Rejected', 'Pending Verification'].includes(status)) {
      return res.status(400).json({ error: 'Invalid verification status.' });
    }

    const existingRes = await db.query('SELECT * FROM payments WHERE id = $1', [id]);
    if (!existingRes.rowCount) {
      return res.status(404).json({ error: 'Payment not found.' });
    }

    const prev = existingRes.rows[0];
    const cols = await getTableColumns('payments');

    const setClauses = [];
    const values = [];

    const statusCol = ['status', 'verification_status', 'payment_status'].find((c) =>
      cols.has(c)
    );
    if (statusCol) {
      values.push(status);
      setClauses.push(`${statusCol} = $${values.length}`);
    } else {
      console.warn('PATCH /api/payments/:id/verify: no status column found on payments table.');
    }

    if (cols.has('notes')) {
      values.push(notes);
      setClauses.push(`notes = $${values.length}`);
    }

    let updatedRow = prev;
    if (setClauses.length > 0) {
      values.push(id);
      const updated = await db.query(
        `UPDATE payments SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      updatedRow = updated.rows[0];
    }

    const prevStatus = String(getRowStatus(prev)).toLowerCase();
    const nextStatus = String(status).toLowerCase();
    const resId = Number(prev.reservation_id ?? prev.reservationId);
    let reservation = null;

    if (Number.isInteger(resId) && resId > 0) {
      try {
        const resLookup = await db.query('SELECT * FROM reservations WHERE id = $1', [resId]);
        reservation = resLookup.rows[0] || null;
      } catch (_) {}
    }

    if (prevStatus !== 'approved' && nextStatus === 'approved' && Number.isInteger(resId) && resId > 0) {
      try {
        await db.query(
          'UPDATE reservations SET balance = GREATEST(0, COALESCE(balance, 0) - $1) WHERE id = $2',
          [Number(prev.amount || 0), resId]
        );
      } catch (balErr) {
        if (balErr.code !== '42703') throw balErr;
      }
    } else if (
      prevStatus === 'approved' &&
      nextStatus !== 'approved' &&
      Number.isInteger(resId) &&
      resId > 0
    ) {
      try {
        await db.query(
          'UPDATE reservations SET balance = COALESCE(balance, 0) + $1 WHERE id = $2',
          [Number(prev.amount || 0), resId]
        );
      } catch (balErr) {
        if (balErr.code !== '42703') throw balErr;
      }
    }

    return res.json(formatPayment(updatedRow, reservation));
  } catch (err) {
    console.error('PATCH /api/payments/:id/verify failed:', err);
    return next(err);
  }
});

module.exports = router;