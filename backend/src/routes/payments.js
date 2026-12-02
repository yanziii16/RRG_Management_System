const express = require('express');
const router = express.Router();
const db = require('../db');

function normalizePaymentMethod(rawMethod) {
  const cleaned = String(rawMethod || 'Cash').trim();
  const lower = cleaned.toLowerCase();

  if (lower === 'gcash') return 'GCash';
  if (lower === 'cash') return 'Cash';
  if (lower === 'bank' || lower === 'bank transfer' || lower === 'bank_transfer') {
    return 'Bank Transfer';
  }
  if (lower === 'card' || lower === 'credit card' || lower === 'debit card') {
    return 'Card';
  }

  return cleaned;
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
      'Cash',
    referenceCode:
      row.reference_code ||
      row.referenceCode ||
      row.reference_number ||
      row.referenceNumber ||
      '',
    amount: Number(row.amount || 0),
    status: row.status || 'Pending Verification',
    proofImageUrl:
      row.proof_image_url ||
      row.proofImageUrl ||
      row.proof_url ||
      row.proofUrl ||
      row.receipt_url ||
      '',
    notes: row.notes || '',
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
  };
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
      req.body.method ?? req.body.paymentMethod ?? req.body.payment_method ?? 'Cash'
    );
    const referenceCode = String(
      req.body.referenceCode ??
        req.body.reference_code ??
        req.body.referenceNumber ??
        req.body.reference_number ??
        ''
    ).trim();
    const proofImageUrl = String(
      req.body.proofImageUrl ??
        req.body.proof_image_url ??
        req.body.proofUrl ??
        req.body.proof_url ??
        req.body.receiptUrl ??
        req.body.receipt_url ??
        ''
    ).trim();
    const notes = String(req.body.notes ?? '').trim();
    const shouldAutoApprove = Boolean(req.body.autoApprove ?? req.body.auto_approve);
    const status = shouldAutoApprove ? 'Approved' : 'Pending Verification';

    if (!Number.isInteger(reservationId) || reservationId <= 0 || !Number.isFinite(amount) || amount <= 0) {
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
      ['reference_number', referenceCode],
      ['proof_image_url', proofImageUrl],
      ['proof_url', proofImageUrl],
      ['receipt_url', proofImageUrl],
      ['amount', amount],
      ['status', status],
      ['notes', notes],
    ];

    const insertCols = [];
    const placeholders = [];
    const values = [];

    for (const [col, val] of candidates) {
      if (cols.size > 0 && !cols.has(col)) continue;
      if (insertCols.includes(col)) continue;
      insertCols.push(col);
      values.push(val);
      placeholders.push(`$${values.length}`);
    }

    const inserted = await db.query(
      `INSERT INTO payments (${insertCols.join(', ')})
       VALUES (${placeholders.join(', ')})
       RETURNING *`,
      values
    );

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
    if (err?.code === '23502' || err?.code === '22P02' || err?.code === '42703' || err?.code === '23514') {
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
    const updated = await db.query(
      'UPDATE payments SET status = $1, notes = $2 WHERE id = $3 RETURNING *',
      [status, notes, id]
    );

    if (prev.status !== 'Approved' && status === 'Approved' && prev.reservation_id) {
      try {
        await db.query(
          'UPDATE reservations SET balance = GREATEST(0, COALESCE(balance, 0) - $1) WHERE id = $2',
          [Number(prev.amount || 0), prev.reservation_id]
        );
      } catch (balErr) {
        if (balErr.code !== '42703') throw balErr;
      }
    }

    return res.json(formatPayment(updated.rows[0]));
  } catch (err) {
    return next(err);
  }
});

module.exports = router;