const express = require('express');
const router = express.Router({ mergeParams: true });
const db = require('../db');

router.get('/', async (req, res, next) => {
  try {
    const reservationId = Number(
      req.params.id ?? req.query.reservationId ?? req.query.reservation_id
    );
    if (reservationId) {
      const result = await db.query(
        'SELECT * FROM rentals WHERE reservation_id = $1 ORDER BY id',
        [reservationId]
      );
      return res.json(result.rows || []);
    }
    const result = await db.query('SELECT * FROM rentals ORDER BY id DESC');
    return res.json(result.rows || []);
  } catch (err) {
    if (err.code === '42P01') return res.json([]);
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const reservationId = Number(
      req.body.reservationId ?? req.body.reservation_id ?? req.params.id
    );
    const itemName = String(
      req.body.itemName ?? req.body.item_name ?? req.body.name ?? ''
    ).trim();
    const quantity = Number(req.body.quantity ?? req.body.qty ?? 1);
    const unitPrice = Number(
      req.body.unitPrice ?? req.body.unit_price ?? req.body.price ?? 0
    );

    if (!Number.isInteger(reservationId) || reservationId <= 0 || !itemName) {
      return res
        .status(400)
        .json({ error: 'Valid reservationId and itemName are required.' });
    }

    const totalPrice = Number((quantity * unitPrice).toFixed(2));
    const inserted = await db.query(
      `INSERT INTO rentals (reservation_id, item_name, quantity, unit_price, total_price)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [reservationId, itemName, quantity, unitPrice, totalPrice]
    );
    return res.status(201).json(inserted.rows[0]);
  } catch (err) {
    if (err.code === '42P01') {
      return res.status(400).json({ error: 'Rentals table does not exist in database.' });
    }
    return next(err);
  }
});

module.exports = router;