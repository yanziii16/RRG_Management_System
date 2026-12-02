const express = require('express');
const router = express.Router();
const db = require('../db');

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
    receiptNumber: row.receipt_number || row.receiptNumber || `RCP-${String(row.id).padStart(4, '0')}`,
    reservationId: resId,
    reservationRef: resRef,
    guestName,
    paymentType: row.payment_type || row.paymentType || 'Down Payment',
    method: row.method || 'Cash',
    referenceCode: row.reference_code || row.referenceCode || '',
    amount: Number(row.amount || 0),
    status: row.status || 'Pending Verification',
    proofImageUrl: row.proof_image_url || row.proofImageUrl || '',
    notes: row.notes || '',
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
  };
}

router.get('/', async (req, res, next) => {
  try {
    const result = await db.query(
      `SELECT p.*, r.reference_number AS reservation_ref, r.guest_name AS guest_name
       FROM payments p
       LEFT JOIN reservations r ON r.id = p.reservation_id
       ORDER BY p.id DESC`
    );
    return res.json((result.rows || []).map((row) => formatPayment(row)));
  } catch (err) {
    if (err.code === '42P01') {
      return res.json([]);
    }
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const reservationId = req.body.reservationId ?? req.body.reservation_id;
    const amount = Number(req.body.amount);
    const paymentType = req.body.paymentType || req.body.payment_type || 'Down Payment';
    const method = req.body.method || 'Cash';
    const referenceCode = String(req.body.referenceCode || req.body.reference_code || '').trim();
    const proofImageUrl = String(
      req.body.proofImageUrl || req.body.proof_image_url || ''
    ).trim();
    const notes = String(req.body.notes || '').trim();
    const shouldAutoApprove = Boolean(req.body.autoApprove ?? req.body.auto_approve);
    const status = shouldAutoApprove ? 'Approved' : 'Pending Verification';

    if (!reservationId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Valid reservation and positive amount are required.' });
    }

    const resLookup = await db.query('SELECT * FROM reservations WHERE id = $1', [reservationId]);
    if (!resLookup.rowCount) {
      return res.status(404).json({ error: 'Reservation not found.' });
    }

    const reservation = resLookup.rows[0];

    const inserted = await db.query(
      `INSERT INTO payments (
        reservation_id, payment_type, method, reference_code,
        proof_image_url, amount, status, notes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *`,
      [
        reservation.id,
        paymentType,
        method,
        referenceCode,
        proofImageUrl,
        amount,
        status,
        notes,
      ]
    );

    if (status === 'Approved') {
      const currentBalance = Number(reservation.balance || 0);
      const nextBalance = Math.max(0, Number((currentBalance - amount).toFixed(2)));
      await db.query('UPDATE reservations SET balance = $1 WHERE id = $2', [
        nextBalance,
        reservation.id,
      ]);
    }

    return res.status(201).json(formatPayment(inserted.rows[0], reservation));
  } catch (err) {
    return next(err);
  }
});

router.patch('/:id/verify', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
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
      await db.query(
        'UPDATE reservations SET balance = GREATEST(0, COALESCE(balance, 0) - $1) WHERE id = $2',
        [Number(prev.amount || 0), prev.reservation_id]
      );
    }

    return res.json(formatPayment(updated.rows[0]));
  } catch (err) {
    return next(err);
  }
});

module.exports = router;