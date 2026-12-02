const express = require('express');
const router = express.Router();
const db = require('../db');

function formatPayment(row) {
  return {
    id: row.id,
    receiptNumber: row.receipt_number || row.receiptNumber || `RCP-${row.id}`,
    reservationId: row.reservation_id ?? row.reservationId,
    reservationRef: row.reservation_ref || row.reservationRef || '',
    guestName: row.guest_name || row.guestName || '',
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
    const result = await db.query('SELECT * FROM payments ORDER BY id DESC');
    return res.json((result.rows || []).map(formatPayment));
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
    const notes = String(req.body.notes || '').trim();
    const status = req.body.autoApprove ? 'Approved' : 'Pending Verification';
    const receiptNumber = `RCP-${Date.now()}`;

    if (!reservationId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Valid reservation and positive amount are required.' });
    }

    const resLookup = await db.query('SELECT * FROM reservations WHERE id = $1', [reservationId]);
    if (!resLookup.rowCount) {
      return res.status(404).json({ error: 'Reservation not found.' });
    }

    const reservation = resLookup.rows[0];
    const reservationRef = reservation.reference_number || reservation.referenceNumber || `RES-${reservation.id}`;
    const guestName = reservation.guest_name || reservation.guestName || '';

    const inserted = await db.query(
      `INSERT INTO payments (
        receipt_number, reservation_id, reservation_ref, guest_name,
        payment_type, method, reference_code, amount, status, notes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *`,
      [
        receiptNumber,
        reservation.id,
        reservationRef,
        guestName,
        paymentType,
        method,
        referenceCode,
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

    return res.status(201).json(formatPayment(inserted.rows[0]));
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