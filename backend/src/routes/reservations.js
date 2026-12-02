const router = require('express').Router();
const { z } = require('zod');
const { query } = require('../db');
const validate = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { notFound } = require('../utils/errors');
const { id, posInt, date, session, idParam } = require('../schemas');
const service = require('../services/reservations');

const dayCottage = z.object({ type: z.literal('day_cottage'), guest_id: posInt, cottage_id: posInt, date, session });
const overnightCottage = z.object({ type: z.literal('overnight_cottage'), guest_id: posInt, cottage_id: posInt, check_in: date, check_out: date });
const room = z.object({ type: z.literal('room'), guest_id: posInt, room_id: posInt, check_in: date, check_out: date });

const createSchema = z
  .discriminatedUnion('type', [dayCottage, overnightCottage, room], {
    errorMap: () => ({ message: 'type must be day_cottage, overnight_cottage or room' }),
  })
  .superRefine((d, ctx) => {
    if (d.type !== 'day_cottage' && d.check_out <= d.check_in) {
      ctx.addIssue({ code: 'custom', path: ['check_out'], message: 'must be after the check-in date' });
    }
  });

const listSchema = z.object({
  date: date.optional(),
  status: z.enum(['reserved', 'checked_in', 'checked_out', 'cancelled']).optional(),
  type: z.enum(['day_cottage', 'overnight_cottage', 'room']).optional(),
  guest_id: id.optional(),
});

function toPositiveInt(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return value;
}

function normalizeReservationBody(req, res, next) {
  const body = { ...req.body };

  if (body.guest_id === undefined && body.guestId !== undefined) body.guest_id = body.guestId;
  if (body.cottage_id === undefined && body.cottageId !== undefined) body.cottage_id = body.cottageId;
  if (body.room_id === undefined && body.roomId !== undefined) body.room_id = body.roomId;
  if (body.check_in === undefined && body.checkIn !== undefined) body.check_in = body.checkIn;
  if (body.check_out === undefined && body.checkOut !== undefined) body.check_out = body.checkOut;

  const rawType = body.type ?? body.stayType ?? body.stay_type ?? body.reservationType ?? body.reservation_type;
  if (typeof rawType === 'string') {
    const normalized = rawType.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (normalized === 'overnight') {
      body.type = body.cottage_id ? 'overnight_cottage' : 'room';
    } else if (normalized === 'day' || normalized === 'day_use' || normalized === 'daytour' || normalized === 'day_tour') {
      body.type = 'day_cottage';
    } else {
      body.type = normalized;
    }
  }

  const accId = body.accommodation_id ?? body.accommodationId;
  if (accId !== undefined) {
    if ((body.type === 'day_cottage' || body.type === 'overnight_cottage') && body.cottage_id === undefined) {
      body.cottage_id = accId;
    } else if (body.room_id === undefined) {
      body.room_id = accId;
    }
  }

  if (body.type === 'day_cottage' && !body.date && body.check_in) {
    body.date = body.check_in;
  }

  if (typeof body.session === 'string') {
    body.session = body.session.trim().toLowerCase();
  }

  for (const key of ['guest_id', 'cottage_id', 'room_id']) {
    if (body[key] !== undefined) {
      body[key] = toPositiveInt(body[key]);
    }
  }

  req.body = body;
  next();
}

router.get(
  '/',
  validate(listSchema, 'query'),
  asyncHandler(async (req, res) => res.json(await service.listReservations(req.query)))
);

router.post(
  '/',
  normalizeReservationBody,
  validate(createSchema),
  asyncHandler(async (req, res) => res.status(201).json(await service.createReservation(req.body, req.user.id)))
);

router.get(
  '/:id',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => {
    const reservation = await service.getReservation(req.params.id);
    if (!reservation) throw notFound('Reservation not found');
    const rentals = (await query('SELECT * FROM rentals WHERE reservation_id = $1 ORDER BY id', [req.params.id])).rows;
    const payments = (await query('SELECT * FROM payments WHERE reservation_id = $1 ORDER BY id', [req.params.id])).rows;
    res.json({ ...reservation, rentals, payments });
  })
);

router.get(
  '/:id/balance',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => {
    const r = await service.getReservation(req.params.id);
    if (!r) throw notFound('Reservation not found');
    res.json({ reservation_id: r.id, base_total: r.base_total, rentals_total: r.rentals_total, total: r.total, paid: r.paid_total, balance: r.balance });
  })
);

for (const action of ['cancel', 'checkin', 'checkout']) {
  router.patch(
    `/:id/${action}`,
    validate(idParam, 'params'),
    asyncHandler(async (req, res) => res.json(await service.changeStatus(req.params.id, action)))
  );
}

module.exports = router;